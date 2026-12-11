import { describe, expect, test } from 'bun:test';
import { POST as logoutPost } from '@/app/api/logout/route';
import { GET as sessionGet } from '@/app/api/auth/session/route';
import manifest from '@/app/manifest';
import { generateAuthToken } from '@/lib/request-trust';
import { parseSafeBase64Image } from '@/lib/sanitize';

describe('Logout & Session API', () => {
    test('POST /api/logout clears auth-token cookie without Clear-Site-Data storage wipe', async () => {
        const req = new Request('https://recepten.example.com/api/logout', {
            method: 'POST',
            headers: { 'x-forwarded-proto': 'https' },
        });
        const res = await logoutPost(req);
        expect(res.status).toBe(200);
        const setCookie = res.headers.get('set-cookie') || '';
        expect(setCookie).toContain('auth-token=');
        expect(setCookie.toLowerCase()).toContain('max-age=0');
        expect(setCookie.toLowerCase()).toContain('httponly');
        expect(res.headers.get('clear-site-data')).toBeNull();
    });

    test('GET /api/auth/session detects valid auth-token cookie accurately', async () => {
        process.env.JWT_SECRET = 'unit-test-secret';
        const unauthRes = await sessionGet(new Request('https://recepten.example.com/api/auth/session'));
        expect((await unauthRes.json()) as { loggedInByCookie: boolean }).toEqual({ loggedInByCookie: false });

        const token = generateAuthToken();
        const authRes = await sessionGet(
            new Request('https://recepten.example.com/api/auth/session', {
                headers: { cookie: `auth-token=${encodeURIComponent(token)}` },
            })
        );
        expect((await authRes.json()) as { loggedInByCookie: boolean }).toEqual({ loggedInByCookie: true });
    });
});

describe('PWA Manifest & Base64 Sanitization', () => {
    test('manifest exposes PWA icons and share_target for /toevoegen', () => {
        const m = manifest();
        expect(m.start_url).toBe('/');
        expect(m.display).toBe('standalone');
        expect(m.share_target?.action).toBe('/toevoegen');
        expect(m.icons?.length).toBeGreaterThanOrEqual(2);
    });

    test('parseSafeBase64Image accepts PNG/JPEG and blocks SVG/non-image data URIs', () => {
        const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
        const parsed = parseSafeBase64Image(tinyPng);
        expect(parsed).not.toBeNull();
        expect(parsed?.ext).toBe('.png');

        expect(parseSafeBase64Image('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBeNull();
        expect(parseSafeBase64Image('data:text/html;base64,PHNjcmlwdD48L3NjcmlwdD4=')).toBeNull();
    });
});
