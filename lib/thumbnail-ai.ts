import { GoogleGenAI, Type } from '@google/genai';
import { computePixel4x3Crop, getOrientedImageDimensions } from '@/lib/ffmpeg';

export interface ThumbnailAiCandidate {
    index: number;
    filePath: string; // absolute local path
}

export interface ThumbnailCropBox {
    x: number;
    y: number;
    w: number;
    h: number;
}

export interface Box1000 {
    ymin: number;
    xmin: number;
    ymax: number;
    xmax: number;
}

export type FoodBox1000 = Box1000;

export interface ThumbnailAiTopCandidate {
    index: number;
    score: number;
    hasClippedText?: boolean;
    crop: ThumbnailCropBox;
}

interface NormBox {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
}

function toNormBox(box: Box1000, fallback: NormBox): NormBox {
    const clamp1000 = (n: number, fb: number) =>
        Number.isFinite(n) ? Math.max(0, Math.min(1000, n)) : fb;
    const ymin = clamp1000(box.ymin, fallback.y0 * 1000) / 1000;
    const xmin = clamp1000(box.xmin, fallback.x0 * 1000) / 1000;
    const ymax = clamp1000(box.ymax, fallback.y1 * 1000) / 1000;
    const xmax = clamp1000(box.xmax, fallback.x1 * 1000) / 1000;
    return {
        x0: Math.min(xmin, xmax),
        y0: Math.min(ymin, ymax),
        x1: Math.max(xmin, xmax),
        y1: Math.max(ymin, ymax),
    };
}

function boxArea(b: NormBox): number {
    return Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
}

function intersectionArea(a: NormBox, b: NormBox): number {
    const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
    const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
    return ix * iy;
}

/**
 * Returns true if a text box is awkwardly clipped by the crop (visible inside the crop,
 * yet missing > 12% of its height or > 15% of its width).
 * Fully inside (<= 12% edge graze) and fully outside (0% overlap) are both considered clean.
 */
export function isTextPartiallyClipped(crop: ThumbnailCropBox, tb: NormBox): boolean {
    const cb: NormBox = { x0: crop.x, y0: crop.y, x1: crop.x + crop.w, y1: crop.y + crop.h };
    const tbH = tb.y1 - tb.y0;
    const tbW = tb.x1 - tb.x0;
    if (tbH <= 0.002 || tbW <= 0.002) return false;

    const ix = Math.max(0, Math.min(cb.x1, tb.x1) - Math.max(cb.x0, tb.x0));
    const iy = Math.max(0, Math.min(cb.y1, tb.y1) - Math.max(cb.y0, tb.y0));
    if (ix <= 0.002 || iy <= 0.002) return false; // Completely outside -> clean!

    const visibleHeightRatio = iy / tbH;
    const visibleWidthRatio = ix / tbW;

    // Fully readable (tiny edge graze <= 12% height / 15% width allowed) -> clean!
    if (visibleHeightRatio >= 0.88 && visibleWidthRatio >= 0.85) return false;

    return true;
}

/**
 * Enforces a true pixel-space 4:3 aspect ratio for the given image dimensions and clamps inside [0..1].
 */
export function enforce4x3AndClamp(
    crop: ThumbnailCropBox,
    imgWidth = 4,
    imgHeight = 3
): ThumbnailCropBox {
    const safeW = Math.max(1, imgWidth);
    const safeH = Math.max(1, imgHeight);
    const rect = computePixel4x3Crop(safeW, safeH, crop);
    return {
        x: rect.left / safeW,
        y: rect.top / safeH,
        w: rect.width / safeW,
        h: rect.height / safeH,
    };
}

/**
 * Converts Gemini's native 0..1000 bounding box (`ymin, xmin, ymax, xmax`) of the dish
 * into a well-framed 4:3 cover crop with natural breathing room AND deterministic
 * text-clipping avoidance:
 * - Primary goal is always keeping the food well-framed.
 * - If any overlay text box would be half/partially cut off at the top or bottom edge,
 *   evaluates exact vertical shifts to either cleanly EXCLUDE the text or cleanly INCLUDE
 *   all of it, choosing the clean option with the highest food coverage.
 */
export function foodBoxTo4x3Crop(
    box: FoodBox1000,
    imgWidth = 4,
    imgHeight = 3,
    textBoxes: Box1000[] = []
): ThumbnailCropBox {
    const food = toNormBox(box, { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.8 });
    const cx = (food.x0 + food.x1) / 2;
    const cy = (food.y0 + food.y1) / 2;

    // Add 15% breathing room around the detected dish, and prevent extreme zoom-ins
    const isPortrait = imgHeight > imgWidth;
    const minW = isPortrait ? 0.78 : 0.65;
    const w = Math.min(1, Math.max(minW, (food.x1 - food.x0) * 1.15));
    const h = Math.min(1, Math.max(0.25, (food.y1 - food.y0) * 1.15));

    const base = enforce4x3AndClamp(
        {
            x: Math.max(0, Math.min(1 - w, cx - w / 2)),
            y: Math.max(0, Math.min(1 - h, cy - h / 2)),
            w,
            h,
        },
        imgWidth,
        imgHeight
    );

    const normTexts = (textBoxes || [])
        .map((tb) => toNormBox(tb, { x0: 0, y0: 0, x1: 0, y1: 0 }))
        .filter((tb) => boxArea(tb) > 0.0002);

    if (normTexts.length === 0) return base;

    const countClipped = (c: ThumbnailCropBox) =>
        normTexts.filter((tb) => isTextPartiallyClipped(c, tb)).length;

    if (countClipped(base) === 0) return base;

    // Generate candidate 4:3 crops: vertical shifts at base scale, plus (on portrait/narrow crops)
    // full-width candidates so wide centered title overlays are never clipped horizontally either.
    const margin = 0.012;
    const candidateCrops: ThumbnailCropBox[] = [base];
    const basesToTry: ThumbnailCropBox[] = [base];
    if (base.w < 0.98) {
        const wider = enforce4x3AndClamp(
            { x: 0, y: Math.max(0, Math.min(1 - base.h, cy - base.h / 2)), w: 1, h: base.h },
            imgWidth,
            imgHeight
        );
        basesToTry.push(wider);
        candidateCrops.push(wider);
    }

    for (const ref of basesToTry) {
        const clampY = (y: number) => Math.max(0, Math.min(1 - ref.h, y));
        for (const tb of normTexts) {
            if (!isTextPartiallyClipped(ref, tb)) continue;
            // Shift UP to exclude text at bottom
            candidateCrops.push({ x: ref.x, y: clampY(tb.y0 - ref.h - margin), w: ref.w, h: ref.h });
            // Shift DOWN to exclude text at top
            candidateCrops.push({ x: ref.x, y: clampY(tb.y1 + margin), w: ref.w, h: ref.h });
            // Shift DOWN to include text completely at bottom
            candidateCrops.push({ x: ref.x, y: clampY(tb.y1 + margin - ref.h), w: ref.w, h: ref.h });
            // Shift UP to include text completely at top
            candidateCrops.push({ x: ref.x, y: clampY(tb.y0 - margin), w: ref.w, h: ref.h });
        }
    }

    const foodArea = Math.max(0.0001, boxArea(food));
    const scoreCandidate = (c: ThumbnailCropBox) => {
        const cb: NormBox = { x0: c.x, y0: c.y, x1: c.x + c.w, y1: c.y + c.h };
        const clipped = countClipped(c);
        const foodCoverage = intersectionArea(cb, food) / foodArea;
        const distFromIdeal = Math.abs(c.y - base.y) + Math.abs(c.w - base.w) * 0.4;
        // Primary: keep >= 65% of the food; strongly avoid partially clipped text; prefer smaller shift
        const foodPenalty = foodCoverage < 0.65 ? (0.65 - foodCoverage) * 200 : 0;
        return foodCoverage * 100 - clipped * 45 - foodPenalty - distFromIdeal * 18;
    };

    let bestCrop = base;
    let bestScore = scoreCandidate(base);
    for (const c of candidateCrops) {
        const s = scoreCandidate(c);
        if (s > bestScore) {
            bestScore = s;
            bestCrop = c;
        }
    }

    return enforce4x3AndClamp(bestCrop, imgWidth, imgHeight);
}

function isTransientAiError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    return /\b(429|500|502|503|504)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|temporarily/i.test(msg);
}

export async function rankThumbnailCandidatesAI(params: {
    recipeTitle?: string | null;
    recipeDescription?: string | null;
    candidates: ThumbnailAiCandidate[];
}): Promise<ThumbnailAiTopCandidate[]> {
    const { candidates, recipeTitle, recipeDescription } = params;

    if (!process.env.GEMINI_API_KEY) {
        throw new Error('Missing GEMINI_API_KEY');
    }

    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const model = process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash';

    if (!candidates || candidates.length === 0) return [];

    // Read true pixel dimensions of each candidate so crops are normalized accurately for portrait/landscape images
    const dimsByIndex = new Map<number, { width: number; height: number }>();
    for (const c of candidates) {
        const dims = await getOrientedImageDimensions(c.filePath);
        if (dims) dimsByIndex.set(c.index, dims);
    }

    // Upload candidates as image files (reduces prompt-size vs base64).
    const uploaded: { uri: string; mimeType: string; name: string }[] = [];
    for (const c of candidates) {
        const uploadedFile = await ai.files.upload({
            file: c.filePath,
            config: { mimeType: 'image/jpeg' },
        });
        if (!uploadedFile.uri || !uploadedFile.name) {
            throw new Error(`Gemini file upload incomplete for candidate ${c.index}`);
        }
        uploaded.push({
            uri: uploadedFile.uri,
            mimeType: uploadedFile.mimeType || 'image/jpeg',
            name: uploadedFile.name,
        });
    }

    // Wait for all to become ACTIVE (Gemini file processing).
    for (const u of uploaded) {
        let state = 'PROCESSING';
        while (state === 'PROCESSING') {
            const f = await ai.files.get({ name: u.name });
            state = String(f.state ?? 'FAILED');
            if (state !== 'PROCESSING') break;
            await new Promise((r) => setTimeout(r, 2000));
        }
    }

    const labels = candidates
        .map((c) => {
            const d = dimsByIndex.get(c.index);
            return d ? `Image ${c.index} (${d.width}x${d.height})` : `Image ${c.index}`;
        })
        .join(', ');
    const contextHint = [recipeTitle, recipeDescription].filter(Boolean).join(' — ');

    const prompt = `Je kiest de mooiste kookboek-omslagfoto voor het recept${contextHint ? ` (${contextHint})` : ''}.

Er zijn ${candidates.length} kandidaat-afbeeldingen (0-based index): ${labels}.

Selectieregels (in volgorde van belang):
1) PRIMAIR DOEL IS HET ETEN: kies het frame waarop het afgewerkte, smakelijke gerecht het duidelijkst en scherpst te zien is (bord, schaal, pan of smakelijke doorsnede).
2) GEEN VINGERS, HANDEN, GEZICHTEN OF LEGE BAKPLATEN ALS HOOFDONDERWERP: vermijd frames waar handen/vingers, een persoon of een lege bakplaat-rand domineren (een hand die het gerecht vasthoudt mag als het eten duidelijk het hoofdonderwerp is).
3) GEEN BEWEGINGSONSCHERPTE: kies een scherp, rustig frame met goed licht.
4) TEKST-DETECTOR (textBoxes): detecteer ALLE zichtbare overlay-tekst / titels / ondertiteling op het gehele frame (ook tekst boven- of onderin!). Tekst mag volledig in beeld zijn óf volledig buiten beeld vallen — maar NOOIT half afgesneden aan de rand. Omdat jij de exacte foodBox én textBoxes teruggeeft, schuift onze code het 4:3 kader automatisch iets omhoog of omlaag zodat tekst nooit half wordt afgeknipt!
5) LOCATIE VAN HET ETEN (foodBox): geef in 0..1000 coördinaten (ymin, xmin, ymax, xmax) de precieze bounding box van ALLEEN HET ETEN/GERECHT terug.

Geef maximaal 3 visueel verschillende topCandidates (score 0..100, hoogste eerst).`;

    const boxSchema = {
        type: Type.OBJECT,
        properties: {
            ymin: { type: Type.NUMBER, description: 'Bovenkant (0..1000)' },
            xmin: { type: Type.NUMBER, description: 'Linkerkant (0..1000)' },
            ymax: { type: Type.NUMBER, description: 'Onderkant (0..1000)' },
            xmax: { type: Type.NUMBER, description: 'Rechterkant (0..1000)' },
        },
        required: ['ymin', 'xmin', 'ymax', 'xmax'],
    };

    const responseSchema = {
        type: Type.OBJECT,
        properties: {
            topCandidates: {
                type: Type.ARRAY,
                items: {
                    type: Type.OBJECT,
                    properties: {
                        index: { type: Type.NUMBER, description: '0-based index van de kandidaat-afbeelding' },
                        score: { type: Type.NUMBER, description: 'Score 0..100 voor geschiktheid als kookboek-omslagfoto' },
                        foodBox: {
                            ...boxSchema,
                            description: 'Bounding box van het gerecht/eten in 0..1000 coördinaten',
                        },
                        textBoxes: {
                            type: Type.ARRAY,
                            description: 'Bounding boxes van alle zichtbare overlay-tekst/titels/ondertiteling op het frame (leeg [] als er geen tekst is)',
                            items: boxSchema,
                        },
                    },
                    required: ['index', 'score', 'foodBox', 'textBoxes'],
                },
            },
        },
        required: ['topCandidates'],
    };

    const contents: Array<string | { fileData: { fileUri?: string; mimeType?: string } }> = [prompt];
    for (const u of uploaded) {
        contents.push({
            fileData: {
                fileUri: u.uri,
                mimeType: u.mimeType,
            },
        });
    }

    try {
        let response: { text?: string } | undefined;
        const maxAttempts = 3;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                response = await ai.models.generateContent({
                    model,
                    contents,
                    config: {
                        responseMimeType: 'application/json',
                        responseSchema,
                        temperature: 0.1,
                    },
                });
                break;
            } catch (err) {
                if (attempt < maxAttempts && isTransientAiError(err)) {
                    const delay = attempt * 3000;
                    console.warn(`[thumbnail-ai] Transient error (attempt ${attempt}/${maxAttempts}), retrying in ${delay}ms...`);
                    await new Promise((r) => setTimeout(r, delay));
                    continue;
                }
                throw err;
            }
        }

        const jsonStr = response?.text;
        const parsed = JSON.parse(jsonStr || '{}') as { topCandidates?: unknown[] };
        const top = Array.isArray(parsed.topCandidates) ? parsed.topCandidates : [];

        const normalized: ThumbnailAiTopCandidate[] = [];
        for (const rawItem of top.slice(0, 3)) {
            if (typeof rawItem !== 'object' || rawItem === null) continue;
            const item = rawItem as {
                index?: unknown;
                score?: unknown;
                foodBox?: FoodBox1000;
                textBoxes?: Box1000[];
            };
            const index = Number(item.index);
            const score = Number(item.score);
            if (!Number.isFinite(index) || !item.foodBox) continue;
            const dims = dimsByIndex.get(index);
            const textBoxes = Array.isArray(item.textBoxes) ? item.textBoxes : [];
            const crop = foodBoxTo4x3Crop(item.foodBox, dims?.width ?? 4, dims?.height ?? 3, textBoxes);
            const hasClippedText = textBoxes.some((tb) =>
                isTextPartiallyClipped(crop, toNormBox(tb, { x0: 0, y0: 0, x1: 0, y1: 0 }))
            );
            normalized.push({
                index,
                score: Number.isFinite(score) ? score : 0,
                hasClippedText,
                crop,
            });
        }

        // Strongly penalize any candidate that still has half-clipped text after optimal shifting
        normalized.sort((a, b) => {
            const effA = a.score - (a.hasClippedText ? 30 : 0);
            const effB = b.score - (b.hasClippedText ? 30 : 0);
            return effB - effA;
        });

        return normalized;
    } finally {
        for (const u of uploaded) {
            if (!u.name) continue;
            try {
                await ai.files.delete({ name: u.name });
            } catch {
                // ignore
            }
        }
    }
}
