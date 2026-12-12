import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';

const execFileAsync = promisify(execFile);

export interface NormalizedCoverCrop {
    // Normalized top-left + size in original image space (0..1)
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface PixelCropRect {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface ThumbnailCandidate {
    index: number;
    timestamp: string;
    fileName: string;
    filePath: string; // absolute path on disk
    url: string; // api url for the UI
}

export interface ExtractFramesOptions {
    timestamps: string[];
    heightSize: string; // e.g. '?x720'
}

export const COVER_WIDTH = 800;
export const COVER_HEIGHT = 600;
export const COVER_ASPECT = COVER_WIDTH / COVER_HEIGHT; // 4:3

/**
 * Converts a normalized (0..1) crop box into an exact pixel-space 4:3 rectangle
 * fully contained within (iw, ih). Never stretches/squashes portrait or landscape media.
 */
export function computePixel4x3Crop(
    iw: number,
    ih: number,
    crop: NormalizedCoverCrop
): PixelCropRect {
    const safeIw = Math.max(1, Math.round(iw));
    const safeIh = Math.max(1, Math.round(ih));

    const nx = Number.isFinite(crop.x) ? Math.max(0, Math.min(1, crop.x)) : 0;
    const ny = Number.isFinite(crop.y) ? Math.max(0, Math.min(1, crop.y)) : 0;
    const nw = Number.isFinite(crop.w) && crop.w > 0 ? Math.min(1, crop.w) : 1;
    const nh = Number.isFinite(crop.h) && crop.h > 0 ? Math.min(1, crop.h) : 1;

    const cx = (nx + nw / 2) * safeIw;
    const cy = (ny + nh / 2) * safeIh;

    let reqW = Math.max(1, nw * safeIw);
    let reqH = Math.max(1, nh * safeIh);

    const currentAspect = reqW / reqH;
    if (currentAspect > COVER_ASPECT) {
        const expandedH = reqW / COVER_ASPECT;
        if (expandedH <= safeIh) {
            reqH = expandedH;
        } else {
            reqH = safeIh;
            reqW = reqH * COVER_ASPECT;
        }
    } else if (currentAspect < COVER_ASPECT) {
        const expandedW = reqH * COVER_ASPECT;
        if (expandedW <= safeIw) {
            reqW = expandedW;
        } else {
            reqW = safeIw;
            reqH = reqW / COVER_ASPECT;
        }
    }

    if (reqW > safeIw) {
        reqW = safeIw;
        reqH = reqW / COVER_ASPECT;
    }
    if (reqH > safeIh) {
        reqH = safeIh;
        reqW = reqH * COVER_ASPECT;
    }

    const width = Math.max(1, Math.min(safeIw, Math.round(reqW)));
    const height = Math.max(1, Math.min(safeIh, Math.round(reqH)));

    const left = Math.max(0, Math.min(safeIw - width, Math.round(cx - width / 2)));
    const top = Math.max(0, Math.min(safeIh - height, Math.round(cy - height / 2)));

    return { left, top, width, height };
}

/** Parses percentage ('50%'), numeric seconds ('12.5'), or 'HH:MM:SS' timestamp into seconds. */
export function parseTimestampToSeconds(ts: string, durationSec: number | null): number {
    const trimmed = ts.trim();
    if (trimmed.endsWith('%')) {
        const pct = parseFloat(trimmed.slice(0, -1));
        if (!Number.isFinite(pct) || !durationSec || durationSec <= 0) return 0;
        const clampedPct = Math.max(0, Math.min(100, pct));
        const raw = (durationSec * clampedPct) / 100;
        // Stay slightly before EOF so ffmpeg always decodes a frame
        return Math.max(0, Math.min(Math.max(0, durationSec - 0.1), Number(raw.toFixed(3))));
    }
    if (trimmed.includes(':')) {
        const parts = trimmed.split(':').map(Number);
        if (parts.every((n) => Number.isFinite(n))) {
            if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
            if (parts.length === 2) return parts[0] * 60 + parts[1];
        }
    }
    const sec = parseFloat(trimmed);
    return Number.isFinite(sec) && sec >= 0 ? sec : 0;
}

/** Parses height string like '?x720' into an aspect-preserving ffmpeg scale filter. */
export function buildHeightScaleFilter(heightSize: string): string {
    const match = /x(\d+)$/i.exec(heightSize.trim());
    const height = match ? Math.max(64, Math.min(2160, parseInt(match[1], 10))) : 720;
    return `scale=-2:${height}`;
}

/** Probes media duration in seconds using ffprobe (no shell interpolation). */
export async function probeVideoDuration(videoPath: string): Promise<number | null> {
    try {
        const { stdout } = await execFileAsync(
            'ffprobe',
            [
                '-v',
                'error',
                '-show_entries',
                'format=duration',
                '-of',
                'default=noprint_wrappers=1:nokey=1',
                videoPath,
            ],
            { timeout: 15_000 }
        );
        const val = parseFloat(stdout.trim());
        return Number.isFinite(val) && val > 0 ? val : null;
    } catch {
        return null;
    }
}

/** Reads post-EXIF-rotation pixel dimensions of an image file. */
export async function getOrientedImageDimensions(
    imagePath: string
): Promise<{ width: number; height: number } | null> {
    try {
        const meta = await sharp(imagePath).metadata();
        if (!meta.width || !meta.height) return null;
        const swapped = meta.orientation != null && meta.orientation >= 5 && meta.orientation <= 8;
        return swapped
            ? { width: meta.height, height: meta.width }
            : { width: meta.width, height: meta.height };
    } catch {
        return null;
    }
}

export const extractFrames = async (
    videoPath: string,
    outputDir: string,
    baseThumbnailName: string,
    options?: Partial<ExtractFramesOptions>
): Promise<ThumbnailCandidate[]> => {
    const absoluteOutputDir = path.join(/*turbopackIgnore: true*/ process.cwd(), outputDir);
    if (!fs.existsSync(absoluteOutputDir)) {
        fs.mkdirSync(absoluteOutputDir, { recursive: true });
    }

    const timestamps = options?.timestamps ?? ['3%', '10%', '97%'];
    const scaleFilter = buildHeightScaleFilter(options?.heightSize ?? '?x720');
    const duration = await probeVideoDuration(videoPath);

    const candidates: ThumbnailCandidate[] = [];

    for (let i = 0; i < timestamps.length; i++) {
        const timestamp = timestamps[i];
        const sec = parseTimestampToSeconds(timestamp, duration);
        const fileName = `${baseThumbnailName}-${i + 1}.jpg`;
        const filePath = path.join(absoluteOutputDir, fileName);

        try {
            await execFileAsync(
                'ffmpeg',
                [
                    '-hide_banner',
                    '-loglevel',
                    'error',
                    '-ss',
                    String(sec),
                    '-i',
                    videoPath,
                    '-frames:v',
                    '1',
                    '-vf',
                    scaleFilter,
                    '-q:v',
                    '2',
                    '-y',
                    filePath,
                ],
                { timeout: 30_000 }
            );
            if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) {
                candidates.push({
                    index: i,
                    timestamp,
                    fileName,
                    filePath,
                    url: `/api/thumbnail/${fileName}`,
                });
            }
        } catch (err) {
            console.error(`[ffmpeg] Failed extracting frame at ${timestamp}:`, err);
        }
    }

    return candidates;
};

async function cropImageToCoverWithSharp(
    inputImagePath: string,
    outputImagePath: string,
    crop: NormalizedCoverCrop
): Promise<void> {
    const { data, info } = await sharp(inputImagePath)
        .rotate()
        .toBuffer({ resolveWithObject: true });

    const rect = computePixel4x3Crop(info.width, info.height, crop);

    await sharp(data)
        .extract(rect)
        .resize(COVER_WIDTH, COVER_HEIGHT, { fit: 'cover', position: 'centre' })
        .jpeg({ quality: 88, mozjpeg: true })
        .toFile(outputImagePath);
}

async function cropImageToCoverWithFfmpeg(
    inputImagePath: string,
    outputImagePath: string,
    crop: NormalizedCoverCrop
): Promise<void> {
    const dims = await getOrientedImageDimensions(inputImagePath);
    const filter = dims
        ? (() => {
              const rect = computePixel4x3Crop(dims.width, dims.height, crop);
              return `crop=${rect.width}:${rect.height}:${rect.left}:${rect.top},scale=${COVER_WIDTH}:${COVER_HEIGHT}:force_original_aspect_ratio=increase,crop=${COVER_WIDTH}:${COVER_HEIGHT}`;
          })()
        : `scale=${COVER_WIDTH}:${COVER_HEIGHT}:force_original_aspect_ratio=increase,crop=${COVER_WIDTH}:${COVER_HEIGHT}`;

    await execFileAsync(
        'ffmpeg',
        [
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            inputImagePath,
            '-an',
            '-vf',
            filter,
            '-frames:v',
            '1',
            '-q:v',
            '2',
            '-y',
            outputImagePath,
        ],
        { timeout: 30_000 }
    );
}

export const cropImageToCover = async (
    inputImagePath: string,
    outputImagePath: string,
    crop: NormalizedCoverCrop
): Promise<void> => {
    try {
        await cropImageToCoverWithSharp(inputImagePath, outputImagePath, crop);
    } catch (sharpErr) {
        console.warn('[cropImageToCover] sharp failed, trying ffmpeg:', sharpErr);
        await cropImageToCoverWithFfmpeg(inputImagePath, outputImagePath, crop);
    }
};

/**
 * Generates an aspect-ratio-safe 4:3 cover thumbnail centered on the frame.
 * Uses 'centre' instead of libvips 'attention' (which prioritizes skin tones like fingers
 * and high-contrast baking tray corners over centered food).
 */
export const createSmartCoverFromImage = async (
    inputImagePath: string,
    outputImagePath: string
): Promise<void> => {
    try {
        await sharp(inputImagePath)
            .rotate()
            .resize(COVER_WIDTH, COVER_HEIGHT, {
                fit: 'cover',
                position: 'centre',
            })
            .jpeg({ quality: 88, mozjpeg: true })
            .toFile(outputImagePath);
    } catch (sharpErr) {
        console.warn('[createSmartCoverFromImage] sharp failed, trying ffmpeg:', sharpErr);
        await execFileAsync(
            'ffmpeg',
            [
                '-hide_banner',
                '-loglevel',
                'error',
                '-i',
                inputImagePath,
                '-an',
                '-vf',
                `scale=${COVER_WIDTH}:${COVER_HEIGHT}:force_original_aspect_ratio=increase,crop=${COVER_WIDTH}:${COVER_HEIGHT}`,
                '-frames:v',
                '1',
                '-q:v',
                '2',
                '-y',
                outputImagePath,
            ],
            { timeout: 30_000 }
        );
    }
};
