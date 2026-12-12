import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { prisma } from '@/lib/prisma';
import { isTrustedAdminRequest } from '@/lib/request-trust';
import { isAiProcessingEnabled } from '@/lib/process-method';
import {
    createSmartCoverFromImage,
    cropImageToCover,
    extractFrames,
} from '@/lib/ffmpeg';
import {
    rankThumbnailCandidatesAI,
    type ThumbnailAiCandidate,
} from '@/lib/thumbnail-ai';

function resolveLocalVideoPath(url: string | null | undefined): string | null {
    if (!url) return null;
    const base = path.basename(url.trim().split('?')[0].split('#')[0]);
    if (!base || base === '.' || base === '..') return null;
    const videosDir = path.join(/*turbopackIgnore: true*/ process.cwd(), 'public', 'videos');
    const candidates = path.extname(base) ? [base] : [`${base}.mp4`, `${base}.mov`, `${base}.webm`, base];
    for (const c of candidates) {
        const full = path.join(videosDir, c);
        if (fs.existsSync(full)) return full;
    }
    return null;
}

function resolveLocalThumbPath(url: string | null | undefined): string | null {
    if (!url) return null;
    const trimmed = url.trim();
    if (!trimmed || trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('data:')) {
        return null;
    }
    const base = path.basename(trimmed.split('?')[0].split('#')[0]);
    if (!base || base === '.' || base === '..') return null;
    const full = path.join(/*turbopackIgnore: true*/ process.cwd(), 'public', 'thumbnails', base);
    return fs.existsSync(full) ? full : null;
}

export async function POST(
    req: Request,
    context: { params: Promise<{ id: string }> }
) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    if (!isAiProcessingEnabled() || !process.env.GEMINI_API_KEY) {
        return NextResponse.json(
            { error: 'AI-functies zijn niet actief (PROCESS_METHOD=ai en GEMINI_API_KEY vereist).' },
            { status: 400 }
        );
    }

    try {
        const { id } = await context.params;
        const recipe = await prisma.recipe.findUnique({
            where: { id },
            select: {
                id: true,
                title: true,
                description: true,
                videoPath: true,
                originalThumbnail: true,
                thumbnailPath: true,
                media: true,
            },
        });

        if (!recipe) {
            return NextResponse.json({ error: 'Recept niet gevonden' }, { status: 404 });
        }

        const thumbsDir = path.join(/*turbopackIgnore: true*/ process.cwd(), 'public', 'thumbnails');
        fs.mkdirSync(thumbsDir, { recursive: true });

        const stamp = Date.now();
        const orderedCandidates: ThumbnailAiCandidate[] = [];

        const videoFile = resolveLocalVideoPath(recipe.videoPath);
        if (videoFile) {
            const frames = await extractFrames(videoFile, 'public/thumbnails', `auto-frame-${id}-${stamp}`, {
                timestamps: ['4%', '15%', '40%', '65%', '78%', '86%', '92%', '96%'],
            });
            for (const f of frames) {
                if (fs.existsSync(f.filePath)) {
                    orderedCandidates.push({ index: orderedCandidates.length, filePath: f.filePath });
                }
            }
        }

        const origThumbFile = resolveLocalThumbPath(recipe.originalThumbnail);
        if (origThumbFile) {
            orderedCandidates.push({ index: orderedCandidates.length, filePath: origThumbFile });
        }

        if (orderedCandidates.length === 0) {
            return NextResponse.json(
                { error: 'Geen lokale video of originele foto gevonden om nieuwe omslagfoto uit te kiezen.' },
                { status: 400 }
            );
        }

        const ranked = await rankThumbnailCandidatesAI({
            recipeTitle: recipe.title,
            recipeDescription: recipe.description,
            candidates: orderedCandidates,
        });

        let nextThumbnail: string | null = null;
        const suggested: string[] = [];

        if (ranked.length > 0) {
            for (let rank = 0; rank < Math.min(3, ranked.length); rank++) {
                const item = ranked[rank];
                const src = orderedCandidates.find((c) => c.index === item.index);
                if (!src) continue;
                const outName = `cover-v2-auto-${id}-${stamp}-${rank}.jpg`;
                const outPath = path.join(thumbsDir, outName);
                await cropImageToCover(src.filePath, outPath, item.crop);
                const outUrl = `/api/thumbnail/${outName}`;
                if (rank === 0) {
                    nextThumbnail = outUrl;
                } else {
                    suggested.push(outUrl);
                }
            }
        } else {
            const fallback = orderedCandidates[Math.floor(orderedCandidates.length * 0.7)] || orderedCandidates[0];
            const outName = `cover-v2-auto-${id}-${stamp}-0.jpg`;
            const outPath = path.join(thumbsDir, outName);
            await createSmartCoverFromImage(fallback.filePath, outPath);
            nextThumbnail = `/api/thumbnail/${outName}`;
        }

        if (!nextThumbnail) {
            return NextResponse.json({ error: 'Kon geen omslagfoto genereren.' }, { status: 500 });
        }

        const nextSuggestedStr = suggested.length > 0 ? suggested.join(',') : null;
        await prisma.recipe.update({
            where: { id },
            data: {
                thumbnailPath: nextThumbnail,
                suggestedThumbnails: nextSuggestedStr,
            },
        });

        return NextResponse.json({
            success: true,
            thumbnailPath: nextThumbnail,
            suggestedThumbnails: suggested,
        });
    } catch (e) {
        console.error('[thumbnail/auto] failed:', e);
        return NextResponse.json(
            { error: e instanceof Error ? e.message : 'AI-omslagfoto kiezen mislukt' },
            { status: 500 }
        );
    }
}
