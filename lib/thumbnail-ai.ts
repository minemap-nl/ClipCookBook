import { GoogleGenAI, Type } from '@google/genai';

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

function clamp(n: number, min: number, max: number) {
    return Math.max(min, Math.min(max, n));
}

function enforce4x3AndClamp(crop: ThumbnailCropBox): ThumbnailCropBox {
    // Keep crop centered, but force a 4:3 aspect ratio and clamp inside the image.
    let x = crop.x;
    let y = crop.y;
    let w = crop.w;
    let h = crop.h;

    if (!Number.isFinite(x)) x = 0;
    if (!Number.isFinite(y)) y = 0;
    if (!Number.isFinite(w) || w <= 0) w = 1;
    if (!Number.isFinite(h) || h <= 0) h = 1;

    const target = 4 / 3;
    const aspect = w / h;
    const cx = x + w / 2;
    const cy = y + h / 2;

    if (aspect > target) {
        // Too wide -> increase height
        const newH = w / target;
        h = newH;
    } else {
        // Too tall -> increase width
        const newW = h * target;
        w = newW;
    }

    w = clamp(w, 0.01, 1);
    h = clamp(h, 0.01, 1);

    x = cx - w / 2;
    y = cy - h / 2;

    x = clamp(x, 0, 1 - w);
    y = clamp(y, 0, 1 - h);

    return { x, y, w, h };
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
    const model = (process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash');

    if (!candidates || candidates.length === 0) return [];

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
        let state: string = 'PROCESSING';
        while (state === 'PROCESSING') {
            const f = await ai.files.get({ name: u.name });
            state = String(f.state ?? 'FAILED');
            if (state !== 'PROCESSING') break;
            await new Promise((r) => setTimeout(r, 2000));
        }
    }

    const labels = candidates.map((c) => `Image ${c.index}`).join(', ');
    const prompt = `Je kiest de beste thumbnail/crop voor een recept.

Er zijn N kandidaat-afbeeldingen: ${labels}.
Voor elk: kies/maak een crop met een 4:3 beeldverhouding waarin het eten het best en het duidelijkst zichtbaar is.

Regels:
1) Geef voorkeur aan een duidelijke weergave van het gerecht (eten dominant). Geen gezichten, geen keuken-gereedschap als hoofdonderwerp.
2) Tekst mag, maar alleen als het niet is afgeknipt/afgesneden. Als er twijfel is: geef voorkeur aan eten boven tekst.
3) Vermijd blurry of bewegingsonscherpte frames.
4) Soms is een close-up of doorsnede (cross section) beter dan het volledige gerecht.
5) Kies voor de cover de meest aantrekkelijke compositie.

Output: kies precies 3 beste opties (topCandidates), elk met index en een genormaliseerd crop-rectangle (x,y,w,h) in het bereik 0..1 (x/y zijn top-left). Zorg dat crop exact 4:3 is (w/h=4/3).
De 3 opties moeten visueel verschillend zijn. Het is toegestaan dat meerdere opties van dezelfde bronafbeelding komen, mits de crop/compositie duidelijk verschilt.`;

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
                                x: { type: Type.NUMBER, description: 'Genormaliseerde x (top-left)' },
                                y: { type: Type.NUMBER, description: 'Genormaliseerde y (top-left)' },
                                w: { type: Type.NUMBER, description: 'Genormaliseerde breedte' },
                                h: { type: Type.NUMBER, description: 'Genormaliseerde hoogte' },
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

    const contents: any[] = [prompt];
    // Attach each uploaded file in the same order as candidates.
    for (const u of uploaded) {
        contents.push({
            fileData: {
                fileUri: u.uri,
                mimeType: u.mimeType,
            },
        });
    }

    try {
        const response = await ai.models.generateContent({
            model,
            contents,
            config: {
                responseMimeType: 'application/json',
                responseSchema,
                temperature: 0.1,
            },
        });

        const jsonStr = response.text;
        const parsed = JSON.parse(jsonStr || '{}');
        const top: any[] = Array.isArray(parsed.topCandidates) ? parsed.topCandidates : [];

        const normalized: ThumbnailAiTopCandidate[] = [];
        for (const item of top.slice(0, 3)) {
            if (typeof item !== 'object' || item === null) continue;
            const index = Number(item.index);
            const score = Number(item.score);
            const crop = item.crop as ThumbnailCropBox;
            if (!Number.isFinite(index) || !crop) continue;
            normalized.push({
                index,
                score: Number.isFinite(score) ? score : 0,
                crop: enforce4x3AndClamp(crop),
            });
        }

        return normalized;
    } finally {
        // Best-effort cleanup.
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

