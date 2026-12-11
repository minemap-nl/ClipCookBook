import { NextResponse } from 'next/server';
import { isTrustedAdminRequest } from '@/lib/request-trust';
import { createCookieUploadToken, resolveSafeAppOrigin } from '@/lib/cookie-upload-token';

export async function POST(req: Request) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    const { token, expiresAt, ttlSeconds } = createCookieUploadToken();
    const origin = resolveSafeAppOrigin(req);
    const scriptUrl = `${origin}/api/admin/ytdlp-cookies/script?token=${token}`;
    const command = `irm '${scriptUrl}' | iex`;

    return NextResponse.json(
        {
            token,
            expiresAt,
            ttlSeconds,
            scriptUrl,
            command,
        },
        {
            headers: {
                'Cache-Control': 'no-store, private',
            },
        }
    );
}
