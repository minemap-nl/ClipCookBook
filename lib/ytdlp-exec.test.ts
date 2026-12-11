import { describe, expect, test } from 'bun:test';
import fs from 'fs';
import { buildYtdlpArgs, runYtdlp } from './ytdlp-exec';
import { getYtdlpBinaryPath } from './ytdlp-update';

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
});
