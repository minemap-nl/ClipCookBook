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

export interface FoodBox1000 {
    ymin: number;
    xmin: number;
    ymax: number;
    xmax: number;
}

export interface ThumbnailAiTopCandidate {
    index: number;
    score: number;
    hasClippedText?: boolean;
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

/**
 * Converts Gemini's native 0..1000 bounding box (`ymin, xmin, ymax, xmax`) of the dish
 * into a well-framed 4:3 cover crop with natural breathing room.
 * Prevents over-zooming into tiny blurry corners by enforcing a minimum crop width of 78%
 * on portrait frames (and 65% on landscape frames).
 */
export function foodBoxTo4x3Crop(
    box: FoodBox1000,
    imgWidth = 4,
    imgHeight = 3
): ThumbnailCropBox {
    const clamp1000 = (n: number, fallback: number) =>
        Number.isFinite(n) ? Math.max(0, Math.min(1000, n)) : fallback;

    const ymin = clamp1000(box.ymin, 200);
    const xmin = clamp1000(box.xmin, 100);
    const ymax = clamp1000(box.ymax, 800);
    const xmax = clamp1000(box.xmax, 900);

    const x0 = Math.min(xmin, xmax) / 1000;
    const x1 = Math.max(xmin, xmax) / 1000;
    const y0 = Math.min(ymin, ymax) / 1000;
    const y1 = Math.max(ymin, ymax) / 1000;

    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;

    // Add 15% breathing room around the detected dish, and prevent extreme zoom-ins
    const isPortrait = imgHeight > imgWidth;
    const minW = isPortrait ? 0.78 : 0.65;
    const w = Math.min(1, Math.max(minW, (x1 - x0) * 1.15));
    const h = Math.min(1, Math.max(0.25, (y1 - y0) * 1.15));

    const raw: ThumbnailCropBox = {
        x: Math.max(0, Math.min(1 - w, cx - w / 2)),
        y: Math.max(0, Math.min(1 - h, cy - h / 2)),
        w,
        h,
    };

    return enforce4x3AndClamp(raw, imgWidth, imgHeight);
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
1) HET EINDGERECHT CENTRAAL: kies het frame waarop het afgewerkte, smakelijke gerecht het duidelijkst en scherpst te zien is (bijv. geserveerd op bord, in schaal/pan of een smakelijke doorsnede).
2) TEKST MAG, MAAR NIET HALF AFGESNEDEN: leesbare titeltekst of een mooie hook-tekst over het gerecht is prima (en vaak juist mooi!). Straf frames/uitsnedes wél hard af als tekst half of grotendeels afgesneden wordt (een heel klein randje is geen probleem, zolang het duidelijk leesbaar blijft). Zet hasClippedText=true als belangrijke tekst in de 4:3 uitsnede half of grotendeels wegvalt/onleesbaar wordt.
3) GEEN VINGERS, HANDEN, GEZICHTEN OF LEGE BAKPLATEN: vermijd frames waar handen/vingers, een persoon, een aanrecht of de rand van een lege bakplaat domineren.
4) GEEN BEWEGINGSONSCHERPTE: kies een scherp, rustig frame met goed licht.
5) LOCATIE VAN HET ONDERWERP (foodBox): geef voor elke gekozen afbeelding de bounding box in 0..1000 coördinaten (ymin, xmin, ymax, xmax) rond het GERECHT (inclusief eventuele mooie titeltekst als die bij het gerecht hoort zodat de tekst niet wordt afgeknipt!), NIET rond handen of achtergrond. Wij berekenen daar zelf een nette 4:3 uitsnede omheen.

Geef maximaal 3 visueel verschillende topCandidates (score 0..100, hoogste eerst).`;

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
                        hasClippedText: {
                            type: Type.BOOLEAN,
                            description: 'true als tekst op het beeld half of grotendeels afgesneden/onleesbaar zou worden in de 4:3 uitsnede',
                        },
                        foodBox: {
                            type: Type.OBJECT,
                            description: 'Bounding box van het gerecht (incl. bijbehorende leesbare tekst) in 0..1000 coördinaten',
                            properties: {
                                ymin: { type: Type.NUMBER, description: 'Bovenkant (0..1000)' },
                                xmin: { type: Type.NUMBER, description: 'Linkerkant (0..1000)' },
                                ymax: { type: Type.NUMBER, description: 'Onderkant (0..1000)' },
                                xmax: { type: Type.NUMBER, description: 'Rechterkant (0..1000)' },
                            },
                            required: ['ymin', 'xmin', 'ymax', 'xmax'],
                        },
                    },
                    required: ['index', 'score', 'hasClippedText', 'foodBox'],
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
                hasClippedText?: unknown;
                foodBox?: FoodBox1000;
            };
            const index = Number(item.index);
            const score = Number(item.score);
            const hasClippedText = Boolean(item.hasClippedText);
            if (!Number.isFinite(index) || !item.foodBox) continue;
            const dims = dimsByIndex.get(index);
            normalized.push({
                index,
                score: Number.isFinite(score) ? score : 0,
                hasClippedText,
                crop: foodBoxTo4x3Crop(item.foodBox, dims?.width ?? 4, dims?.height ?? 3),
            });
        }

        // Readable text is totally fine, but heavily penalize half/mostly clipped text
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
