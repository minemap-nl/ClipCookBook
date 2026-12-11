import { describe, expect, test } from 'bun:test';
import fs from 'fs';
import { buildYtdlpArgs, runYtdlp } from './ytdlp-exec';
import { getYtdlpBinaryPath } from './ytdlp-update';
import { isYtdlpAuthError, isYtdlpNoVideoError } from './ytdlp-options';
import { shortcodeFromYtdlpError } from './instagram-public-meta';

describe('ytdlp-exec (native execFile wrapper)', () => {
    test('serializes camelCase flags into kebab-case CLI argv with -- URL separator', () => {
        const args = buildYtdlpArgs('https://www.instagram.com/reel/abc123/', {
            dumpSingleJson: true,
            noWarnings: true,
            noPlaylist: true,
            mergeOutputFormat: 'mp4',
            output: '/tmp/video.mp4',
            cookies: '/app/data/cookies.txt',
            ignoredFalse: false,
            ignoredNull: null,
            ignoredUndefined: undefined,
        });

        expect(args).toEqual([
            '--dump-single-json',
            '--no-warnings',
            '--no-playlist',
            '--merge-output-format',
            'mp4',
            '--output',
            '/tmp/video.mp4',
            '--cookies',
            '/app/data/cookies.txt',
            '--',
            'https://www.instagram.com/reel/abc123/',
        ]);
    });

    test('executes bundled yt-dlp binary cleanly via execFile (never triggers cross-spawn._parse or numeric require.resolve)', async () => {
        const bin = getYtdlpBinaryPath();
        expect(typeof bin).toBe('string');
        expect(bin.length).toBeGreaterThan(0);
        if (!fs.existsSync(bin)) {
            // Skip binary execution only if binary isn't installed in this environment
            return;
        }
        // Pass --version with a harmless placeholder URL (yt-dlp prints version and exits 0 before fetching)
        const out = await runYtdlp('https://example.com', { version: true });
        expect(typeof out).toBe('string');
        expect((out as string).trim()).toMatch(/^\d{4}\.\d{2}\.\d{2}/);
    });

    test('surfaces stderr cleanly when process fails', async () => {
        await expect(
            runYtdlp('https://example.com', {}, { binaryPath: 'nonexistent-ytdlp-binary-xyz' })
        ).rejects.toThrow();
    });

    test('recognizes Instagram <!DOCTYPE HTML response as auth error and no-video post errors', () => {
        expect(
            isYtdlpAuthError(
                new Error(
                    `ERROR: [Instagram] DgNaQsIIg3R: Failed to parse JSON (caused by JSONDecodeError("Expecting value in '<!DOCTYPE ': line 1 column 1 (char 0)"))`
                )
            )
        ).toBe(true);
        expect(
            isYtdlpAuthError(
                new Error('ERROR: [instagram:user] consent: Unable to extract data')
            )
        ).toBe(true);
        expect(
            isYtdlpNoVideoError(new Error('ERROR: [Instagram] DgXrSuOozH3: There is no video in this post'))
        ).toBe(true);
        expect(
            shortcodeFromYtdlpError('ERROR: [Instagram] DgXrSuOozH3: There is no video in this post')
        ).toBe('DgXrSuOozH3');
    });
});
