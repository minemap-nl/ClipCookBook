import { NextResponse } from 'next/server';
import { resolveSafeAppOrigin, verifyCookieUploadToken } from '@/lib/cookie-upload-token';
import { buildPowerShellCookieScript } from '@/lib/cookie-powershell-script';

export async function GET(req: Request) {
    const url = new URL(req.url);
    const token = url.searchParams.get('token');

    if (!verifyCookieUploadToken(token, { consume: false })) {
        return new NextResponse(
            'Upload-token ontbreekt, is ongeldig of verlopen. Open /cookies in ClipCookBook en kopieer een nieuw commando.\r\n',
            {
                status: 401,
                headers: {
                    'Content-Type': 'text/plain; charset=utf-8',
                    'Cache-Control': 'no-store, private',
                    'X-Content-Type-Options': 'nosniff',
                },
            }
        );
    }

    const origin = resolveSafeAppOrigin(req);
    const script = buildPowerShellCookieScript(origin, token!);

    return new NextResponse(script, {
        status: 200,
        headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store, private',
            'X-Content-Type-Options': 'nosniff',
        },
    });
}
