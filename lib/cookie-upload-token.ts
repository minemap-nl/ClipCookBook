import crypto from 'crypto';
import { getAuthSecret, timingSafeEqualStr } from '@/lib/request-trust';

export const COOKIE_UPLOAD_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes
const TOKEN_FORMAT_RE = /^\d+\.[a-f0-9]{32}\.[a-f0-9]{64}$/;

// Persist consumed nonces on globalThis so dev hot-reloads don't reset replay protection
const globalForCookieTokens = globalThis as unknown as {
    __ccbConsumedCookieUploadNonces?: Map<string, number>;
};

function getConsumedNonces(): Map<string, number> {
    if (!globalForCookieTokens.__ccbConsumedCookieUploadNonces) {
        globalForCookieTokens.__ccbConsumedCookieUploadNonces = new Map<string, number>();
    }
    return globalForCookieTokens.__ccbConsumedCookieUploadNonces;
}

function pruneExpiredNonces(nowMs: number): void {
    const consumed = getConsumedNonces();
    if (consumed.size === 0) return;
    for (const [nonce, expiresAt] of consumed.entries()) {
        if (expiresAt <= nowMs) {
            consumed.delete(nonce);
        }
    }
}

function signPayload(expiresAtMs: number, nonce: string): string {
    return crypto
        .createHmac('sha256', getAuthSecret())
        .update(`cookie-upload:${expiresAtMs}:${nonce}`)
        .digest('hex');
}

export interface CookieUploadTokenResult {
    token: string;
    expiresAt: string;
    expiresAtMs: number;
    ttlSeconds: number;
}

/**
 * Mint a short-lived, single-use, upload-scoped HMAC token for the PowerShell cookie helper.
 * Never embeds SITE_PASSWORD or a full session token.
 */
export function createCookieUploadToken(
    ttlMs = COOKIE_UPLOAD_TOKEN_TTL_MS,
    nowMs = Date.now()
): CookieUploadTokenResult {
    pruneExpiredNonces(nowMs);
    const safeTtlMs = Math.max(30_000, Math.min(30 * 60 * 1000, ttlMs));
    const expiresAtMs = nowMs + safeTtlMs;
    const nonce = crypto.randomBytes(16).toString('hex');
    const sig = signPayload(expiresAtMs, nonce);
    return {
        token: `${expiresAtMs}.${nonce}.${sig}`,
        expiresAt: new Date(expiresAtMs).toISOString(),
        expiresAtMs,
        ttlSeconds: Math.round(safeTtlMs / 1000),
    };
}

/**
 * Verify a cookie upload token.
 * - `consume: false` (default): checks signature, expiry, and that it hasn't been used yet
 *   (used by GET /api/admin/ytdlp-cookies/script).
 * - `consume: true`: marks the nonce as consumed so the token cannot be replayed
 *   (used by POST /api/admin/ytdlp-cookies).
 */
export function verifyCookieUploadToken(
    token: string | null | undefined,
    opts?: { consume?: boolean; nowMs?: number }
): boolean {
    if (!token || !TOKEN_FORMAT_RE.test(token)) return false;

    const nowMs = opts?.nowMs ?? Date.now();
    pruneExpiredNonces(nowMs);

    const [expiresStr, nonce, sig] = token.split('.');
    const expiresAtMs = Number(expiresStr);
    if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= nowMs) {
        return false;
    }

    const consumed = getConsumedNonces();
    if (consumed.has(nonce)) {
        return false;
    }

    const expectedSig = signPayload(expiresAtMs, nonce);
    if (!timingSafeEqualStr(sig, expectedSig)) {
        return false;
    }

    if (opts?.consume) {
        consumed.set(nonce, expiresAtMs);
    }

    return true;
}

/**
 * Derive a clean, injection-safe http(s) origin for the generated PowerShell command/script.
 * Prefers the incoming request's forwarded host/proto (so local dev AND reverse proxies both match),
 * falling back to APP_URL.
 */
export function resolveSafeAppOrigin(req: Request): string {
    const candidates: string[] = [];

    const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
    const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
    const host = forwardedHost || req.headers.get('host')?.trim();

    if (host) {
        const reqProto = (() => {
            try {
                return new URL(req.url).protocol.replace(':', '');
            } catch {
                return 'http';
            }
        })();
        const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : reqProto;
        candidates.push(`${proto}://${host}`);
    }

    try {
        candidates.push(new URL(req.url).origin);
    } catch {
        // ignore
    }

    if (process.env.APP_URL) {
        candidates.push(process.env.APP_URL.trim());
    }

    for (const raw of candidates) {
        const safe = sanitizeOrigin(raw);
        if (safe) return safe;
    }

    return 'http://localhost:3000';
}

export function sanitizeOrigin(raw: string): string | null {
    if (!raw || /['"`$\s;\\|&<>]/.test(raw)) return null;
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        const origin = parsed.origin;
        if (/['"`$\s;\\|&<>]/.test(origin)) return null;
        return origin;
    } catch {
        return null;
    }
}

export function resetConsumedCookieUploadNoncesForTest(): void {
    getConsumedNonces().clear();
}
