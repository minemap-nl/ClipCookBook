import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { isTrustedAdminRequest } from '@/lib/request-trust';
import { processImportJob, runImportQueueTick } from '@/lib/import-processor';

export async function POST(req: Request) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    try {
        const body = await req.json().catch(() => ({}));
        const jobId = typeof body?.jobId === 'string' ? body.jobId : null;
        const retryAll = body?.all === true;
        const deepSearch = typeof body?.deepSearch === 'boolean' ? body.deepSearch : undefined;

        if (jobId) {
            const job = await prisma.importJob.findUnique({ where: { id: jobId } });
            if (!job) {
                return NextResponse.json({ error: 'Import-taak niet gevonden' }, { status: 404 });
            }
            if (!/^https?:\/\//i.test(job.url)) {
                return NextResponse.json(
                    { error: 'Foto-uploads kunnen niet automatisch opnieuw worden verwerkt; upload de foto opnieuw.' },
                    { status: 400 }
                );
            }

            await prisma.importJob.update({
                where: { id: jobId },
                data: {
                    status: 'PENDING',
                    retryCount: 0,
                    error: null,
                    errorCode: null,
                    nextRetryAt: null,
                    deepSearch: deepSearch ?? job.deepSearch,
                    message: 'Opnieuw gestart in wachtrij...',
                },
            });

            processImportJob(jobId).catch(console.error);
            return NextResponse.json({ success: true, retried: 1 });
        }

        if (retryAll) {
            const failedJobs = await prisma.importJob.findMany({
                where: {
                    status: { in: ['ERROR', 'RETRY_SCHEDULED'] },
                    url: { startsWith: 'http' },
                },
                orderBy: { createdAt: 'asc' },
                take: 30,
            });

            for (let i = 0; i < failedJobs.length; i++) {
                await prisma.importJob.update({
                    where: { id: failedJobs[i].id },
                    data: {
                        status: 'RETRY_SCHEDULED',
                        retryCount: 0,
                        error: null,
                        nextRetryAt: new Date(Date.now() + i * 5_000),
                        message: 'Opnieuw ingepland in wachtrij...',
                    },
                });
            }

            if (failedJobs.length > 0) {
                void runImportQueueTick();
            }

            return NextResponse.json({ success: true, retried: failedJobs.length });
        }

        return NextResponse.json({ error: 'Geef jobId of all: true op' }, { status: 400 });
    } catch (error) {
        console.error('[extract/retry] Failed:', error);
        return NextResponse.json({ error: 'Opnieuw proberen mislukt' }, { status: 500 });
    }
}
