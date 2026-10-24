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
    const x = Number.isFinite(crop.x) ? crop.x : 0;
    const y = Number.isFinite(crop.y) ? crop.y : 0;
    const w = Number.isFinite(crop.w) ? crop.w : 1;
    const h = Number.isFinite(crop.h) ? crop.h : 1;

    const meta = await sharp(inputImagePath).metadata();
    const iw = meta.width ?? 1;
    const ih = meta.height ?? 1;

    const left = Math.max(0, Math.min(iw - 1, Math.round(iw * x)));
    const top = Math.max(0, Math.min(ih - 1, Math.round(ih * y)));
    const width = Math.max(1, Math.min(iw - left, Math.round(iw * w)));
    const height = Math.max(1, Math.min(ih - top, Math.round(ih * h)));

    await sharp(inputImagePath)
        .extract({ left, top, width, height })
        .resize(800, 600, { fit: 'fill' })
        .jpeg({ quality: 85 })
        .toFile(outputImagePath);
}

async function cropImageToCoverWithFfmpeg(
    inputImagePath: string,
    outputImagePath: string,
    crop: NormalizedCoverCrop
): Promise<void> {
    const x = Number.isFinite(crop.x) ? crop.x : 0;
    const y = Number.isFinite(crop.y) ? crop.y : 0;
    const w = Number.isFinite(crop.w) ? crop.w : 1;
    const h = Number.isFinite(crop.h) ? crop.h : 1;

    const fmt = (n: number) => n.toFixed(6);
    const filter = `crop=w=iw*${fmt(w)}:h=ih*${fmt(h)}:x=iw*${fmt(x)}:y=ih*${fmt(y)}:exact=1,scale=800:600`;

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
