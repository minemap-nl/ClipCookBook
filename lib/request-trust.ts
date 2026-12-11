import crypto from 'crypto';
import { isIP } from 'node:net';

let cachedHomePublicIp: string | null = null;
let lastIpFetchTime = 0;

/** Timing-safe string equality (hashes both values so length differences never leak). */
export function timingSafeEqualStr(a: string, b: string): boolean {
    const hashA = crypto.createHash('sha256').update(a).digest();
    const hashB = crypto.createHash('sha256').update(b).digest();
    return crypto.timingSafeEqual(hashA, hashB);
}

export function getAuthSecret(): string {
    return (
        process.env.JWT_SECRET ||
        (process.env.SITE_PASSWORD || '') + '__recepten_app_secret__'
    );
}

export function generateAuthToken(): string {
    const payload = 'authenticated';
    const hmac = crypto.createHmac('sha256', getAuthSecret()).update(payload).digest('hex');
    return `${payload}.${hmac}`;
}

export function verifyAuthToken(token: string): boolean {
    if (!token) return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payload, signature] = parts;
    if (payload !== 'authenticated') return false;
    const expected = crypto.createHmac('sha256', getAuthSecret()).update(payload).digest('hex');
    return timingSafeEqualStr(signature, expected);
}

function normalizeIpHost(raw: string): string {
    let h = raw.trim().toLowerCase();
    // Strip IPv6 brackets and optional port (e.g. "[::1]:3000" or "192.168.1.5:9416")
    if (h.startsWith('[')) {
        const end = h.indexOf(']');
        if (end !== -1) h = h.slice(1, end);
    } else if (h.includes(':') && !isIP(h)) {
        // IPv4 or hostname with :port
        h = h.split(':')[0];
    }
    if (h.startsWith('::ffff:')) {
        h = h.slice(7);
    }
    return h;
}

export function isPrivateIp(rawHost: string): boolean {
    if (!rawHost) return false;
    const host = normalizeIpHost(rawHost);
    if (host === '::1' || host === '127.0.0.1' || host === 'localhost') return true;
    if (host.startsWith('127.')) return true;
    if (host.startsWith('192.168.') || host.startsWith('10.')) return true;
    if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host)) return true;
    if (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')) {
        return isIP(host) === 6;
    }
    return false;
}

export async function getHomePublicIp(): Promise<string | null> {
    const now = Date.now();
    if (cachedHomePublicIp && now - lastIpFetchTime < 600_000) return cachedHomePublicIp;
    try {
        const res = await fetch('https://api.ipify.org?format=json', {
            signal: AbortSignal.timeout(2000),
        });
        if (!res.ok) return cachedHomePublicIp;
        const data = (await res.json()) as { ip?: string };
        if (data.ip) {
            cachedHomePublicIp = data.ip.trim();
            lastIpFetchTime = now;
        }
    } catch {
        /* keep stale */
    }
    return cachedHomePublicIp;
}

/**
 * Safely determine the client IP from request headers without trusting client-spoofable
 * leading X-Forwarded-For entries:
 * 1. When Cloudflare is in front, `cf-connecting-ip` is set/overwritten by Cloudflare itself.
 * 2. Otherwise prefer `x-real-ip` (set by Nginx/Traefik).
 * 3. Otherwise use the RIGHTMOST entry in `x-forwarded-for` (added by the nearest proxy,
 *    not the spoofable client-supplied leftmost entry).
 * 4. If no proxy IP header is present and no Cloudflare headers exist, check if `Host` is a
 *    direct LAN/localhost address; otherwise return '' (untrusted, require auth).
 */
export function getClientIpFromHeaders(headers: Headers): string {
    const cfIp = headers.get('cf-connecting-ip')?.trim();
    if (cfIp) return normalizeIpHost(cfIp);

    const isCloudflare = !!headers.get('cf-ray') || !!headers.get('cdn-loop');
    const xRealIp = headers.get('x-real-ip')?.trim();
    if (xRealIp) return normalizeIpHost(xRealIp);

    const forwarded = headers.get('x-forwarded-for');
    if (forwarded) {
        const parts = forwarded
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean);
        if (parts.length > 0) {
            return normalizeIpHost(parts[parts.length - 1]);
        }
    }

    // Direct LAN connection without reverse proxy (e.g. http://192.168.1.50:9416 or http://localhost:3000)
    if (!isCloudflare) {
        const host = headers.get('host');
        if (host && isPrivateIp(host)) {
            return normalizeIpHost(host);
        }
    }

    return '';
}

export function getClientIp(req: Request): string {
    return getClientIpFromHeaders(req.headers);
}

export async function isLocalOrHomeRequest(headers: Headers): Promise<boolean> {
    const clientIp = getClientIpFromHeaders(headers);
    if (!clientIp) return false;
    if (isPrivateIp(clientIp)) return true;
    const homeIp = await getHomePublicIp();
    return !!homeIp && clientIp === normalizeIpHost(homeIp);
}

/** Site password via Authorization Bearer / X-Site-Password (for local helper CLI). */
export function hasValidSitePassword(req: Request, bodyPassword?: string): boolean {
    const expected = process.env.SITE_PASSWORD;
    if (!expected) return false;
    const auth = req.headers.get('authorization');
    if (auth?.toLowerCase().startsWith('bearer ') && timingSafeEqualStr(auth.slice(7).trim(), expected)) {
        return true;
    }
    const headerPw = req.headers.get('x-site-password');
    if (headerPw && timingSafeEqualStr(headerPw, expected)) return true;
    if (bodyPassword && timingSafeEqualStr(bodyPassword, expected)) return true;
    return false;
}

export function hasValidAuthCookie(req: Request): boolean {
    const cookie = req.headers.get('cookie') || '';
    const match = cookie.match(/(?:^|;\s*)auth-token=([^;]+)/);
    if (!match) return false;
    try {
        return verifyAuthToken(decodeURIComponent(match[1]));
    } catch {
        return false;
    }
}

/**
 * Trusted for sensitive admin/write actions: logged-in session, site password header,
 * or request from home/LAN (same rules as proxy.ts).
 */
export async function isTrustedAdminRequest(
    req: Request,
    opts?: { bodyPassword?: string }
): Promise<{ ok: boolean; via: 'auth-cookie' | 'password' | 'home' | null }> {
    if (hasValidAuthCookie(req)) return { ok: true, via: 'auth-cookie' };
    if (hasValidSitePassword(req, opts?.bodyPassword)) return { ok: true, via: 'password' };
    if (await isLocalOrHomeRequest(req.headers)) return { ok: true, via: 'home' };

    return { ok: false, via: null };
}
