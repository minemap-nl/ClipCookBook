import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { normalizeSourceUrl } from '@/lib/normalize-source-url';
import { getSafeFetchUrl } from '@/lib/safe-url';
import { findExistingRecipeBySourceUrl } from '@/lib/find-recipe-by-source-url';
import { isTrustedAdminRequest } from '@/lib/request-trust';
import { processImportJob } from '@/lib/import-processor';
import { resolveSocialShortUrl } from '@/lib/instagram-public-meta';

export const maxDuration = 300;

export async function POST(req: Request) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    try {
        const { url, deepSearch } = await req.json();
        if (!url || typeof url !== 'string') {
            return NextResponse.json({ error: 'Geen URL meegegeven' }, { status: 400 });
        }

        // Normalize tracking params and resolve short/share links (e.g. instagram.com/share/...)
        let cleanUrl = normalizeSourceUrl(url);
        if (!getSafeFetchUrl(cleanUrl)) {
            return NextResponse.json({ error: 'Ongeldige of niet-toegestane URL' }, { status: 400 });
        }

        const resolved = await resolveSocialShortUrl(cleanUrl);
        if (resolved && getSafeFetchUrl(resolved)) {
            cleanUrl = normalizeSourceUrl(resolved);
        }

        const existingRecipe =
            (await findExistingRecipeBySourceUrl(cleanUrl)) ||
            (cleanUrl !== normalizeSourceUrl(url) ? await findExistingRecipeBySourceUrl(url) : null);

        if (existingRecipe) {
            return NextResponse.json({
                success: true,
                jobId: null,
                recipeId: existingRecipe.id,
                message: 'Recept was al eerder geïmporteerd.',
            });
        }

        // Rate limit new manual submissions: max 10 per 15 minutes
        const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);
        const recentJobsCount = await prisma.importJob.count({
            where: {
                createdAt: { gte: fifteenMinutesAgo },
            },
        });

        if (recentJobsCount >= 10) {
            return NextResponse.json(
                {
                    error: 'Rate limit overschreden. Wacht alstublieft een kwartier voordat je meer recepten importeert om overbelasting te voorkomen.',
                },
                { status: 429 }
            );
        }

        // Prevent rapid duplicate submissions for the same URL
        const activeJob = await prisma.importJob.findFirst({
            where: {
                url: cleanUrl,
                status: { in: ['PENDING', 'PROCESSING', 'RETRY_SCHEDULED'] },
            },
        });

        if (activeJob) {
            if (activeJob.status === 'RETRY_SCHEDULED') {
                await prisma.importJob.update({
                    where: { id: activeJob.id },
                    data: {
                        status: 'PENDING',
                        deepSearch: Boolean(deepSearch) || activeJob.deepSearch,
                        nextRetryAt: null,
                        message: 'Opnieuw gestart in wachtrij...',
                    },
                });
                processImportJob(activeJob.id).catch(console.error);
            }
            return NextResponse.json({
                success: true,
                jobId: activeJob.id,
                message: 'Dit recept staat al in de wachtrij.',
            });
        }

        const job = await prisma.importJob.create({
            data: {
                url: cleanUrl,
                status: 'PENDING',
                message: 'Wachten in wachtrij...',
                deepSearch: Boolean(deepSearch),
            },
        });

        processImportJob(job.id).catch(console.error);

        return NextResponse.json({ success: true, jobId: job.id, message: 'Import gestart in wachtrij.' });
    } catch (error) {
        console.error('[extract] Failed to create import job:', error);
        return NextResponse.json({ error: 'Kan import-taak niet aanmaken' }, { status: 500 });
    }
}
