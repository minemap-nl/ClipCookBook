import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { hrefIfHttpUrl } from '@/lib/normalize-source-url';

const BLOCKED_HOSTNAMES = new Set([
    'localhost',
    'metadata.google.internal',
    'metadata.google',
    'metadata',
    'kubernetes.default.svc',
]);

function stripBrackets(host: string): string {
    if (host.startsWith('[') && host.endsWith(']')) {
        return host.slice(1, -1);
    }
    return host;
}

export function isPrivateOrReservedIp(rawHost: string): boolean {
    const host = stripBrackets(rawHost.trim()).toLowerCase();
    const version = isIP(host);
    if (!version) return false;

    if (version === 6) {
        // Unspecified (::) or loopback (::1)
        if (host === '::' || host === '::1') return true;
        // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
        if (host.startsWith('::ffff:')) {
            const mapped = host.slice(7);
            if (isIP(mapped) === 4) return isPrivateOrReservedIp(mapped);
            const hexParts = mapped.split(':');
            if (hexParts.length === 2) {
                const hi = parseInt(hexParts[0], 16);
                const lo = parseInt(hexParts[1], 16);
                if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
                    const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
                    return isPrivateOrReservedIp(ipv4);
                }
            }
            return true;
        }
        // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
        if (
            host.startsWith('fc') ||
            host.startsWith('fd') ||
            host.startsWith('fe8') ||
            host.startsWith('fe9') ||
            host.startsWith('fea') ||
            host.startsWith('feb') ||
            host.startsWith('ff')
        ) {
            return true;
        }
        return false;
    }

    const parts = host.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true; // Multicast / reserved
    return false;
}

/** Returns a normalized http(s) URL safe for server-side fetch, or null if blocked (SSRF). */
export function getSafeFetchUrl(raw: string): string | null {
    const href = hrefIfHttpUrl(raw.trim());
    if (!href) return null;

    const { hostname, username, password } = new URL(href);
    if (username || password) return null;

    const host = stripBrackets(hostname.toLowerCase().replace(/\.$/, ''));
    if (!host) return null;
    if (BLOCKED_HOSTNAMES.has(host)) return null;
    if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) return null;
    if (isPrivateOrReservedIp(host)) return null;

    return href;
}

/** Resolves DNS and confirms no target IP is private/loopback/link-local (DNS rebinding guard). */
async function assertPublicDns(url: string): Promise<boolean> {
    try {
        const host = stripBrackets(new URL(url).hostname.toLowerCase().replace(/\.$/, ''));
        if (isIP(host)) return !isPrivateOrReservedIp(host);
        const records = await lookup(host, { all: true });
        if (!records || records.length === 0) return false;
        return records.every((r) => !isPrivateOrReservedIp(r.address));
    } catch {
        return false;
    }
}

const MAX_REDIRECTS = 5;

/** fetch with SSRF checks (URL + DNS) on the initial URL and each redirect target. */
export async function safeFetch(raw: string, init?: RequestInit): Promise<Response | null> {
    let url = getSafeFetchUrl(raw);
    if (!url) return null;

    let response: Response | undefined;
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
        if (!(await assertPublicDns(url))) return null;
        response = await fetch(url, { ...init, redirect: 'manual' });
        if (response.status < 300 || response.status >= 400) return response;

        const location = response.headers.get('location');
        if (!location) return response;

        const next = getSafeFetchUrl(new URL(location, url).href);
        if (!next) return null;
        url = next;
    }
    return null;
}

/**
 * Follow up to MAX_REDIRECTS redirects with SSRF checks, calling `onHop` on each redirect URL.
 * Useful for resolving short/share URLs (like instagram.com/share/...) before hitting a login wall.
 */
export async function resolveRedirectUrl(
    raw: string,
    opts?: {
        headers?: Record<string, string>;
        timeoutMs?: number;
        stopWhen?: (url: string) => boolean;
    }
): Promise<string | null> {
    let url = getSafeFetchUrl(raw);
    if (!url) return null;

    for (let i = 0; i <= MAX_REDIRECTS; i++) {
        if (opts?.stopWhen?.(url)) return url;
        if (!(await assertPublicDns(url))) return null;

        try {
            const res = await fetch(url, {
                method: 'GET',
                headers: opts?.headers,
                redirect: 'manual',
                signal: AbortSignal.timeout(opts?.timeoutMs ?? 10_000),
            });
            // Cancel body promptly so we don't download full pages while checking redirects
            await res.body?.cancel().catch(() => {});

            if (res.status < 300 || res.status >= 400) {
                return url;
            }
            const location = res.headers.get('location');
            if (!location) return url;

            const next = getSafeFetchUrl(new URL(location, url).href);
            if (!next) return url;
            url = next;
        } catch {
            return url;
        }
    }
    return url;
}
