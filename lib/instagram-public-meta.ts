import { JSDOM } from 'jsdom';
import { getSafeFetchUrl, resolveRedirectUrl, safeFetch } from '@/lib/safe-url';

export type InstagramPublicMeta = {
    title: string;
    description: string;
    thumbnailUrl: string | null;
    resolvedUrl?: string;
    source: 'embed' | 'none';
};

const BROWSER_HEADERS = {
    'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'nl-NL,nl;q=0.9,en;q=0.8',
};

export function isInstagramUrl(url: string): boolean {
    try {
        const host = new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
        return host === 'instagram.com' || host.endsWith('.instagram.com');
    } catch {
        return false;
    }
}

export function isInstagramShareUrl(url: string): boolean {
    if (!isInstagramUrl(url)) return false;
    try {
        return /^\/share\//i.test(new URL(url).pathname);
    } catch {
        return false;
    }
}

export function shortcodeFromInstagramUrl(url: string): string | null {
    try {
        const u = new URL(url);
        // Check direct /reel/<code>, /reels/<code>, /p/<code>, /tv/<code>
        const m = u.pathname.match(/\/(reels?|p|tv)\/([^/?#]+)/i);
        if (m?.[2]) return m[2];

        // Also recover shortcode when Instagram bounces /share/... to /accounts/login/?next=/reel/<code>/
        const nextParam = u.searchParams.get('next');
        if (nextParam) {
            const nextMatch = decodeURIComponent(nextParam).match(/\/(reels?|p|tv)\/([^/?#]+)/i);
            if (nextMatch?.[2]) return nextMatch[2];
        }
        return null;
    } catch {
        return null;
    }
}

/**
 * Resolves Instagram `/share/...` links (and login-bounce `?next=/reel/...` URLs) into canonical
 * `https://www.instagram.com/reel/<shortcode>/` or `/p/<shortcode>/` URLs so both yt-dlp and
 * embed scraping work reliably.
 */
export async function resolveInstagramShareUrl(url: string): Promise<string> {
    if (!isInstagramUrl(url)) return url;

    // Already has a shortcode (or login bounce with ?next=)?
    const directCode = shortcodeFromInstagramUrl(url);
    if (directCode) {
        try {
            const u = new URL(url);
            if (/^\/accounts\/login/i.test(u.pathname)) {
                const nextRaw = u.searchParams.get('next') || '';
                const kind = /\/p\//i.test(nextRaw) ? 'p' : 'reel';
                return `https://www.instagram.com/${kind}/${directCode}/`;
            }
        } catch {
            // keep url
        }
        return url;
    }

    if (!isInstagramShareUrl(url)) return url;

    const resolved = await resolveRedirectUrl(url, {
        headers: BROWSER_HEADERS,
        timeoutMs: 12_000,
        stopWhen: (hop) => Boolean(shortcodeFromInstagramUrl(hop)),
    });

    if (!resolved) return url;

    const code = shortcodeFromInstagramUrl(resolved);
    if (code) {
        const isPost = /\/p\//i.test(resolved) || /%2Fp%2F/i.test(resolved);
        return `https://www.instagram.com/${isPost ? 'p' : 'reel'}/${code}/`;
    }

    return resolved;
}

/** Resolves social short/share links (Instagram /share/..., TikTok vm./vt.) to canonical URLs. */
export async function resolveSocialShortUrl(url: string): Promise<string> {
    if (isInstagramShareUrl(url)) {
        return resolveInstagramShareUrl(url);
    }
    try {
        const host = new URL(url).hostname.toLowerCase();
        if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com') {
            const resolved = await resolveRedirectUrl(url, {
                headers: BROWSER_HEADERS,
                timeoutMs: 10_000,
            });
            return resolved || url;
        }
    } catch {
        // ignore
    }
    return url;
}

function metaFromHtml(html: string): Omit<InstagramPublicMeta, 'source' | 'resolvedUrl'> {
    const document = new JSDOM(html).window.document;
    const og = (prop: string) =>
        document.querySelector(`meta[property="${prop}"]`)?.getAttribute('content')?.trim() || '';

    let title = og('og:title') || document.title || '';
    let description =
        og('og:description') ||
        document.querySelector('meta[name="description"]')?.getAttribute('content')?.trim() ||
        '';

    let thumbnailUrl = getSafeFetchUrl(og('og:image')) || null;
    if (!thumbnailUrl) {
        const embedImg =
            document.querySelector('img.EmbeddedMediaImage')?.getAttribute('src') ||
            document.querySelector('img[src*="cdninstagram"]')?.getAttribute('src') ||
            document.querySelector('img[src*="fbcdn"]')?.getAttribute('src') ||
            '';
        thumbnailUrl = getSafeFetchUrl(embedImg) || null;
    }

    // Embed pages often place the full recipe caption inside .Caption
    if (description.length < 40) {
        const captionEl =
            document.querySelector('.Caption') ||
            document.querySelector('[data-testid="post-comment-root"]') ||
            document.querySelector('blockquote');
        if (captionEl) {
            // Strip "View all X comments" / username chrome inside .Caption if present
            captionEl.querySelectorAll('.CaptionUsername, .CaptionComments, .CaptionCommentsExpand').forEach((n) => n.remove());
            const extra = captionEl.textContent?.replace(/\s+/g, ' ').trim() || '';
            if (extra.length > description.length) description = extra;
        }
    }

    // Strip Instagram chrome from titles like "Username on Instagram: …"
    title = title.replace(/\s+on Instagram:?\s*/i, ': ').trim();

    return { title, description, thumbnailUrl };
}

/**
 * Best-effort public metadata without login. Resolves `/share/...` links first, then tries
 * Instagram's captioned embed endpoints.
 */
export async function fetchInstagramPublicMeta(url: string): Promise<InstagramPublicMeta> {
    if (!isInstagramUrl(url)) {
        return { title: '', description: '', thumbnailUrl: null, source: 'none' };
    }

    const resolvedUrl = await resolveInstagramShareUrl(url);
    const code = shortcodeFromInstagramUrl(resolvedUrl);
    const candidates = code
        ? [
              `https://www.instagram.com/reel/${code}/embed/captioned/`,
              `https://www.instagram.com/p/${code}/embed/captioned/`,
              `https://www.instagram.com/reel/${code}/embed/`,
              `https://www.instagram.com/p/${code}/embed/`,
          ]
        : [resolvedUrl];

    for (const candidate of candidates) {
        try {
            const res = await safeFetch(candidate, {
                headers: BROWSER_HEADERS,
                signal: AbortSignal.timeout(12_000),
            });
            if (!res || !res.ok) continue;
            const html = await res.text();
            if (/log in|login|sign up/i.test(html) && !/og:description|Caption|EmbeddedMediaImage/i.test(html)) {
                continue;
            }
            const meta = metaFromHtml(html);
            if (meta.description.length >= 20 || meta.title.length >= 5) {
                return { ...meta, resolvedUrl, source: 'embed' };
            }
        } catch {
            // try next
        }
    }

    return { title: '', description: '', thumbnailUrl: null, resolvedUrl, source: 'none' };
}
