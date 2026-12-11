import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import fs from 'fs/promises';
import path from 'path';
import { getClientIp, isTrustedAdminRequest } from '@/lib/request-trust';
import { parseSafeBase64Image, sanitizeText } from '@/lib/sanitize';

export const dynamic = 'force-dynamic';

// In-memory rate limiter per IP (max 100 requests per kwartier)
const rateLimitMap = new Map<string, { count: number; resetTime: number }>();
const RATE_LIMIT = 100;
const TIME_WINDOW_MS = 15 * 60 * 1000;

function checkRateLimit(req: Request) {
    const ip = getClientIp(req) || 'unknown';
    const now = Date.now();

    if (rateLimitMap.size > 500) {
        for (const [k, v] of rateLimitMap.entries()) {
            if (v.resetTime < now) rateLimitMap.delete(k);
        }
    }

    const record = rateLimitMap.get(ip);
    if (!record || record.resetTime < now) {
        rateLimitMap.set(ip, { count: 1, resetTime: now + TIME_WINDOW_MS });
        return true;
    }

    if (record.count >= RATE_LIMIT) {
        return false;
    }

    record.count++;
    return true;
}

export async function GET(req: Request, props: { params: Promise<{ id: string }> }) {
    if (!checkRateLimit(req)) {
        return NextResponse.json({ error: 'Te veel aanvragen, probeer het later opnieuw' }, { status: 429 });
    }

    const params = await props.params;
    const recipe = await prisma.recipe.findUnique({
        where: { id: params.id },
        include: { ingredients: true, steps: { orderBy: { order: 'asc' } } },
    });

    if (!recipe) return NextResponse.json({ error: 'Recept niet gevonden' }, { status: 404 });

    const transformVid = (p: string | null) => {
        if (!p) return null;
        return p
            .replace(/^\/videos\//, '/api/v/')
            .replace(/^\/api\/video\//, '/api/v/')
            .replace(/\.mp4$/i, '');
    };

    const transformThumb = (p: string | null | undefined) =>
        p?.replace(/^\/thumbnails\//, '/api/thumbnail/') ?? null;

    const transformed = {
        ...recipe,
        thumbnailPath: transformThumb(recipe.thumbnailPath),
        originalThumbnail: transformThumb(recipe.originalThumbnail),
        suggestedThumbnails: recipe.suggestedThumbnails
            ? recipe.suggestedThumbnails
                  .split(',')
                  .map((s) => transformThumb(s.trim()) || '')
                  .filter(Boolean)
                  .join(',')
            : null,
        videoPath: transformVid(recipe.videoPath),
        media:
            recipe.media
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
    };

    return NextResponse.json(transformed);
}

export async function PUT(req: Request, props: { params: Promise<{ id: string }> }) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    try {
        const params = await props.params;
        const body = await req.json();
        const {
            title,
            description,
            tags,
            portions,
            prepTimeMinutes,
            cookTimeMinutes,
            ingredients,
            steps,
            thumbnailPath,
            suggestedThumbnails,
            editMedia,
        } = body;

        let finalThumbnailPath: string | undefined | null = undefined;
        let finalVideoPath: string | undefined | null = undefined;
        let finalMediaGallery: string | undefined | null = undefined;

        if (editMedia && Array.isArray(editMedia)) {
            const safeMedia = editMedia.filter((u: unknown): u is string => typeof u === 'string');
            finalVideoPath = safeMedia.find((url) => url.includes('/api/v/') || url.match(/\.(mp4|mov|webm)$/i)) || null;
            finalMediaGallery = safeMedia.join(',');
        }

        if (typeof thumbnailPath !== 'undefined') {
            finalThumbnailPath = typeof thumbnailPath === 'string' ? thumbnailPath : null;
        }

        if (finalThumbnailPath && finalThumbnailPath.startsWith('data:image')) {
            const parsed = parseSafeBase64Image(finalThumbnailPath);
            if (!parsed) {
                return NextResponse.json({ error: 'Ongeldige omslagfoto-data' }, { status: 400 });
            }
            const safeId = path.basename(params.id).replace(/[^a-zA-Z0-9_-]/g, '');
            const fileName = `custom-thumb-${safeId}-${Date.now()}${parsed.ext}`;
            const thumbsDir = path.join(process.cwd(), 'public', 'thumbnails');
            await fs.mkdir(thumbsDir, { recursive: true });
            await fs.writeFile(path.join(thumbsDir, fileName), parsed.buffer);
            finalThumbnailPath = `/api/thumbnail/${fileName}`;

            if (finalMediaGallery && Array.isArray(editMedia)) {
                finalMediaGallery = editMedia
                    .map((url: string) => (typeof url === 'string' && url.startsWith('data:image') ? finalThumbnailPath : url))
                    .join(',');
            }
        }

        let finalSuggestedThumbnails = suggestedThumbnails;
        if (finalSuggestedThumbnails) {
            let sugList: string[] = [];
            if (Array.isArray(finalSuggestedThumbnails)) {
                sugList = finalSuggestedThumbnails.filter((s: unknown): s is string => typeof s === 'string');
            } else if (typeof finalSuggestedThumbnails === 'string') {
                sugList = finalSuggestedThumbnails
                    .split(',')
                    .map((s: string) => s.trim())
                    .filter(Boolean);
            }

            const processedList: string[] = [];
            const safeId = path.basename(params.id).replace(/[^a-zA-Z0-9_-]/g, '');
            const thumbsDir = path.join(process.cwd(), 'public', 'thumbnails');
            for (let i = 0; i < sugList.length; i++) {
                const item = sugList[i];
                if (item.startsWith('data:image')) {
                    const parsed = parseSafeBase64Image(item);
                    if (parsed) {
                        const fileName = `suggest-thumb-${safeId}-${Date.now()}-${i}${parsed.ext}`;
                        await fs.mkdir(thumbsDir, { recursive: true });
                        await fs.writeFile(path.join(thumbsDir, fileName), parsed.buffer);
                        processedList.push(`/api/thumbnail/${fileName}`);
                    }
                } else {
                    processedList.push(item);
                }
            }
            finalSuggestedThumbnails = processedList.join(',');
        }

        const recipe = await prisma.$transaction(async (tx) => {
            const currentRecipe = await tx.recipe.findUnique({ where: { id: params.id } });
            if (!currentRecipe) return null;

            const safePortions = Math.max(1, Math.min(100, parseInt(String(portions ?? currentRecipe.portions), 10) || 4));
            const parseMinutes = (val: unknown): number | null | undefined => {
                if (val === undefined) return undefined;
                if (val === null || val === '') return null;
                const n = parseInt(String(val), 10);
                if (!Number.isFinite(n) || n < 0) return null;
                return Math.min(1440, n);
            };
            const updateData: Record<string, unknown> = {
                title: typeof title === 'string' ? sanitizeText(title) : currentRecipe.title,
                description: typeof description === 'string' ? sanitizeText(description) : description === null ? null : currentRecipe.description,
                tags: typeof tags === 'string' ? sanitizeText(tags) : tags === null ? null : currentRecipe.tags,
                portions: safePortions,
            };
            const parsedPrep = parseMinutes(prepTimeMinutes);
            const parsedCook = parseMinutes(cookTimeMinutes);
            if (parsedPrep !== undefined) updateData.prepTimeMinutes = parsedPrep;
            if (parsedCook !== undefined) updateData.cookTimeMinutes = parsedCook;

            if (finalThumbnailPath !== undefined) {
                updateData.thumbnailPath = finalThumbnailPath;
                if (!currentRecipe.originalThumbnail && currentRecipe.thumbnailPath) {
                    updateData.originalThumbnail = currentRecipe.thumbnailPath;
                }
            }
            if (finalVideoPath !== undefined) {
                updateData.videoPath = finalVideoPath;
            }
            if (finalMediaGallery !== undefined) {
                updateData.media = finalMediaGallery;
            }
            if (finalSuggestedThumbnails !== undefined) {
                updateData.suggestedThumbnails = finalSuggestedThumbnails;
            }

            await tx.recipe.update({
                where: { id: params.id },
                data: updateData,
            });

            if (Array.isArray(ingredients)) {
                await tx.ingredient.deleteMany({ where: { recipeId: params.id } });
                if (ingredients.length > 0) {
                    await tx.ingredient.createMany({
                        data: (ingredients as Array<{ name?: string; amount?: string | number | null; unit?: string | null }>).map((i) => ({
                            recipeId: params.id,
                            name: sanitizeText(i.name || ''),
                            amount:
                                i.amount !== null && i.amount !== undefined && i.amount !== '' && !Number.isNaN(parseFloat(String(i.amount)))
                                    ? parseFloat(String(i.amount))
                                    : null,
                            unit: sanitizeText(i.unit || ''),
                        })),
                    });
                }
            }

            if (Array.isArray(steps)) {
                await tx.step.deleteMany({ where: { recipeId: params.id } });
                if (steps.length > 0) {
                    await tx.step.createMany({
                        data: (steps as Array<string | { description?: string }>).map((s, idx: number) => ({
                            recipeId: params.id,
                            description: sanitizeText(typeof s === 'string' ? s : s.description || ''),
                            order: idx + 1,
                        })),
                    });
                }
            }

            return tx.recipe.findUnique({
                where: { id: params.id },
                include: { ingredients: true, steps: { orderBy: { order: 'asc' } } },
            });
        });

        if (!recipe) {
            return NextResponse.json({ error: 'Recept niet gevonden' }, { status: 404 });
        }

        return NextResponse.json(recipe);
    } catch (e) {
        console.error('Update error:', e);
        return NextResponse.json({ error: 'Fout bij opslaan' }, { status: 500 });
    }
}

export async function PATCH(req: Request, props: { params: Promise<{ id: string }> }) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    try {
        const params = await props.params;
        const body = (await req.json()) as Record<string, unknown>;
        const data: Record<string, unknown> = {};

        if (typeof body.isFavorite === 'boolean') {
            data.isFavorite = body.isFavorite;
        }
        if (body.notes === null) {
            data.notes = null;
        } else if (typeof body.notes === 'string') {
            data.notes = sanitizeText(body.notes).slice(0, 5000);
        }
        if (body.lastCookedAt === null) {
            data.lastCookedAt = null;
        } else if (typeof body.lastCookedAt === 'string') {
            const dt = new Date(body.lastCookedAt);
            if (!Number.isNaN(dt.getTime())) data.lastCookedAt = dt;
        }
        for (const field of ['prepTimeMinutes', 'cookTimeMinutes'] as const) {
            if (body[field] === null || body[field] === '') {
                data[field] = null;
            } else if (typeof body[field] === 'number' || typeof body[field] === 'string') {
                const n = parseInt(String(body[field]), 10);
                if (Number.isFinite(n) && n >= 0) data[field] = Math.min(1440, n);
            }
        }

        if (Object.keys(data).length === 0) {
            return NextResponse.json({ error: 'Geen geldige velden om bij te werken' }, { status: 400 });
        }

        const updated = await prisma.recipe.update({
            where: { id: params.id },
            data,
            include: { ingredients: true, steps: { orderBy: { order: 'asc' } } },
        });

        return NextResponse.json(updated);
    } catch (e) {
        console.error('Patch recipe error:', e);
        return NextResponse.json({ error: 'Fout bij bijwerken' }, { status: 500 });
    }
}

export async function DELETE(req: Request, props: { params: Promise<{ id: string }> }) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    try {
        const params = await props.params;
        const recipe = await prisma.recipe.findUnique({ where: { id: params.id } });
        if (!recipe) return NextResponse.json({ error: 'Recept niet gevonden' }, { status: 404 });

        const deleteLocalFile = async (filePath: string | null | undefined, baseDir: 'videos' | 'thumbnails') => {
            if (!filePath) return;
            if (filePath.startsWith('http://') || filePath.startsWith('https://') || filePath.startsWith('data:')) return;

            const stem = path.basename(filePath.split('?')[0].split('#')[0]);
            if (!stem || stem === '.' || stem === '..') return;

            const fullDir = path.resolve(process.cwd(), 'public', baseDir);
            const diskNames =
                baseDir === 'videos' && !path.extname(stem)
                    ? [stem, `${stem}.mp4`, `${stem}.mov`, `${stem}.webm`]
                    : [stem];

            const tried = new Set<string>();
            for (const name of diskNames) {
                const bn = path.basename(name);
                if (tried.has(bn)) continue;
                tried.add(bn);
                const fileFullPath = path.resolve(fullDir, bn);
                const rel = path.relative(fullDir, fileFullPath);
                if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
                await fs.unlink(fileFullPath).catch(() => {
                    console.log(`Bestand kon niet gevonden of verwijderd worden: ${fileFullPath}`);
                });
            }
        };

        if (recipe.videoPath) {
            await deleteLocalFile(recipe.videoPath, 'videos');
        }

        await deleteLocalFile(recipe.thumbnailPath, 'thumbnails');
        await deleteLocalFile(recipe.originalThumbnail, 'thumbnails');

        if (recipe.suggestedThumbnails) {
            const suggested = recipe.suggestedThumbnails.split(',');
            for (const imgPath of suggested) {
                await deleteLocalFile(imgPath.trim(), 'thumbnails');
            }
        }

        if (recipe.media) {
            const mediaItems = recipe.media.split(',');
            for (const imgPath of mediaItems) {
                const dir =
                    imgPath.includes('/api/v/') || imgPath.match(/\.(mp4|mov|webm)$/i) ? 'videos' : 'thumbnails';
                await deleteLocalFile(imgPath.trim(), dir);
            }
        }

        await prisma.recipe.delete({ where: { id: params.id } });
        return NextResponse.json({ success: true });
    } catch (e) {
        console.error('Delete error:', e);
        return NextResponse.json({ error: 'Fout bij verwijderen van recept' }, { status: 500 });
    }
}
