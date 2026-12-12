import { describe, expect, test } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import {
    buildHeightScaleFilter,
    computePixel4x3Crop,
    createSmartCoverFromImage,
    cropImageToCover,
    parseTimestampToSeconds,
} from './ffmpeg';
import { enforce4x3AndClamp, foodBoxTo4x3Crop } from './thumbnail-ai';

describe('computePixel4x3Crop', () => {
    test('enforces true 4:3 pixel aspect ratio on 9:16 portrait frames (405x720)', () => {
        // Simulates AI returning a tall normalized box on a vertical Reel frame
        const rect = computePixel4x3Crop(405, 720, { x: 0, y: 0.1, w: 1.0, h: 0.75 });
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.top).toBeGreaterThanOrEqual(0);
        expect(rect.left + rect.width).toBeLessThanOrEqual(405);
        expect(rect.top + rect.height).toBeLessThanOrEqual(720);
        const ratio = rect.width / rect.height;
        expect(Math.abs(ratio - 4 / 3)).toBeLessThan(0.02);
    });

    test('enforces true 4:3 pixel aspect ratio on 16:9 landscape frames (1920x1080)', () => {
        const rect = computePixel4x3Crop(1920, 1080, { x: 0, y: 0, w: 1, h: 1 });
        expect(rect.width).toBe(1440);
        expect(rect.height).toBe(1080);
        expect(rect.left).toBe(240);
        expect(rect.top).toBe(0);
    });

    test('enforce4x3AndClamp preserves 4:3 in pixel space for portrait 1080x1920', () => {
        const norm = enforce4x3AndClamp({ x: 0.1, y: 0.2, w: 0.8, h: 0.6 }, 1080, 1920);
        const pxW = norm.w * 1080;
        const pxH = norm.h * 1920;
        expect(Math.abs(pxW / pxH - 4 / 3)).toBeLessThan(0.02);
        expect(norm.x).toBeGreaterThanOrEqual(0);
        expect(norm.y).toBeGreaterThanOrEqual(0);
        expect(norm.x + norm.w).toBeLessThanOrEqual(1.0001);
        expect(norm.y + norm.h).toBeLessThanOrEqual(1.0001);
    });

    test('foodBoxTo4x3Crop frames portrait dish cleanly without over-zooming into tiny corners', () => {
        // Small detected food box in upper-middle of 1080x1920 portrait Reel
        const norm = foodBoxTo4x3Crop({ ymin: 300, xmin: 350, ymax: 550, xmax: 650 }, 1080, 1920);
        // Enforces >= 78% width on portrait so it never zooms tightly into a blurry corner
        expect(norm.w).toBeGreaterThanOrEqual(0.77);
        const pxW = norm.w * 1080;
        const pxH = norm.h * 1920;
        expect(Math.abs(pxW / pxH - 4 / 3)).toBeLessThan(0.02);
        expect(norm.x).toBeGreaterThanOrEqual(0);
        expect(norm.y).toBeGreaterThanOrEqual(0);
    });

    test('foodBoxTo4x3Crop shifts upward to avoid half-clipped bottom text (Nutella cookie case)', () => {
        // 1080x1920 portrait frame: cookie is centered at y=300..660; text sits right below at y=680..770
        // Without text avoidance, the 4:3 crop (height ~0.422) spans y≈0.269..0.691, slicing into the top of the text!
        const food = { ymin: 300, xmin: 120, ymax: 660, xmax: 880 };
        const text = [{ ymin: 680, xmin: 150, ymax: 770, xmax: 850 }];
        const norm = foodBoxTo4x3Crop(food, 1080, 1920, text);
        // Should shift slightly UP so the bottom of the crop stays above y=0.680 (text 100% out of frame!)
        expect(norm.y + norm.h).toBeLessThanOrEqual(0.68);
        // Food remains well inside the frame
        expect(norm.y).toBeLessThanOrEqual(0.3);
    });

    test('foodBoxTo4x3Crop keeps centered readable title text cleanly inside the crop (Bolognese case)', () => {
        // 1080x1920 portrait frame: food at y=280..680, wide title centered over sauce at y=460..560
        const food = { ymin: 280, xmin: 200, ymax: 680, xmax: 800 };
        const text = [{ ymin: 460, xmin: 40, ymax: 560, xmax: 960 }];
        const norm = foodBoxTo4x3Crop(food, 1080, 1920, text);
        // Full text stays cleanly inside the crop both vertically and horizontally
        expect(norm.y).toBeLessThanOrEqual(0.46);
        expect(norm.y + norm.h).toBeGreaterThanOrEqual(0.56);
        expect(norm.x).toBeLessThanOrEqual(0.05);
        expect(norm.x + norm.w).toBeGreaterThanOrEqual(0.95);
    });

    test('foodBoxTo4x3Crop shifts downward to avoid half-clipped top text', () => {
        // 1080x1920 portrait frame: food at y=380..720, caption banner right above at y=240..360
        const food = { ymin: 380, xmin: 120, ymax: 720, xmax: 880 };
        const text = [{ ymin: 240, xmin: 150, ymax: 360, xmax: 850 }];
        const norm = foodBoxTo4x3Crop(food, 1080, 1920, text);
        // Should shift slightly DOWN so the top of the crop clears y=0.360 (text 100% out of frame)
        expect(norm.y).toBeGreaterThanOrEqual(0.36);
        expect(norm.y + norm.h).toBeGreaterThanOrEqual(0.72);
    });

    test('cropImageToCover and createSmartCoverFromImage produce exact 800x600 JPEG without throwing', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-crop-'));
        const src = path.join(tmpDir, 'portrait.jpg');
        const outCrop = path.join(tmpDir, 'out-crop.jpg');
        const outSmart = path.join(tmpDir, 'out-smart.jpg');

        try {
            await sharp({
                create: { width: 405, height: 720, channels: 3, background: { r: 220, g: 120, b: 80 } },
            })
                .jpeg()
                .toFile(src);

            await cropImageToCover(src, outCrop, { x: 0, y: 0.2, w: 1, h: 0.5 });
            const meta1 = await sharp(outCrop).metadata();
            expect(meta1.width).toBe(800);
            expect(meta1.height).toBe(600);

            await createSmartCoverFromImage(src, outSmart);
            const meta2 = await sharp(outSmart).metadata();
            expect(meta2.width).toBe(800);
            expect(meta2.height).toBe(600);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('parseTimestampToSeconds handles percentages, clock strings, and raw seconds', () => {
        expect(parseTimestampToSeconds('50%', 60)).toBe(30);
        expect(parseTimestampToSeconds('100%', 60)).toBe(59.9);
        expect(parseTimestampToSeconds('01:30', 120)).toBe(90);
        expect(parseTimestampToSeconds('00:01:05', 120)).toBe(65);
        expect(parseTimestampToSeconds('12.5', 120)).toBe(12.5);
        expect(parseTimestampToSeconds('50%', null)).toBe(0);
    });

    test('buildHeightScaleFilter creates aspect-preserving scale filter', () => {
        expect(buildHeightScaleFilter('?x720')).toBe('scale=-2:720');
        expect(buildHeightScaleFilter('?x480')).toBe('scale=-2:480');
        expect(buildHeightScaleFilter('invalid')).toBe('scale=-2:720');
    });
});
