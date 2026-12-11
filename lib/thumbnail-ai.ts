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

export interface ThumbnailAiTopCandidate {
    index: number;
    score: number;
    crop: ThumbnailCropBox;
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

    const prompt = `Je kiest de beste thumbnail/crop voor een recept${contextHint ? ` (${contextHint})` : ''}.

Er zijn ${candidates.length} kandidaat-afbeeldingen: ${labels}.
Kies een 4:3 liggende uitsnede (breedte:hoogte = 4:3 in PIXELS) waarin het gerecht het best en duidelijkst zichtbaar is.

Regels:
1) Geef voorkeur aan een duidelijke weergave van het gerecht (eten dominant). Geen gezichten, geen keuken-gereedschap als hoofdonderwerp.
2) Tekst mag, maar alleen als het niet is afgeknipt/afgesneden. Als er twijfel is: geef voorkeur aan eten boven tekst.
3) Vermijd blurry of bewegingsonscherpte frames.
4) Soms is een close-up of doorsnede (cross section) beter dan het volledige gerecht.
5) Kies voor de cover de meest aantrekkelijke compositie.
6) Belangrijk voor staande (9:16) foto's: een 4:3 uitsnede in PIXELS gebruikt bij volle breedte (w=1.0) slechts ongeveer h=0.42 van de hoogte! Richt (x,y,w,h) precies op waar het eten staat.

Output: kies maximaal 3 beste opties (topCandidates), elk met index en een genormaliseerd crop-rectangle (x,y,w,h) in het bereik 0..1 (x/y zijn top-left).
De opties moeten visueel verschillend zijn.`;

    const responseSchema = {
        type: Type.OBJECT,
        properties: {
            topCandidates: {
                type: Type.ARRAY,
                items: {
                    type: Type.OBJECT,
                    properties: {
                        index: { type: Type.NUMBER, description: '0-based index van de kandidaat afbeelding' },
                        score: { type: Type.NUMBER, description: 'Hoe goed deze kandidaat is als cover' },
                        crop: {
                            type: Type.OBJECT,
                            properties: {
                                x: { type: Type.NUMBER, description: 'Genormaliseerde x (top-left, 0..1)' },
                                y: { type: Type.NUMBER, description: 'Genormaliseerde y (top-left, 0..1)' },
                                w: { type: Type.NUMBER, description: 'Genormaliseerde breedte (0..1)' },
                                h: { type: Type.NUMBER, description: 'Genormaliseerde hoogte (0..1)' },
                            },
                            required: ['x', 'y', 'w', 'h'],
                        },
                    },
                    required: ['index', 'score', 'crop'],
                },
            },
        },
        required: ['topCandidates'],
    };

    const contents: Array<string | { fileData: { fileUri: string; mimeType: string } }> = [prompt];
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
            const item = rawItem as { index?: unknown; score?: unknown; crop?: ThumbnailCropBox };
            const index = Number(item.index);
            const score = Number(item.score);
            const crop = item.crop as ThumbnailCropBox;
            if (!Number.isFinite(index) || !crop) continue;
            const dims = dimsByIndex.get(index);
            normalized.push({
                index,
                score: Number.isFinite(score) ? score : 0,
                crop: enforce4x3AndClamp(crop, dims?.width ?? 4, dims?.height ?? 3),
            });
        }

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
