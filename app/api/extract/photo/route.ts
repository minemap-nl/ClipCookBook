import { NextResponse } from 'next/server';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { prisma } from '@/lib/prisma';
import { extractRecipeDataFromImages } from '@/lib/extractor';
import { isAiProcessingEnabled } from '@/lib/process-method';
import { isTrustedAdminRequest } from '@/lib/request-trust';
import { sanitizeText } from '@/lib/sanitize';

export const maxDuration = 300;

const ALLOWED_IMAGE_MIMES: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/heic': '.heic',
    'image/heif': '.heif',
};

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_PHOTOS = 10;

export async function POST(req: Request) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    if (!isAiProcessingEnabled()) {
        return NextResponse.json({ error: 'AI verwerking staat momenteel uit.' }, { status: 403 });
    }

    try {
        const formData = await req.formData();
        const files = formData.getAll('photos') as File[];

        if (!files || files.length === 0) {
            return NextResponse.json({ error: "Geen foto's geselecteerd" }, { status: 400 });
        }
        if (files.length > MAX_PHOTOS) {
            return NextResponse.json({ error: `Maximaal ${MAX_PHOTOS} foto's per keer.` }, { status: 400 });
        }

        const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
        const recentJobsCount = await prisma.importJob.count({
            where: { createdAt: { gte: fifteenMinutesAgo } },
        });

        if (recentJobsCount >= 10) {
            return NextResponse.json({ error: 'Rate limit overschreden. Probeer het later opnieuw.' }, { status: 429 });
        }

        const job = await prisma.importJob.create({
            data: {
                url: 'photo-upload-' + Date.now(),
                status: 'PROCESSING',
                message: "Foto('s) uploaden en analyseren...",
            },
        });

        const thumbsDir = path.join(process.cwd(), 'public', 'thumbnails');
        if (!fs.existsSync(thumbsDir)) {
            fs.mkdirSync(thumbsDir, { recursive: true });
        }

        const savedFilePaths: string[] = [];
        const savedFileNames: string[] = [];

        for (const file of files) {
            const mime = (file.type || '').toLowerCase().trim();
            const ext = ALLOWED_IMAGE_MIMES[mime];
            if (!ext) {
                await prisma.importJob.update({
                    where: { id: job.id },
                    data: { status: 'ERROR', error: 'Ongeldig bestandstype.' },
                });
                return NextResponse.json(
                    { error: "Ongeldig bestandstype. Alleen JPEG, PNG, WebP of HEIC foto's." },
                    { status: 400 }
                );
            }

            if (file.size === 0 || file.size > MAX_IMAGE_BYTES) {
                await prisma.importJob.update({
                    where: { id: job.id },
                    data: { status: 'ERROR', error: 'Bestandsgrootte ongeldig (max 20 MB).' },
                });
                return NextResponse.json({ error: 'Foto is leeg of groter dan 20 MB.' }, { status: 413 });
            }

            const id = crypto.randomUUID();
            const thumbName = `${id}${ext}`;
            const thumbPath = path.join(thumbsDir, thumbName);

            const buffer = Buffer.from(await file.arrayBuffer());
            fs.writeFileSync(thumbPath, buffer);

            savedFilePaths.push(thumbPath);
            savedFileNames.push(`/api/thumbnail/${thumbName}`);
        }

        await prisma.importJob.update({
            where: { id: job.id },
            data: { message: "AI analyseert foto('s)... dit kan even duren." },
        });

        let extracted;
        try {
            extracted = await extractRecipeDataFromImages(savedFilePaths, '');
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            await prisma.importJob.update({
                where: { id: job.id },
                data: { status: 'ERROR', error: msg || 'AI fout' },
            });

            if (msg.toLowerCase().includes('geen recept of voedsel')) {
                return NextResponse.json({ error: msg }, { status: 400 });
            }

            return NextResponse.json({ error: 'Fout bij de AI foto analyse', details: msg }, { status: 500 });
        }

        const finalTitle = sanitizeText(extracted?.title || "Nieuw Recept uit Foto's");
        const finalDescription = extracted?.description ? sanitizeText(extracted.description) : null;
        const finalTags = extracted?.tags || [];

        const primaryThumbnail = savedFileNames.length > 0 ? savedFileNames[0] : null;
        const suggestedThumbnails = savedFileNames.length > 0 ? savedFileNames.join(',') : null;

        await prisma.importJob.update({ where: { id: job.id }, data: { message: 'Recept opslaan...' } });

        const recipe = await prisma.recipe.create({
            data: {
                title: finalTitle,
                description: finalDescription,
                tags: finalTags.length > 0 ? sanitizeText(finalTags.join(',')) : null,
                originalUrl: 'Handmatige Foto Upload',
                videoPath: null,
                thumbnailPath: primaryThumbnail,
                originalThumbnail: primaryThumbnail,
                suggestedThumbnails,
                media: suggestedThumbnails,
                portions: extracted?.portions || 4,
                prepTimeMinutes: extracted?.prepTimeMinutes ?? null,
                cookTimeMinutes: extracted?.cookTimeMinutes ?? null,
                ingredients: {
                    create: (extracted?.ingredients || []).map((i) => ({
                        name: sanitizeText(i.name),
                        amount: i.amount,
                        unit: sanitizeText(i.unit || ''),
                    })),
                },
                steps: {
                    create: (extracted?.steps || []).map((s, idx: number) => ({
                        description: sanitizeText(s),
                        order: idx + 1,
                    })),
                },
            },
        });

        await prisma.importJob.update({
            where: { id: job.id },
            data: { status: 'COMPLETED', recipeId: recipe.id, message: 'Klaar!' },
        });

        return NextResponse.json({ success: true, recipeId: recipe.id });
    } catch (error) {
        console.error('Upload error:', error);
        return NextResponse.json({ error: 'Fout bij upload' }, { status: 500 });
    }
}
