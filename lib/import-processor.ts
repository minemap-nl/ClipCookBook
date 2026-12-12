import { runYtdlpWithCookieFallback } from '@/lib/ytdlp-exec';
import path from 'path';
import fs from 'fs';
import { JSDOM } from 'jsdom';
import { prisma } from '@/lib/prisma';
import {
    extractRecipeData,
    extractRecipeDataAI,
    extractRecipeDataFromVideo,
    isTransientGeminiError,
    type ExtractedData,
} from '@/lib/extractor';
import { isAiProcessingEnabled } from '@/lib/process-method';
import { canonicalSourceUrl, normalizeSourceUrl } from '@/lib/normalize-source-url';
import { getSafeFetchUrl, safeFetch } from '@/lib/safe-url';
import { findExistingRecipeBySourceUrl } from '@/lib/find-recipe-by-source-url';
import {
    createSmartCoverFromImage,
    cropImageToCover,
    extractFrames,
    type ThumbnailCandidate,
} from '@/lib/ffmpeg';
import {
    fetchInstagramPublicMeta,
    isInstagramShareUrl,
    isInstagramUrl,
    resolveSocialShortUrl,
    shortcodeFromYtdlpError,
} from '@/lib/instagram-public-meta';
import {
    formatYtdlpError,
    getYtdlpCookiesPath,
    isYtdlpAuthError,
    isYtdlpNoVideoError,
    isYtdlpTransientError,
} from '@/lib/ytdlp-options';
import { noteYtdlpAuthOutcome } from '@/lib/ytdlp-cookies-alert';
import { rankThumbnailCandidatesAI } from '@/lib/thumbnail-ai';
import { sanitizeText } from '@/lib/sanitize';

export type ImportErrorCode = 'TRANSIENT_AI' | 'TRANSIENT_NETWORK' | 'AUTH_REQUIRED' | 'PERMANENT';

// Backoff delays for automatic transient retries (spans ~24h over 8 attempts)
const RETRY_BACKOFF_MS = [
    2 * 60_000, // 2m
    5 * 60_000, // 5m
    15 * 60_000, // 15m
    30 * 60_000, // 30m
    60 * 60_000, // 1h
    3 * 60 * 60_000, // 3h
    6 * 60 * 60_000, // 6h
    12 * 60 * 60_000, // 12h
];

// Periodic re-check interval for cookie-blocked jobs (also retried immediately upon cookie upload)
const AUTH_RETRY_INTERVAL_MS = 6 * 60 * 60_000; // 6h

const STUCK_PROCESSING_MS = 10 * 60_000; // 10 minutes
const MAX_CONCURRENT_JOBS = 2;

const runningJobIds = new Set<string>();
let queueTickInFlight = false;

export function getRetryDelayMs(errorCode: ImportErrorCode, retryCount: number): number {
    if (errorCode === 'AUTH_REQUIRED') return AUTH_RETRY_INTERVAL_MS;
    const idx = Math.max(0, Math.min(RETRY_BACKOFF_MS.length - 1, retryCount - 1));
    return RETRY_BACKOFF_MS[idx];
}

export function classifyImportError(
    error: unknown,
    url?: string
): { code: ImportErrorCode; retryable: boolean; formattedError: string } {
    const raw = error instanceof Error ? error.message : String(error);
    const formattedError = formatYtdlpError(error);

    // Permanent user/content errors — never waste retries
    if (
        /gefilterd|geen recept|no recipe|could not recognize a recipe|not a recipe|ongeldige.*url|404|not found|video unavailable|private video|removed|deleted|missing gemini_api_key|geen gemini api/i.test(
            raw
        )
    ) {
        return { code: 'PERMANENT', retryable: false, formattedError };
    }

    // Transient Gemini errors (503 high demand, 429 quota/rate spikes, 5xx)
    if (isTransientGeminiError(error)) {
        return { code: 'TRANSIENT_AI', retryable: true, formattedError };
    }

    // Instagram / TikTok auth / cookie blocks (retried automatically when cookies are refreshed!)
    if (isYtdlpAuthError(error) || (url && isInstagramShareUrl(url) && /instagram/i.test(raw))) {
        return { code: 'AUTH_REQUIRED', retryable: true, formattedError };
    }

    // Transient network / download hiccups
    if (isYtdlpTransientError(error) || /website kon niet worden opgehaald/i.test(raw)) {
        return { code: 'TRANSIENT_NETWORK', retryable: true, formattedError };
    }

    return { code: 'PERMANENT', retryable: false, formattedError };
}

async function downloadThumbnail(url: string, destPath: string): Promise<boolean> {
    try {
        const res = await safeFetch(url, { signal: AbortSignal.timeout(15_000) });
        if (!res || !res.ok) return false;
        const buffer = Buffer.from(await res.arrayBuffer());
        if (buffer.length === 0) return false;
        fs.writeFileSync(destPath, buffer);
        return true;
    } catch {
        return false;
    }
}

export async function processImportJob(jobId: string): Promise<void> {
    if (runningJobIds.has(jobId)) return;
    runningJobIds.add(jobId);

    try {
        const job = await prisma.importJob.findUnique({ where: { id: jobId } });
        if (!job) return;
        if (job.status === 'COMPLETED') return;

        // Ignore non-URL photo jobs in URL processor
        if (!/^https?:\/\//i.test(job.url)) return;

        const now = new Date();
        await prisma.importJob.update({
            where: { id: jobId },
            data: {
                status: 'PROCESSING',
                error: null,
                errorCode: null,
                lastAttemptAt: now,
                nextRetryAt: null,
                message: job.retryCount > 0 ? `Automatische poging ${job.retryCount + 1}...` : 'URL controleren...',
            },
        });

        // Resolve social short/share links (e.g. instagram.com/share/BAnKaY2ZUU -> /reel/<shortcode>/)
        let workingUrl = normalizeSourceUrl(job.url);
        const resolved = await resolveSocialShortUrl(workingUrl);
        if (resolved && resolved !== workingUrl && getSafeFetchUrl(resolved)) {
            workingUrl = normalizeSourceUrl(resolved);
            await prisma.importJob.update({
                where: { id: jobId },
                data: { url: workingUrl },
            });
        }

        if (!getSafeFetchUrl(workingUrl)) {
            throw new Error('Ongeldige of niet-toegestane URL');
        }

        // Check if recipe was already imported under the canonical/resolved URL
        const existingRecipe = await findExistingRecipeBySourceUrl(workingUrl);
        if (existingRecipe) {
            await prisma.importJob.update({
                where: { id: jobId },
                data: {
                    status: 'COMPLETED',
                    recipeId: existingRecipe.id,
                    error: null,
                    errorCode: null,
                    nextRetryAt: null,
                    message: 'Recept was al eerder geïmporteerd.',
                },
            });
            return;
        }

        const deepSearch = job.deepSearch;
        const id = crypto.randomUUID();
        const videoName = `${id}.mp4`;
        const thumbName = `${id}.jpg`;
        const videosDir = path.join(process.cwd(), 'public', 'videos');
        const thumbsDir = path.join(process.cwd(), 'public', 'thumbnails');
        const outputPath = path.join(videosDir, videoName);
        const thumbPath = path.join(thumbsDir, thumbName);

        if (!fs.existsSync(thumbsDir)) fs.mkdirSync(thumbsDir, { recursive: true });
        if (!fs.existsSync(videosDir)) fs.mkdirSync(videosDir, { recursive: true });

        const isVideoPlatform =
            workingUrl.includes('instagram.com') ||
            workingUrl.includes('youtube.com') ||
            workingUrl.includes('youtu.be') ||
            workingUrl.includes('tiktok.com');

        let extracted: ExtractedData | null = null;
        let finalTitle = 'Nieuw Recept';
        let finalDescription: string | null = null;
        let finalTags: string[] = [];
        let finalThumbnail: string | null = null;
        let finalVideoPath: string | null = null;
        let originalImportedThumbnail: string | null = null;
        let aiThumbCandidates: ThumbnailCandidate[] = [];
        let aiFallbackSuggestedThumbUrls: string[] = [];
        let aiSuggestedThumbUrls: string[] | null = null;

        let info: { title?: string; description?: string; thumbnail?: string; portions?: number } | null = null;
        if (!isVideoPlatform) {
            await prisma.importJob.update({ where: { id: jobId }, data: { message: 'Website analyseren...' } });

            const res = await safeFetch(workingUrl, {
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
                signal: AbortSignal.timeout(20_000),
            });
            if (!res || !res.ok) throw new Error('Website kon niet worden opgehaald');
            const htmlText = await res.text();
            const window = new JSDOM(htmlText).window;
            const document = window.document;

            document.querySelectorAll('script, style, noscript, nav, footer, header').forEach((el) => el.remove());
            const cleanText = document.body.textContent?.replace(/\s+/g, ' ').trim() || '';

            await prisma.importJob.update({
                where: { id: jobId },
                data: {
                    message: isAiProcessingEnabled() ? 'Recept via AI genereren...' : 'Recept uit tekst halen...',
                },
            });
            if (isAiProcessingEnabled()) {
                extracted = await extractRecipeDataAI(cleanText);
            } else {
                extracted = extractRecipeData(cleanText);
            }

            const ogImage = document.querySelector('meta[property="og:image"]')?.getAttribute('content');
            if (ogImage && getSafeFetchUrl(ogImage)) {
                const ok = await downloadThumbnail(ogImage, thumbPath);
                if (ok) {
                    originalImportedThumbnail = `/api/thumbnail/${thumbName}`;
                    const smartCoverName = `cover-v2-${id}-0.jpg`;
                    const smartCoverPath = path.join(thumbsDir, smartCoverName);
                    await createSmartCoverFromImage(thumbPath, smartCoverPath).catch(() => {});
                    finalThumbnail = fs.existsSync(smartCoverPath)
                        ? `/api/thumbnail/${smartCoverName}`
                        : originalImportedThumbnail;
                }
            }

            finalTitle = extracted?.title || document.title || 'Recept van Website';
            finalDescription = extracted?.description || null;
            finalTags = extracted?.tags || [];
        } else {
            await prisma.importJob.update({ where: { id: jobId }, data: { message: 'Video-informatie ophalen...' } });

            let cleanDesc = '';
            let usedTextOnlyFallback = false;
            let preferNoCookiesForVideo = false;

            try {
                const { result: rawInfoResult, usedCookies, cookieFailedError } =
                    await runYtdlpWithCookieFallback(workingUrl, {
                        dumpSingleJson: true,
                        noWarnings: true,
                        noPlaylist: true,
                    });
                const rawInfo = rawInfoResult as {
                    title?: string;
                    description?: string;
                    thumbnail?: string;
                    portions?: number;
                };
                info = rawInfo;
                cleanDesc = sanitizeText(info.description || info.title || '');
                if (cookieFailedError) {
                    preferNoCookiesForVideo = true;
                } else if (usedCookies) {
                    await noteYtdlpAuthOutcome(true);
                }
            } catch (ytErr) {
                const ytErrMsg = ytErr instanceof Error ? ytErr.message : String(ytErr);
                const isNoVideoPost = isYtdlpNoVideoError(ytErr);
                const isAuthBlock = isYtdlpAuthError(ytErr);

                if (isInstagramUrl(workingUrl) && (isAuthBlock || isNoVideoPost)) {
                    if (isAuthBlock) {
                        await noteYtdlpAuthOutcome(false, ytErrMsg);
                    }
                    console.warn(
                        isNoVideoPost
                            ? '[extract] Instagram photo/carousel post detected (no video); fetching public caption & cover'
                            : '[extract] yt-dlp blocked for Instagram; trying public meta fallback'
                    );
                    await prisma.importJob.update({
                        where: { id: jobId },
                        data: {
                            message: isNoVideoPost
                                ? 'Instagram-fotopost herkend; beschrijving en foto ophalen...'
                                : 'Instagram blokkeert video; beschrijving ophalen...',
                        },
                    });
                    const errCode = shortcodeFromYtdlpError(ytErrMsg);
                    const metaLookupUrl = errCode
                        ? `https://www.instagram.com/p/${errCode}/`
                        : workingUrl;
                    const meta = await fetchInstagramPublicMeta(metaLookupUrl);
                    cleanDesc = sanitizeText([meta.title, meta.description].filter(Boolean).join('\n\n'));
                    if (meta.thumbnailUrl) {
                        const ok = await downloadThumbnail(meta.thumbnailUrl, thumbPath);
                        if (ok) {
                            originalImportedThumbnail = `/api/thumbnail/${thumbName}`;
                            const smartCoverName = `cover-v2-${id}-0.jpg`;
                            const smartCoverPath = path.join(thumbsDir, smartCoverName);
                            await createSmartCoverFromImage(thumbPath, smartCoverPath).catch(() => {});
                            finalThumbnail = fs.existsSync(smartCoverPath)
                                ? `/api/thumbnail/${smartCoverName}`
                                : originalImportedThumbnail;
                        }
                    }
                    info = { title: meta.title || undefined, portions: 4 };
                    usedTextOnlyFallback = true;
                    if (
                        cleanDesc
                            .replace(/#\w+/gi, '')
                            .replace(/https?:\/\/[^\s]+/gi, '')
                            .trim().length < 40
                    ) {
                        throw new Error(
                            'Instagram geeft geen video én geen bruikbare beschrijving zonder login. ' +
                                'Vernieuw cookies via /cookies (deze import wordt daarna automatisch hervat) of gebruik de foto-tab.'
                        );
                    }
                } else {
                    if (isAuthBlock) {
                        await noteYtdlpAuthOutcome(false, ytErrMsg);
                    }
                    throw ytErr;
                }
            }

            if (usedTextOnlyFallback) {
                await prisma.importJob.update({
                    where: { id: jobId },
                    data: { message: 'Recept uit Instagram-beschrijving genereren (zonder video)...' },
                });
                if (isAiProcessingEnabled()) {
                    extracted = await extractRecipeDataAI(cleanDesc);
                } else {
                    extracted = extractRecipeData(cleanDesc);
                }
                finalTitle = extracted?.title || info?.title || 'Nieuw Recept';
                finalDescription = extracted?.description || null;
                finalTags.push(...(extracted?.tags || []).filter((t: string) => !t.startsWith('_thumb')));
            } else {
                await prisma.importJob.update({
                    where: { id: jobId },
                    data: { message: 'Video downloaden en recept schrijven...' },
                });

                const videoPromise = runYtdlpWithCookieFallback(
                    workingUrl,
                    {
                        output: outputPath,
                        format: 'bestvideo[vcodec^=avc1][ext=mp4]+bestaudio[ext=m4a]/bestvideo[vcodec^=avc1]+bestaudio/best[ext=mp4]/best',
                        mergeOutputFormat: 'mp4',
                        noPlaylist: true,
                    },
                    { preferNoCookies: preferNoCookiesForVideo }
                )
                    .then(async ({ usedCookies }) => {
                        finalVideoPath = `/api/v/${path.parse(videoName).name}`;
                        if (usedCookies) {
                            await noteYtdlpAuthOutcome(true);
                        }
                        try {
                            const isAi = isAiProcessingEnabled();
                            const timestamps = isAi
                                ? ['4%', '15%', '40%', '65%', '78%', '86%', '92%', '96%']
                                : ['10%', '60%', '92%'];

                            const extractedCandidates = await extractFrames(
                                outputPath,
                                'public/thumbnails',
                                `suggest-${id}`,
                                { timestamps }
                            );
                            if (extractedCandidates.length > 0) {
                                if (isAi) {
                                    aiThumbCandidates = extractedCandidates;
                                    aiFallbackSuggestedThumbUrls = extractedCandidates.slice(0, 3).map((c) => c.url);
                                } else {
                                    finalTags.push(`_thumb1:${extractedCandidates[0].url}`);
                                    if (extractedCandidates.length > 1) finalTags.push(`_thumb2:${extractedCandidates[1].url}`);
                                    if (extractedCandidates.length > 2) finalTags.push(`_thumb3:${extractedCandidates[2].url}`);
                                }
                            }
                        } catch (e) {
                            console.error('Frame extraction error', e);
                        }
                    })
                    .catch(async (videoErr) => {
                        if (isYtdlpAuthError(videoErr)) {
                            await noteYtdlpAuthOutcome(
                                false,
                                videoErr instanceof Error ? videoErr.message : String(videoErr)
                            );
                        }
                        throw videoErr;
                    });

                const thumbPromise = (async () => {
                    if (info?.thumbnail && getSafeFetchUrl(info.thumbnail)) {
                        const ok = await downloadThumbnail(info.thumbnail, thumbPath);
                        if (ok) {
                            finalThumbnail = `/api/thumbnail/${thumbName}`;
                            originalImportedThumbnail = finalThumbnail;
                        }
                    }
                })();

                const aiPromise = (async () => {
                    if (isAiProcessingEnabled()) {
                        let contentToProcess = cleanDesc;
                        const urlMatch = cleanDesc.match(/(https?:\/\/[^\s]+)/g);
                        if (urlMatch && urlMatch.length > 0) {
                            for (const foundUrl of urlMatch) {
                                const lowerUrl = foundUrl.toLowerCase();
                                if (
                                    !lowerUrl.includes('instagram.com') &&
                                    !lowerUrl.includes('tiktok.com') &&
                                    !lowerUrl.includes('youtu')
                                ) {
                                    try {
                                        const fetchRes = await safeFetch(foundUrl, {
                                            headers: { 'User-Agent': 'Mozilla/5.0' },
                                            signal: AbortSignal.timeout(4000),
                                        });
                                        if (fetchRes?.ok) {
                                            const html = await fetchRes.text();
                                            const win = new JSDOM(html).window;
                                            win.document
                                                .querySelectorAll('script, style, noscript, nav, footer, header')
                                                .forEach((el) => el.remove());
                                            const extra = win.document.body.textContent?.replace(/\s+/g, ' ').trim() || '';
                                            contentToProcess += '\n\n--- EXTRA ---\n' + extra.substring(0, 4000);
                                            break;
                                        }
                                    } catch {
                                        // ignore optional external link errors
                                    }
                                }
                            }
                        }

                        const usableTextLength = contentToProcess
                            .replace(/#\w+/gi, '')
                            .replace(/https?:\/\/[^\s]+/gi, '')
                            .trim().length;

                        if (deepSearch) {
                            console.log('[extract] Deep Search on — skipping text AI, using video AI.');
                            extracted = null;
                        } else if (usableTextLength < 40) {
                            console.log('[extract] Caption too short for text AI — using video AI.');
                            extracted = null;
                        } else {
                            try {
                                extracted = await extractRecipeDataAI(contentToProcess);
                            } catch (e) {
                                const msg = e instanceof Error ? e.message : String(e);
                                console.error('[extract] Text AI failed (will try video AI):', msg);
                                extracted = null;
                            }
                        }

                        const isTextTooShort = usableTextLength < 100;
                        let hasNoUsefulData = false;

                        if (extracted) {
                            const hasNoIngredients = !extracted.ingredients || extracted.ingredients.length === 0;
                            const hasNoUsefulSteps = !extracted.steps || extracted.steps.length === 0;
                            hasNoUsefulData =
                                hasNoIngredients ||
                                hasNoUsefulSteps ||
                                (extracted.steps.length === 1 && extracted.steps[0].length < 50);
                        }

                        if (deepSearch || hasNoUsefulData || isTextTooShort || !extracted) {
                            if (deepSearch) {
                                await prisma.importJob.update({
                                    where: { id: jobId },
                                    data: { message: 'Deep Search: audio & video analyseren (AI)... dit kan even duren.' },
                                });
                            } else {
                                await prisma.importJob.update({
                                    where: { id: jobId },
                                    data: { message: 'Video bekijken (AI)... dit kan even duren.' },
                                });
                            }

                            await videoPromise;
                            extracted = await extractRecipeDataFromVideo(outputPath, contentToProcess);
                        }

                        if (!extracted) {
                            throw new Error(
                                'AI-extractie mislukt (tekst én video). Controleer GEMINI_API_KEY, quota en GEMINI_MODEL.'
                            );
                        }
                    } else {
                        extracted = extractRecipeData(cleanDesc);
                    }
                })();

                await Promise.all([videoPromise, thumbPromise, aiPromise]);

                const resolvedExtracted = extracted as ExtractedData | null;
                finalTitle = resolvedExtracted?.title || info?.title || 'Nieuw Recept';
                finalDescription = resolvedExtracted?.description || null;

                // --- AI thumbnail picking (true pixel 4:3 crop, never squashed) ---
                const hasPlatformThumb = Boolean(finalThumbnail && fs.existsSync(thumbPath));
                if (isAiProcessingEnabled() && (aiThumbCandidates.length > 0 || hasPlatformThumb)) {
                    try {
                        const orderedAiCandidates: { index: number; filePath: string }[] = [];

                        if (finalThumbnail && fs.existsSync(thumbPath)) {
                            orderedAiCandidates.push({ index: 0, filePath: thumbPath });
                        }

                        for (const c of aiThumbCandidates) {
                            orderedAiCandidates.push({ index: orderedAiCandidates.length, filePath: c.filePath });
                        }

                        const top = await rankThumbnailCandidatesAI({
                            recipeTitle: finalTitle,
                            recipeDescription: finalDescription,
                            candidates: orderedAiCandidates,
                        });

                        if (top.length > 0) {
                            const toCrop = top.slice(0, 3);
                            const suggested: string[] = [];

                            for (let rank = 0; rank < toCrop.length; rank++) {
                                const item = toCrop[rank];
                                const inputCandidate = orderedAiCandidates.find((c) => c.index === item.index);
                                if (!inputCandidate) continue;

                                const outName = `cover-v2-${id}-${rank}.jpg`;
                                const outPath = path.join(thumbsDir, outName);
                                await cropImageToCover(inputCandidate.filePath, outPath, item.crop);
                                const outUrl = `/api/thumbnail/${outName}`;

                                if (rank === 0) {
                                    finalThumbnail = outUrl;
                                } else {
                                    suggested.push(outUrl);
                                }
                            }

                            const suggestionPool = [
                                ...suggested,
                                ...(originalImportedThumbnail ? [originalImportedThumbnail] : []),
                                ...aiFallbackSuggestedThumbUrls,
                            ];
                            aiSuggestedThumbUrls = Array.from(
                                new Set(suggestionPool.filter((u) => u && u !== finalThumbnail))
                            ).slice(0, 3);
                        } else {
                            // Smart saliency crop fallback
                            const fallbackSrc = hasPlatformThumb ? thumbPath : aiThumbCandidates[0]?.filePath;
                            if (fallbackSrc && fs.existsSync(fallbackSrc)) {
                                const outName = `cover-v2-${id}-0.jpg`;
                                const outPath = path.join(thumbsDir, outName);
                                await createSmartCoverFromImage(fallbackSrc, outPath);
                                finalThumbnail = `/api/thumbnail/${outName}`;
                            }
                            aiSuggestedThumbUrls = aiFallbackSuggestedThumbUrls;
                        }
                    } catch (e) {
                        console.error('[extract] AI thumbnail picking failed, falling back to smart cover:', e);
                        const fallbackSrc = hasPlatformThumb ? thumbPath : aiThumbCandidates[0]?.filePath;
                        if (fallbackSrc && fs.existsSync(fallbackSrc)) {
                            try {
                                const outName = `cover-v2-${id}-0.jpg`;
                                const outPath = path.join(thumbsDir, outName);
                                await createSmartCoverFromImage(fallbackSrc, outPath);
                                finalThumbnail = `/api/thumbnail/${outName}`;
                            } catch {
                                // keep original
                            }
                        }
                        aiSuggestedThumbUrls = aiFallbackSuggestedThumbUrls;
                        if (!finalThumbnail && aiFallbackSuggestedThumbUrls.length > 0) {
                            finalThumbnail = aiFallbackSuggestedThumbUrls[0];
                        }
                    }
                } else if (hasPlatformThumb) {
                    // Manual mode: still produce a clean non-squashed 4:3 smart cover
                    try {
                        const outName = `cover-v2-${id}-0.jpg`;
                        const outPath = path.join(thumbsDir, outName);
                        await createSmartCoverFromImage(thumbPath, outPath);
                        finalThumbnail = `/api/thumbnail/${outName}`;
                    } catch {
                        // keep original
                    }
                }

                const userTags = (resolvedExtracted?.tags || []).filter((t: string) => !t.startsWith('_thumb'));
                finalTags.push(...userTags);
            }
        }

        const pureTags = finalTags.filter((t) => !t.startsWith('_thumb')).filter((t) => t.trim().length > 0);
        const suggestedThumbs = finalTags.filter((t) => t.startsWith('_thumb')).map((t) => t.split(':')[1]);

        await prisma.importJob.update({ where: { id: jobId }, data: { message: 'Recept opslaan...' } });

        const recipe = await prisma.recipe.create({
            data: {
                title: sanitizeText(finalTitle),
                description: finalDescription ? sanitizeText(finalDescription) : null,
                tags: pureTags.length > 0 ? pureTags.join(',') : null,
                suggestedThumbnails:
                    aiSuggestedThumbUrls && aiSuggestedThumbUrls.length > 0
                        ? aiSuggestedThumbUrls.join(',')
                        : suggestedThumbs.length > 0
                          ? suggestedThumbs.join(',')
                          : null,
                originalUrl: canonicalSourceUrl(workingUrl) || sanitizeText(workingUrl),
                videoPath: finalVideoPath,
                media: !finalVideoPath ? (originalImportedThumbnail || finalThumbnail || null) : null,
                thumbnailPath: finalThumbnail,
                originalThumbnail: originalImportedThumbnail || finalThumbnail,
                portions: extracted?.portions || info?.portions || 4,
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
            where: { id: jobId },
            data: {
                status: 'COMPLETED',
                recipeId: recipe.id,
                error: null,
                errorCode: null,
                nextRetryAt: null,
                message: 'Klaar!',
            },
        });
    } catch (error) {
        console.error(`[ImportJob ${jobId}] Failed:`, error);
        try {
            const current = await prisma.importJob.findUnique({ where: { id: jobId } });
            if (!current) return;

            const { code, retryable, formattedError } = classifyImportError(error, current.url);
            const nextRetryCount = current.retryCount + 1;

            if (retryable && nextRetryCount <= current.maxRetries) {
                const delayMs = getRetryDelayMs(code, nextRetryCount);
                const nextRetryAt = new Date(Date.now() + delayMs);
                const message =
                    code === 'AUTH_REQUIRED'
                        ? 'Wacht op nieuwe cookies (/cookies) — wordt daarna automatisch hervat'
                        : `Tijdelijke fout — automatische poging ${nextRetryCount}/${current.maxRetries} gepland`;

                await prisma.importJob.update({
                    where: { id: jobId },
                    data: {
                        status: 'RETRY_SCHEDULED',
                        error: formattedError,
                        errorCode: code,
                        retryCount: nextRetryCount,
                        nextRetryAt,
                        lastAttemptAt: new Date(),
                        message,
                    },
                });
            } else {
                await prisma.importJob.update({
                    where: { id: jobId },
                    data: {
                        status: 'ERROR',
                        error: formattedError,
                        errorCode: code,
                        retryCount: nextRetryCount,
                        nextRetryAt: null,
                        lastAttemptAt: new Date(),
                        message: 'Fout bij importeren',
                    },
                });
            }
        } catch (dbErr) {
            console.error(`[ImportJob ${jobId}] Failed to record error state:`, dbErr);
        }
    } finally {
        runningJobIds.delete(jobId);
    }
}

/**
 * Promotes legacy ERROR jobs created before auto-retry existed (e.g. Gemini 503 spikes,
 * Instagram /share/ links, or Instagram cookie blocks) so existing failed imports are rescued automatically.
 */
export async function promoteLegacyFailedImportsOnStartup(): Promise<number> {
    // 1. Immediately rescue any PROCESSING jobs interrupted by a container restart (nothing is in-flight yet)
    const orphaned = await prisma.importJob.updateMany({
        where: {
            status: 'PROCESSING',
            url: { startsWith: 'http' },
        },
        data: {
            status: 'PENDING',
            error: null,
            errorCode: null,
            nextRetryAt: null,
            message: 'Hervatten na herstart...',
        },
    });
    if (orphaned.count > 0) {
        console.log(`[ImportQueue] Resumed ${orphaned.count} interrupted PROCESSING job(s) on startup.`);
    }

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const legacyErrors = await prisma.importJob.findMany({
        where: {
            status: 'ERROR',
            OR: [
                { errorCode: null },
                { error: { contains: 'crossSpawn._parse' } },
                { error: { contains: 'Received type number' } },
                { error: { contains: '<!DOCTYPE' } },
                { error: { contains: 'There is no video in this post' } },
                { error: { contains: '[instagram:user] consent' } },
            ],
            createdAt: { gte: thirtyDaysAgo },
            url: { startsWith: 'http' },
        },
        orderBy: { createdAt: 'asc' },
        take: 30,
    });

    let promoted = 0;
    let cookiesMtimeMs = 0;
    try {
        const st = fs.statSync(getYtdlpCookiesPath());
        cookiesMtimeMs = st.mtimeMs;
    } catch {
        // no cookies file
    }

    for (const job of legacyErrors) {
        const errText = job.error || '';
        const wasRunnerBug =
            errText.includes('crossSpawn._parse') ||
            errText.includes('Received type number') ||
            errText.includes('<!DOCTYPE') ||
            errText.includes('There is no video in this post') ||
            errText.includes('[instagram:user] consent');
        const { code, retryable } = classifyImportError(new Error(errText), job.url);
        const isShareLink = isInstagramShareUrl(job.url);

        if (!retryable && !isShareLink && !wasRunnerBug) {
            await prisma.importJob.update({
                where: { id: job.id },
                data: { errorCode: code },
            });
            continue;
        }

        // Retry immediately (staggered) for transient errors, /share/ links, runner regressions, or fresh cookies
        const shouldRunSoon =
            wasRunnerBug ||
            code === 'TRANSIENT_AI' ||
            code === 'TRANSIENT_NETWORK' ||
            isShareLink ||
            (code === 'AUTH_REQUIRED' && cookiesMtimeMs > job.updatedAt.getTime());

        const nextRetryAt = shouldRunSoon
            ? new Date(Date.now() + promoted * 10_000)
            : new Date(Date.now() + AUTH_RETRY_INTERVAL_MS);

        await prisma.importJob.update({
            where: { id: job.id },
            data: {
                status: 'RETRY_SCHEDULED',
                errorCode: code,
                retryCount: 0,
                nextRetryAt,
                message:
                    code === 'AUTH_REQUIRED' && !shouldRunSoon
                        ? 'Wacht op nieuwe cookies (/cookies) — wordt daarna automatisch hervat'
                        : 'Automatisch opnieuw ingepland na update...',
            },
        });
        promoted++;
    }

    if (promoted > 0) {
        console.log(`[ImportQueue] Promoted ${promoted} legacy failed import(s) into auto-retry queue.`);
    }
    return promoted;
}

/**
 * Requeues auth/cookie-blocked jobs immediately (called after uploading fresh cookies on /cookies
 * or after a yt-dlp binary upgrade).
 */
export async function requeueAuthBlockedJobs(reason = 'cookies-updated'): Promise<number> {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const candidates = await prisma.importJob.findMany({
        where: {
            createdAt: { gte: thirtyDaysAgo },
            url: { startsWith: 'http' },
            OR: [
                { status: 'RETRY_SCHEDULED', errorCode: 'AUTH_REQUIRED' },
                { status: 'ERROR', errorCode: 'AUTH_REQUIRED' },
                {
                    status: 'ERROR',
                    error: { contains: 'Instagram' },
                },
                {
                    status: 'ERROR',
                    error: { contains: 'cookies' },
                },
            ],
        },
        orderBy: { createdAt: 'asc' },
        take: 30,
    });

    let count = 0;
    for (const job of candidates) {
        await prisma.importJob.update({
            where: { id: job.id },
            data: {
                status: 'RETRY_SCHEDULED',
                retryCount: 0,
                nextRetryAt: new Date(Date.now() + count * 8_000),
                message:
                    reason === 'ytdlp-updated'
                        ? 'yt-dlp geüpdatet — automatisch opnieuw proberen...'
                        : 'Nieuwe cookies ontvangen — automatisch opnieuw proberen...',
            },
        });
        count++;
    }

    if (count > 0) {
        console.log(`[ImportQueue] Requeued ${count} auth-blocked job(s) (${reason}).`);
        // Trigger queue worker immediately in background
        void runImportQueueTick();
    }
    return count;
}

/**
 * Background queue tick (called every 60s from instrumentation.ts and on retry events).
 * - Recovers stuck PROCESSING jobs (e.g. after container restart)
 * - Detects on-disk cookies.txt updates and wakes AUTH_REQUIRED jobs
 * - Processes due PENDING / RETRY_SCHEDULED jobs sequentially up to MAX_CONCURRENT_JOBS
 */
export async function runImportQueueTick(): Promise<void> {
    if (queueTickInFlight) return;
    queueTickInFlight = true;

    try {
        const now = new Date();

        // 1. Recover stuck PROCESSING jobs left behind by crashes / restarts
        const stuckCutoff = new Date(now.getTime() - STUCK_PROCESSING_MS);
        const stuckJobs = await prisma.importJob.findMany({
            where: {
                status: 'PROCESSING',
                updatedAt: { lt: stuckCutoff },
                url: { startsWith: 'http' },
            },
            take: 10,
        });
        for (const job of stuckJobs) {
            if (runningJobIds.has(job.id)) continue;
            console.warn(`[ImportQueue] Recovering stuck job ${job.id} (${job.url})`);
            await prisma.importJob.update({
                where: { id: job.id },
                data: {
                    status: 'PENDING',
                    message: 'Herstart na onderbreking — staat klaar in wachtrij...',
                },
            });
        }

        // 2. If cookies.txt on disk was refreshed externally (e.g. volume mount), wake waiting AUTH_REQUIRED jobs
        try {
            const st = fs.statSync(getYtdlpCookiesPath());
            if (st.isFile() && st.size > 0) {
                const cookiesMtime = new Date(st.mtimeMs);
                const waitingAuth = await prisma.importJob.findMany({
                    where: {
                        status: 'RETRY_SCHEDULED',
                        errorCode: 'AUTH_REQUIRED',
                        lastAttemptAt: { lt: cookiesMtime },
                        nextRetryAt: { gt: now },
                    },
                    take: 10,
                });
                for (let i = 0; i < waitingAuth.length; i++) {
                    await prisma.importJob.update({
                        where: { id: waitingAuth[i].id },
                        data: {
                            nextRetryAt: new Date(now.getTime() + i * 8_000),
                            message: 'Nieuwe cookies gevonden — automatisch opnieuw proberen...',
                        },
                    });
                }
            }
        } catch {
            // cookies file not present
        }

        // 3. Pick up due jobs up to concurrency limit
        const slots = MAX_CONCURRENT_JOBS - runningJobIds.size;
        if (slots <= 0) return;

        const dueJobs = await prisma.importJob.findMany({
            where: {
                url: { startsWith: 'http' },
                OR: [
                    { status: 'PENDING' },
                    {
                        status: 'RETRY_SCHEDULED',
                        nextRetryAt: { lte: now },
                    },
                ],
            },
            orderBy: { createdAt: 'asc' },
            take: slots,
        });

        for (const job of dueJobs) {
            if (runningJobIds.has(job.id)) continue;
            // Run asynchronously so tick returns promptly while respecting MAX_CONCURRENT_JOBS
            void processImportJob(job.id).catch((err) => {
                console.error(`[ImportQueue] Unhandled error in job ${job.id}:`, err);
            });
        }
    } catch (err) {
        console.error('[ImportQueue] Queue tick failed:', err);
    } finally {
        queueTickInFlight = false;
    }
}
