import { JSDOM } from 'jsdom';
import { getSafeFetchUrl, resolveRedirectUrl, safeFetch } from '@/lib/safe-url';

export type InstagramPublicMeta = {
    title: string;
    description: string;
    thumbnailUrl: string | null;
    resolvedUrl?: string;
    source: 'embed' | 'none';
};

const CURL_HEADERS = {
    'User-Agent': 'curl/8.5.0',
    Accept: '*/*',
};

const CRAWLER_HEADERS = {
    'User-Agent': 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'nl-NL,nl;q=0.9,en;q=0.8',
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

/** Extract Instagram shortcode from a yt-dlp error message like `[Instagram] DgXrSuOozH3: ...`. */
export function shortcodeFromYtdlpError(errMsg: string): string | null {
    const m = errMsg.match(/\[Instagram\]\s+([A-Za-z0-9_-]{5,20})\s*:/);
    return m?.[1] ?? null;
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

    // Instagram returns a clean 302 Location redirect for curl UA, whereas browser UA gets a 200 JS shell
    for (const headers of [CURL_HEADERS, BROWSER_HEADERS]) {
        const resolved = await resolveRedirectUrl(url, {
            headers,
            timeoutMs: 12_000,
            stopWhen: (hop) => Boolean(shortcodeFromInstagramUrl(hop)),
        });

        if (!resolved) continue;

        const code = shortcodeFromInstagramUrl(resolved);
        if (code) {
            const isPost = /\/p\//i.test(resolved) || /%2Fp%2F/i.test(resolved);
            return `https://www.instagram.com/${isPost ? 'p' : 'reel'}/${code}/`;
        }
    }

    return url;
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

function decodeHtmlEntities(input: string): string {
    return input
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
            const cp = parseInt(hex, 16);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
        })
        .replace(/&#(\d+);/g, (_, dec) => {
            const cp = parseInt(dec, 10);
            return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
        })
        .replace(/&quot;/g, '"')
        .replace(/&#039;|&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&');
}

function extractMetaTag(html: string, attrName: 'property' | 'name', attrVal: string): string {
    const escaped = attrVal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re1 = new RegExp(
        `<meta[^>]*\\b${attrName}=["']${escaped}["'][^>]*\\bcontent=["']([^"']*)["'][^>]*>`,
        'i'
    );
    const re2 = new RegExp(
        `<meta[^>]*\\bcontent=["']([^"']*)["'][^>]*\\b${attrName}=["']${escaped}["'][^>]*>`,
        'i'
    );
    const raw = html.match(re1)?.[1] ?? html.match(re2)?.[1] ?? '';
    return decodeHtmlEntities(raw).trim();
}

export function metaFromHtml(html: string): Omit<InstagramPublicMeta, 'source' | 'resolvedUrl'> {
    // Fast, runtime-independent meta extraction first (avoids heavy JSDOM parse on 600KB+ IG shells)
    const rawTitleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '';
    let title = extractMetaTag(html, 'property', 'og:title') || decodeHtmlEntities(rawTitleMatch).trim();
    let description =
        extractMetaTag(html, 'property', 'og:description') ||
        extractMetaTag(html, 'name', 'description');
    let thumbnailUrl = getSafeFetchUrl(extractMetaTag(html, 'property', 'og:image')) || null;

    // Only invoke JSDOM if description or thumbnail is still missing (e.g. embed .Caption / EmbeddedMediaImage)
    if (description.length < 40 || !thumbnailUrl) {
        try {
            const document = new JSDOM(html).window.document;
            const og = (prop: string) =>
                document.querySelector(`meta[property="${prop}"]`)?.getAttribute('content')?.trim() || '';

            if (!title) title = og('og:title') || document.title || '';
            if (description.length < 40) {
                const domDesc =
                    og('og:description') ||
                    document.querySelector('meta[name="description"]')?.getAttribute('content')?.trim() ||
                    '';
                if (domDesc.length > description.length) description = domDesc;
            }
            if (!thumbnailUrl) {
                const domThumb =
                    og('og:image') ||
                    document.querySelector('img.EmbeddedMediaImage')?.getAttribute('src') ||
                    document.querySelector('img[src*="cdninstagram"]')?.getAttribute('src') ||
                    document.querySelector('img[src*="fbcdn"]')?.getAttribute('src') ||
                    '';
                thumbnailUrl = getSafeFetchUrl(domThumb) || null;
            }
            if (description.length < 40) {
                const captionEl =
                    document.querySelector('.Caption') ||
                    document.querySelector('[data-testid="post-comment-root"]') ||
                    document.querySelector('blockquote');
                if (captionEl) {
                    captionEl
                        .querySelectorAll('.CaptionUsername, .CaptionComments, .CaptionCommentsExpand')
                        .forEach((n) => n.remove());
                    const extra = captionEl.textContent?.replace(/\s+/g, ' ').trim() || '';
                    if (extra.length > description.length) description = extra;
                }
            }
        } catch {
            // Fallback regex for embed image if JSDOM is unavailable in the runtime
            if (!thumbnailUrl) {
                const imgMatch = html.match(/<img[^>]+src=["'](https:\/\/[^"']*(?:cdninstagram|fbcdn)[^"']*)["']/i);
                if (imgMatch?.[1]) {
                    thumbnailUrl = getSafeFetchUrl(decodeHtmlEntities(imgMatch[1])) || null;
                }
            }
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
    const attempts: { url: string; headers: Record<string, string> }[] = code
        ? [
              { url: `https://www.instagram.com/p/${code}/`, headers: CRAWLER_HEADERS },
              { url: `https://www.instagram.com/reel/${code}/`, headers: CRAWLER_HEADERS },
              { url: `https://www.instagram.com/p/${code}/embed/captioned/`, headers: CURL_HEADERS },
              { url: `https://www.instagram.com/reel/${code}/embed/captioned/`, headers: CURL_HEADERS },
              { url: `https://www.instagram.com/reel/${code}/embed/captioned/`, headers: BROWSER_HEADERS },
              { url: `https://www.instagram.com/p/${code}/embed/captioned/`, headers: BROWSER_HEADERS },
          ]
        : [
              { url: resolvedUrl, headers: CRAWLER_HEADERS },
              { url: resolvedUrl, headers: BROWSER_HEADERS },
          ];

    for (const attempt of attempts) {
        try {
            const res = await safeFetch(attempt.url, {
                headers: attempt.headers,
                signal: AbortSignal.timeout(12_000),
            });
            if (!res || !res.ok) continue;
            const html = await res.text();
            if (/log in|login|sign up/i.test(html) && !/og:description|class="Caption"|EmbeddedMediaImage/i.test(html)) {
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
