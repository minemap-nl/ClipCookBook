import { NextResponse } from 'next/server';
import { isTrustedAdminRequest } from '@/lib/request-trust';
import { verifyCookieUploadToken } from '@/lib/cookie-upload-token';
import { readYtdlpCookiesStatus, validateNetscapeCookies, writeYtdlpCookiesFile } from '@/lib/ytdlp-options';
import { clearYtdlpCookiesAlertFlag } from '@/lib/ytdlp-cookies-alert';
import { requeueAuthBlockedJobs } from '@/lib/import-processor';

export async function GET(req: Request) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }
    const status = await readYtdlpCookiesStatus();
    return NextResponse.json({ ...status, authVia: trust.via });
}

export async function POST(req: Request) {
    try {
        const contentType = req.headers.get('content-type') || '';
        let cookiesText = '';
        let bodyPassword: string | undefined;

        if (contentType.includes('multipart/form-data')) {
            const form = await req.formData();
            bodyPassword = String(form.get('password') || '') || undefined;
            const file = form.get('file');
            const textField = form.get('cookies');
            if (file && typeof file === 'object' && 'text' in file) {
                cookiesText = await (file as File).text();
            } else if (typeof textField === 'string') {
                cookiesText = textField;
            }
        } else {
            const body = await req.json();
            cookiesText = typeof body.cookies === 'string' ? body.cookies : '';
            bodyPassword = typeof body.password === 'string' ? body.password : undefined;
        }

        const uploadToken = req.headers.get('x-cookie-upload-token')?.trim() || null;
        let authVia: 'upload-token' | 'auth-cookie' | 'password' | 'home' | null = null;

        if (uploadToken) {
            if (verifyCookieUploadToken(uploadToken, { consume: true })) {
                authVia = 'upload-token';
            } else {
                return NextResponse.json(
                    { error: 'Upload-token ongeldig, verlopen of al gebruikt. Genereer een nieuw commando op /cookies.' },
                    { status: 401 }
                );
            }
        } else {
            const trust = await isTrustedAdminRequest(req, { bodyPassword });
            if (!trust.ok) {
                return NextResponse.json(
                    { error: 'Niet geautoriseerd. Log in, gebruik SITE_PASSWORD, of verbind vanaf thuis/LAN.' },
                    { status: 401 }
                );
            }
            authVia = trust.via;
        }

        const check = validateNetscapeCookies(cookiesText);
        if (!check.ok) {
            return NextResponse.json({ error: check.error }, { status: 400 });
        }

        const { path: savedPath } = await writeYtdlpCookiesFile(cookiesText);
        await clearYtdlpCookiesAlertFlag();

        // Automatically resume any imports that were waiting for fresh cookies
        const requeuedCount = await requeueAuthBlockedJobs('cookies-updated').catch((err) => {
            console.error('[ytdlp-cookies] Failed to requeue blocked jobs:', err);
            return 0;
        });

        const baseMsg = 'Cookies opgeslagen. Instagram-videodownloads gebruiken deze sessie nu.';
        const message =
            requeuedCount > 0
                ? `${baseMsg} ${requeuedCount} geblokkeerde ${requeuedCount === 1 ? 'import wordt' : 'imports worden'} nu automatisch opnieuw geprobeerd.`
                : baseMsg;

        return NextResponse.json({
            success: true,
            path: savedPath,
            lineCount: check.lineCount,
            hasSessionId: check.hasSessionId,
            hasDsUserId: check.hasDsUserId,
            requeuedCount,
            authVia,
            message,
        });
    } catch (e) {
        console.error('[ytdlp-cookies] upload failed:', e);
        return NextResponse.json(
            { error: e instanceof Error ? e.message : 'Upload mislukt' },
            { status: 500 }
        );
    }
}
