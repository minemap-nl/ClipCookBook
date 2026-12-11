import ffmpeg from 'fluent-ffmpeg';
import path from 'path';
import sharp from 'sharp';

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
        // Requested box is wider than 4:3 -> expand height to preserve width if room allows, otherwise shrink width
        const expandedH = reqW / COVER_ASPECT;
        if (expandedH <= safeIh) {
            reqH = expandedH;
        } else {
            reqH = safeIh;
            reqW = reqH * COVER_ASPECT;
        }
    } else if (currentAspect < COVER_ASPECT) {
        // Requested box is taller than 4:3 (common on 9:16 portrait reels) -> expand width if room allows, otherwise shrink height
        const expandedW = reqH * COVER_ASPECT;
        if (expandedW <= safeIw) {
            reqW = expandedW;
        } else {
            reqW = safeIw;
            reqH = reqW / COVER_ASPECT;
        }
    }

    // Final safety fit inside image bounds while preserving exact 4:3 aspect ratio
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

/** Reads post-EXIF-rotation pixel dimensions of an image file. */
export async function getOrientedImageDimensions(
    imagePath: string
): Promise<{ width: number; height: number } | null> {
    try {
        const meta = await sharp(imagePath).metadata();
        if (!meta.width || !meta.height) return null;
        // EXIF orientations 5..8 rotate 90°/270°, swapping width and height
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
    return new Promise((resolve) => {
        const absoluteOutputDir = path.join(process.cwd(), outputDir);
        const generatedFiles: string[] = [];

        const timestamps = options?.timestamps ?? ['3%', '10%', '97%'];
        const heightSize = options?.heightSize ?? '?x720';

        ffmpeg(videoPath)
            .on('end', () => {
                const candidates: ThumbnailCandidate[] = generatedFiles.map((file, i) => {
                    const filePath = path.join(absoluteOutputDir, file);
                    const timestamp = timestamps[i] ?? String(i);
                    return {
                        index: i,
                        timestamp,
                        fileName: file,
                        filePath,
                        url: `/api/thumbnail/${file}`,
                    };
                });
                resolve(candidates);
            })
            .on('error', (err) => {
                console.error('Error generating thumbnails:', err);
                resolve([]);
            })
            .on('filenames', (filenames) => {
                generatedFiles.push(...filenames);
            })
            .screenshots({
                timestamps,
                folder: absoluteOutputDir,
                filename: `${baseThumbnailName}-%i.jpg`,
                size: heightSize,
            });
    });
};

async function cropImageToCoverWithSharp(
    inputImagePath: string,
    outputImagePath: string,
    crop: NormalizedCoverCrop
): Promise<void> {
    // Auto-rotate EXIF first so extract coordinates match visual orientation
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
    let filter: string;

    if (dims) {
        const rect = computePixel4x3Crop(dims.width, dims.height, crop);
        filter = `crop=${rect.width}:${rect.height}:${rect.left}:${rect.top},scale=${COVER_WIDTH}:${COVER_HEIGHT}:force_original_aspect_ratio=increase,crop=${COVER_WIDTH}:${COVER_HEIGHT}`;
    } else {
        // Fallback that NEVER stretches: force_original_aspect_ratio=increase + center crop
        filter = `scale=${COVER_WIDTH}:${COVER_HEIGHT}:force_original_aspect_ratio=increase,crop=${COVER_WIDTH}:${COVER_HEIGHT}`;
    }

    await new Promise<void>((resolve, reject) => {
        ffmpeg(inputImagePath)
            .noAudio()
            .videoFilters(filter)
            .outputOptions(['-frames:v 1', '-q:v 2', '-y'])
            .on('end', () => resolve())
            .on('error', (err) => reject(err))
            .save(outputImagePath);
    });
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
 * Generates an aspect-ratio-safe 4:3 cover thumbnail using libvips saliency ('attention') cropping.
 * Fast, zero API calls, never squashes portrait or landscape images.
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
                position: sharp.strategy.attention,
            })
            .jpeg({ quality: 88, mozjpeg: true })
            .toFile(outputImagePath);
    } catch (sharpErr) {
        console.warn('[createSmartCoverFromImage] sharp failed, trying ffmpeg:', sharpErr);
        await new Promise<void>((resolve, reject) => {
            ffmpeg(inputImagePath)
                .noAudio()
                .videoFilters(
                    `scale=${COVER_WIDTH}:${COVER_HEIGHT}:force_original_aspect_ratio=increase,crop=${COVER_WIDTH}:${COVER_HEIGHT}`
                )
                .outputOptions(['-frames:v 1', '-q:v 2', '-y'])
                .on('end', () => resolve())
                .on('error', (err) => reject(err))
                .save(outputImagePath);
        });
    }
};
