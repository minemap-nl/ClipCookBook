import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { isTrustedAdminRequest } from '@/lib/request-trust';

export async function GET(req: Request) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    try {
        const urlObj = new URL(req.url);
        const limitStr = urlObj.searchParams.get('limit');
        const limit = Math.min(100, Math.max(1, limitStr ? parseInt(limitStr, 10) || 50 : 50));

        // Always include all active & auto-retry-scheduled jobs so none are ever hidden
        const activeJobs = await prisma.importJob.findMany({
            where: {
                status: { in: ['PENDING', 'PROCESSING', 'RETRY_SCHEDULED'] },
            },
            orderBy: { createdAt: 'desc' },
        });

        const recentFinishedJobs = await prisma.importJob.findMany({
            where: {
                status: { in: ['COMPLETED', 'ERROR'] },
            },
            orderBy: { updatedAt: 'desc' },
            take: 15,
        });

        const allJobs = [...activeJobs, ...recentFinishedJobs].sort(
            (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()
        );

        return NextResponse.json({ success: true, jobs: allJobs.slice(0, limit) });
    } catch (error) {
        console.error('Fout bij ophalen import status:', error);
        return NextResponse.json({ error: 'Kan status niet ophalen' }, { status: 500 });
    }
}

export async function DELETE(req: Request) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    try {
        const urlObj = new URL(req.url);
        const id = urlObj.searchParams.get('id');
        if (!id) {
            return NextResponse.json({ error: 'Geen job id opgegeven' }, { status: 400 });
        }

        await prisma.importJob.deleteMany({
            where: {
                id,
                status: { in: ['ERROR', 'RETRY_SCHEDULED', 'COMPLETED'] },
            },
        });

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Fout bij verwijderen import job:', error);
        return NextResponse.json({ error: 'Kan import-taak niet verwijderen' }, { status: 500 });
    }
}
