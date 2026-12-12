import { NextResponse } from 'next/server';
import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { prisma } from '@/lib/prisma';
import { canonicalSourceUrl } from '@/lib/normalize-source-url';
import { isTrustedAdminRequest } from '@/lib/request-trust';
import { parseSafeBase64Image, sanitizeText } from '@/lib/sanitize';

export const dynamic = 'force-dynamic';

const ALLOWED_IMAGE_MIMES: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/heic': '.heic',
    'image/heif': '.heif',
};

const ALLOWED_VIDEO_MIMES: Record<string, string> = {
    'video/mp4': '.mp4',
    'video/quicktime': '.mov',
    'video/webm': '.webm',
};

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_VIDEO_BYTES = 150 * 1024 * 1024;

interface IncomingIngredient {
    name?: string;
    amount?: string | number | null;
    unit?: string | null;
}

type IncomingStep = string | { description?: string };

// Haal alle recepten op
export async function GET(req: Request) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    try {
        const recipes = await prisma.recipe.findMany({
            orderBy: { createdAt: 'desc' },
            include: { ingredients: true },
        });

        const transformVid = (p: string | null) => {
            if (!p) return null;
            return p
                .replace(/^\/videos\//, '/api/v/')
                .replace(/^\/api\/video\//, '/api/v/')
                .replace(/\.mp4$/i, '');
        };

        const transformed = recipes.map((r) => ({
            ...r,
            thumbnailPath: r.thumbnailPath?.replace(/^\/thumbnails\//, '/api/thumbnail/') ?? null,
            videoPath: transformVid(r.videoPath),
            media:
                r.media
                    ?.split(',')
                    .map((item) => {
                        const trimmed = item.trim();
                        if (
                            trimmed.includes('/api/v/') ||
                            trimmed.includes('/api/video/') ||
                            trimmed.includes('/videos/') ||
                            trimmed.match(/\.(mp4|mov|webm)$/i)
                        ) {
                            return transformVid(trimmed);
                        }
                        return trimmed;
                    })
                    .join(',') ?? null,
        }));

        return NextResponse.json(transformed);
    } catch (e) {
        console.error('[GET /api/recept] Database error:', e);
        return NextResponse.json(
            { error: 'Database nog niet geïnitialiseerd. Voer `bunx prisma db push` uit.' },
            { status: 500 }
        );
    }
}

// Handmatig een recept toevoegen (Ondersteunt JSON én FormData voor video/foto uploads)
export async function POST(req: Request) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    try {
        const contentType = req.headers.get('content-type') || '';

        let title = 'Naamloos Recept';
        let description: string | null = null;
        let tags: string | null = null;
        let portions = 4;
        let originalUrl: string | null = null;
        let ingredientsData: IncomingIngredient[] = [];
        let stepsData: IncomingStep[] = [];
        let videoPath: string | null = null;
        let thumbnailPath: string | null = null;
        let mediaGallery: string | null = null;

        if (contentType.includes('multipart/form-data')) {
            const formData = await req.formData();
            title = (formData.get('title') as string) || 'Naamloos Recept';
            description = (formData.get('description') as string) || null;
            tags = (formData.get('tags') as string) || null;
            portions = Math.max(1, Math.min(100, parseInt((formData.get('portions') as string) || '4', 10) || 4));
            originalUrl = (formData.get('originalUrl') as string) || null;

            const ingredientsStr = formData.get('ingredients') as string;
            if (ingredientsStr) ingredientsData = JSON.parse(ingredientsStr);

            const stepsStr = formData.get('steps') as string;
            if (stepsStr) stepsData = JSON.parse(stepsStr);

            const thumbnailData = formData.get('thumbnail') as string;
            if (thumbnailData && thumbnailData.startsWith('data:image')) {
                const parsed = parseSafeBase64Image(thumbnailData);
                if (parsed) {
                    const thumbsDir = path.join(process.cwd(), 'public', 'thumbnails');
                    await fs.mkdir(thumbsDir, { recursive: true });
                    const filename = `crop-${crypto.randomUUID()}${parsed.ext}`;
                    await fs.writeFile(path.join(thumbsDir, filename), parsed.buffer);
                    thumbnailPath = `/api/thumbnail/${filename}`;
                }
            }

            const mediaFiles = formData.getAll('mediaFiles') as File[];

            if (mediaFiles && mediaFiles.length > 0) {
                const videosDir = path.join(process.cwd(), 'public', 'videos');
                const thumbsDir = path.join(process.cwd(), 'public', 'thumbnails');

                await fs.mkdir(videosDir, { recursive: true });
                await fs.mkdir(thumbsDir, { recursive: true });

                const savedMediaPaths: string[] = [];

                for (const file of mediaFiles.slice(0, 15)) {
                    if (!file || file.size === 0) continue;

                    const mime = (file.type || '').toLowerCase().trim();
                    const videoExt = ALLOWED_VIDEO_MIMES[mime];
                    const imageExt = ALLOWED_IMAGE_MIMES[mime];
                    if (!videoExt && !imageExt) {
                        return NextResponse.json(
                            { error: 'Ongeldig bestandstype in mediaFiles.' },
                            { status: 400 }
                        );
                    }

                    const isVid = Boolean(videoExt);
                    const maxSize = isVid ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
                    if (file.size > maxSize) {
                        return NextResponse.json({ error: 'Mediabestand is te groot.' }, { status: 413 });
                    }

                    const ext = videoExt || imageExt;
                    const id = crypto.randomUUID();
                    const filename = `${id}${ext}`;
                    const targetDir = isVid ? videosDir : thumbsDir;

                    const buffer = Buffer.from(await file.arrayBuffer());
                    await fs.writeFile(path.join(/*turbopackIgnore: true*/ targetDir, filename), buffer);

                    savedMediaPaths.push(isVid ? `/api/v/${id}` : `/api/thumbnail/${filename}`);
                }

                if (savedMediaPaths.length > 0) {
                    const v = savedMediaPaths.find((p) => p.includes('/api/v/')) || null;
                    if (v) videoPath = v;
                    const thumbFromMedia = savedMediaPaths.find((p) => p.includes('/api/thumbnail/')) || null;
                    if (thumbFromMedia && !thumbnailPath) thumbnailPath = thumbFromMedia;
                    mediaGallery = savedMediaPaths.join(',');
                }
            }
        } else {
            const data = await req.json();
            title = data.title || 'Naamloos Recept';
            description = data.description || null;
            tags = data.tags || null;
            portions = Math.max(1, Math.min(100, (data.portions ? parseInt(data.portions, 10) : 4) || 4));
            originalUrl = data.originalUrl || null;
            ingredientsData = Array.isArray(data.ingredients) ? data.ingredients : [];
            stepsData = Array.isArray(data.steps) ? data.steps : [];
        }

        const recipe = await prisma.recipe.create({
            data: {
                title: sanitizeText(title),
                description: description ? sanitizeText(description) : null,
                tags: tags ? sanitizeText(tags) : null,
                portions,
                originalUrl: originalUrl
                    ? /^\s*https?:\/\//i.test(originalUrl)
                        ? canonicalSourceUrl(originalUrl) || sanitizeText(originalUrl)
                        : sanitizeText(originalUrl)
                    : null,
                videoPath,
                thumbnailPath,
                originalThumbnail: thumbnailPath,
                media: mediaGallery,
                ingredients: {
                    create: ingredientsData.map((i) => ({
                        name: sanitizeText(i.name),
                        amount:
                            i.amount !== null && i.amount !== undefined && i.amount !== '' && !Number.isNaN(parseFloat(String(i.amount)))
                                ? parseFloat(String(i.amount))
                                : null,
                        unit: sanitizeText(i.unit || ''),
                    })),
                },
                steps: {
                    create: stepsData.map((s, idx: number) => ({
                        description: sanitizeText(typeof s === 'string' ? s : s.description),
                        order: idx + 1,
                    })),
                },
            },
        });
        return NextResponse.json({ success: true, recipeId: recipe.id });
    } catch (e) {
        console.error('Create recipe error:', e);
        return NextResponse.json({ error: 'Kan recept niet toevoegen' }, { status: 500 });
    }
}
