import { execFile } from 'child_process';
import { promisify } from 'util';
import { getYtdlpBinaryPath } from '@/lib/ytdlp-update';
import { getYtdlpCookieFlags, isYtdlpAuthError, isYtdlpNoVideoError } from '@/lib/ytdlp-options';

const execFileAsync = promisify(execFile);

export type YtdlpFlagValue = string | number | boolean | null | undefined;
export type YtdlpFlags = Record<string, YtdlpFlagValue | YtdlpFlagValue[]>;

function toKebabFlag(key: string): string {
    return '--' + key.replace(/([A-Z])/g, '-$1').toLowerCase();
}

/**
 * Serialize camelCase yt-dlp-exec style flags into a safe CLI argv array for execFile.
 */
export function buildYtdlpArgs(url: string, flags: YtdlpFlags = {}): string[] {
    const args: string[] = [];

    for (const [key, rawValue] of Object.entries(flags)) {
        if (rawValue === undefined || rawValue === null || rawValue === false) continue;
        const flag = toKebabFlag(key);
        const values = Array.isArray(rawValue) ? rawValue : [rawValue];

        for (const value of values) {
            if (value === undefined || value === null || value === false) continue;
            if (value === true) {
                args.push(flag);
            } else {
                args.push(flag, String(value));
            }
        }
    }

    args.push('--', url);
    return args;
}

/**
 * Direct child_process.execFile wrapper for yt-dlp.
 * Avoids yt-dlp-exec's legacy execa@5 dependency (which breaks with cross-spawn >= 7.1.1).
 */
export async function runYtdlp(
    url: string,
    flags: YtdlpFlags = {},
    opts?: { timeoutMs?: number; binaryPath?: string }
): Promise<unknown> {
    const binaryPath = opts?.binaryPath || getYtdlpBinaryPath();
    const args = buildYtdlpArgs(url, flags);
    const wantsJson = Boolean(flags.dumpSingleJson || flags.dumpJson);

    try {
        const { stdout } = await execFileAsync(binaryPath, args, {
            timeout: opts?.timeoutMs ?? 5 * 60 * 1000,
            maxBuffer: 50 * 1024 * 1024,
            windowsHide: true,
        });

        const trimmed = stdout.trim();
        if (wantsJson && trimmed) {
            return JSON.parse(trimmed);
        }
        return trimmed;
    } catch (err: unknown) {
        const execErr = err as Error & { stderr?: string; stdout?: string; code?: number | string };
        const stderr = typeof execErr?.stderr === 'string' ? execErr.stderr.trim() : '';
        const stdout = typeof execErr?.stdout === 'string' ? execErr.stdout.trim() : '';
        const detail = stderr || stdout || execErr?.message || String(err);
        const wrapped = new Error(detail);
        (wrapped as Error & { stderr?: string; stdout?: string; code?: number | string }).stderr = stderr;
        (wrapped as Error & { stderr?: string; stdout?: string; code?: number | string }).stdout = stdout;
        (wrapped as Error & { stderr?: string; stdout?: string; code?: number | string }).code = execErr?.code;
        throw wrapped;
    }
}

/**
 * Run yt-dlp with cookies (when available), automatically falling back to an anonymous
 * (no-cookies) attempt if the cookie-authenticated request fails with an auth/HTML-checkpoint error.
 * This prevents stale/challenged cookies.txt from breaking public Instagram/TikTok/YouTube videos.
 */
export async function runYtdlpWithCookieFallback(
    url: string,
    flags: YtdlpFlags = {},
    opts?: { timeoutMs?: number; binaryPath?: string; preferNoCookies?: boolean }
): Promise<{ result: unknown; usedCookies: boolean; cookieFailedError?: Error }> {
    const cookieFlags = opts?.preferNoCookies ? {} : getYtdlpCookieFlags();
    const hasCookies = Boolean(cookieFlags.cookies);

    if (!hasCookies) {
        const result = await runYtdlp(url, flags, opts);
        return { result, usedCookies: false };
    }

    try {
        const result = await runYtdlp(url, { ...flags, ...cookieFlags }, opts);
        return { result, usedCookies: true };
    } catch (cookieErr) {
        if (!isYtdlpAuthError(cookieErr)) {
            throw cookieErr;
        }
        console.warn(
            `[yt-dlp] Authenticated request with cookies failed (${cookieErr instanceof Error ? cookieErr.message.split('\n')[0] : String(cookieErr)}); retrying without cookies...`
        );
        try {
            const result = await runYtdlp(url, flags, opts);
            return {
                result,
                usedCookies: false,
                cookieFailedError: cookieErr instanceof Error ? cookieErr : new Error(String(cookieErr)),
            };
        } catch (retryErr) {
            // If the anonymous retry confirmed there is simply no video (photo/carousel post), surface that cleanly
            if (isYtdlpNoVideoError(retryErr)) {
                throw retryErr;
            }
            // Otherwise re-throw the original cookie error so callers see auth-required context
            throw cookieErr;
        }
    }
}

export default runYtdlp;
