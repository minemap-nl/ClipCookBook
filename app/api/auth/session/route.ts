import { NextResponse } from 'next/server';
import { hasValidAuthCookie } from '@/lib/request-trust';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
    return NextResponse.json({
        loggedInByCookie: hasValidAuthCookie(req),
    });
}
