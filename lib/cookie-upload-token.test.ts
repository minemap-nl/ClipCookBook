import { beforeEach, describe, expect, test } from 'bun:test';
import {
    createCookieUploadToken,
    resetConsumedCookieUploadNoncesForTest,
    resolveSafeAppOrigin,
    sanitizeOrigin,
    verifyCookieUploadToken,
} from './cookie-upload-token';
import { buildPowerShellCookieScript } from './cookie-powershell-script';
import { validateNetscapeCookies } from './ytdlp-options';
import { POST as mintToken } from '@/app/api/admin/ytdlp-cookies/token/route';
import { GET as getScript } from '@/app/api/admin/ytdlp-cookies/script/route';

describe('cookie-upload-token', () => {
    beforeEach(() => {
        resetConsumedCookieUploadNoncesForTest();
    });

    test('mints a valid token that verifies repeatedly without consume and only once with consume', () => {
        const now = 1_750_000_000_000;
        const { token, ttlSeconds } = createCookieUploadToken(600_000, now);

        expect(ttlSeconds).toBe(600);
        expect(verifyCookieUploadToken(token, { consume: false, nowMs: now + 1000 })).toBe(true);
        expect(verifyCookieUploadToken(token, { consume: false, nowMs: now + 2000 })).toBe(true);

        // Consuming succeeds once
        expect(verifyCookieUploadToken(token, { consume: true, nowMs: now + 3000 })).toBe(true);
        // Replay fails both with and without consume
        expect(verifyCookieUploadToken(token, { consume: false, nowMs: now + 4000 })).toBe(false);
        expect(verifyCookieUploadToken(token, { consume: true, nowMs: now + 4000 })).toBe(false);
    });

    test('rejects expired tokens', () => {
        const now = 1_750_000_000_000;
        const { token } = createCookieUploadToken(60_000, now);

        expect(verifyCookieUploadToken(token, { nowMs: now + 59_999 })).toBe(true);
        expect(verifyCookieUploadToken(token, { nowMs: now + 60_000 })).toBe(false);
        expect(verifyCookieUploadToken(token, { nowMs: now + 60_001 })).toBe(false);
    });

    test('rejects tampered or malformed tokens', () => {
        const now = 1_750_000_000_000;
        const { token } = createCookieUploadToken(600_000, now);
        const [exp, nonce, sig] = token.split('.');

        // Tampered expiry
        expect(verifyCookieUploadToken(`${Number(exp) + 1}.${nonce}.${sig}`, { nowMs: now })).toBe(false);
        // Tampered signature
        const badSig = (sig[0] === 'a' ? 'b' : 'a') + sig.slice(1);
        expect(verifyCookieUploadToken(`${exp}.${nonce}.${badSig}`, { nowMs: now })).toBe(false);
        // Malformed inputs
        expect(verifyCookieUploadToken('')).toBe(false);
        expect(verifyCookieUploadToken(null)).toBe(false);
        expect(verifyCookieUploadToken('not-a-token')).toBe(false);
    });

    test('sanitizes and resolves app origin safely from request headers', () => {
        expect(sanitizeOrigin('https://kookboek.example.com/cookies')).toBe('https://kookboek.example.com');
        expect(sanitizeOrigin('http://192.168.1.50:9416')).toBe('http://192.168.1.50:9416');
        expect(sanitizeOrigin('javascript:alert(1)')).toBeNull();
        expect(sanitizeOrigin("https://evil.test/';calc")).toBeNull();

        const req = new Request('http://127.0.0.1:3000/api/admin/ytdlp-cookies/token', {
            method: 'POST',
            headers: {
                'x-forwarded-proto': 'https',
                'x-forwarded-host': 'kookboek.example.nl',
            },
        });
        expect(resolveSafeAppOrigin(req)).toBe('https://kookboek.example.nl');
    });

    test('builds a clean PowerShell script without exposing SITE_PASSWORD', () => {
        const prevPw = process.env.SITE_PASSWORD;
        process.env.SITE_PASSWORD = 'super-secret-master-password-123';
        try {
            const { token } = createCookieUploadToken();
            const script = buildPowerShellCookieScript('https://kookboek.example.nl', token);

            expect(script).toContain("$UploadUrl = 'https://kookboek.example.nl/api/admin/ytdlp-cookies'");
            expect(script).toContain(`$UploadToken = '${token}'`);
            expect(script).toContain('X-Cookie-Upload-Token');
            expect(script).toContain('https://www.instagram.com/accounts/login/');
            expect(script).not.toContain('super-secret-master-password-123');
            expect(() => buildPowerShellCookieScript("https://bad.host/';id", token)).toThrow();
            expect(() => buildPowerShellCookieScript('https://kookboek.example.nl', 'bad-token')).toThrow();
        } finally {
            if (prevPw === undefined) delete process.env.SITE_PASSWORD;
            else process.env.SITE_PASSWORD = prevPw;
        }
    });

    test('end-to-end token -> script -> single-use consume flow', async () => {
        // 1. Mint token from trusted localhost request
        const mintReq = new Request('http://localhost:3000/api/admin/ytdlp-cookies/token', {
            method: 'POST',
            headers: { host: 'localhost:3000' },
        });
        const mintRes = await mintToken(mintReq);
        expect(mintRes.status).toBe(200);
        const minted = (await mintRes.json()) as { token: string; scriptUrl: string; command: string };
        expect(minted.command).toBe(`irm '${minted.scriptUrl}' | iex`);

        // 2. Fetch PowerShell script with valid token
        const scriptRes = await getScript(new Request(minted.scriptUrl, { headers: { host: 'localhost:3000' } }));
        expect(scriptRes.status).toBe(200);
        expect(scriptRes.headers.get('content-type')).toContain('text/plain');
        expect(scriptRes.headers.get('cache-control')).toContain('no-store');
        const scriptBody = await scriptRes.text();
        expect(scriptBody).toContain(minted.token);
        expect(scriptBody).toContain("$UploadUrl = 'http://localhost:3000/api/admin/ytdlp-cookies'");

        // 3. Invalid token is rejected by script endpoint
        const badScriptRes = await getScript(
            new Request('http://localhost:3000/api/admin/ytdlp-cookies/script?token=invalid')
        );
        expect(badScriptRes.status).toBe(401);

        // 4. Netscape cookie payload + single-use token consumption succeeds once and blocks replay
        const sampleCookies = [
            '# Netscape HTTP Cookie File',
            '.instagram.com\tTRUE\t/\tTRUE\t1999999999\tsessionid\t123456%3Aabcdef%3A1',
            '.instagram.com\tTRUE\t/\tTRUE\t1999999999\tds_user_id\t123456',
        ].join('\n');
        expect(validateNetscapeCookies(sampleCookies).ok).toBe(true);
        expect(verifyCookieUploadToken(minted.token, { consume: true })).toBe(true);

        // 5. After consumption, both script re-fetch and upload replay are rejected
        const usedScriptRes = await getScript(new Request(minted.scriptUrl, { headers: { host: 'localhost:3000' } }));
        expect(usedScriptRes.status).toBe(401);
        expect(verifyCookieUploadToken(minted.token, { consume: true })).toBe(false);
    });
});
