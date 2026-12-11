import { describe, expect, test } from 'bun:test';
import { classifyImportError } from './import-processor';
import { isInstagramShareUrl, shortcodeFromInstagramUrl } from './instagram-public-meta';
import { formatYtdlpError } from './ytdlp-options';
import { normalizeSourceUrl } from './normalize-source-url';

describe('Import error classification and retry eligibility', () => {
    test('marks Gemini 503 UNAVAILABLE as retryable TRANSIENT_AI', () => {
        const err = new Error(
            'AI-extractie mislukt. (video: {"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}})'
        );
        const res = classifyImportError(err, 'https://www.instagram.com/reel/DgNaQsIlg3R/');
        expect(res.code).toBe('TRANSIENT_AI');
        expect(res.retryable).toBe(true);
    });

    test('marks Instagram login/cookie block as retryable AUTH_REQUIRED', () => {
        const err = new Error('Instagram geeft geen video én geen bruikbare beschrijving zonder login.');
        const res = classifyImportError(err, 'https://www.instagram.com/share/BAnKaY2ZUU');
        expect(res.code).toBe('AUTH_REQUIRED');
        expect(res.retryable).toBe(true);
    });

    test('marks non-recipe content as PERMANENT (not retried)', () => {
        const err = new Error('Geen recept of kookgerelateerde content gevonden in deze video.');
        const res = classifyImportError(err, 'https://www.instagram.com/reel/xyz/');
        expect(res.code).toBe('PERMANENT');
        expect(res.retryable).toBe(false);
    });

    test('formatYtdlpError does not double-wrap already formatted Dutch cookie messages', () => {
        const msg = 'Instagram geeft geen video én geen bruikbare beschrijving zonder login. Gebruik de foto-tab of cookies.';
        expect(formatYtdlpError(new Error(msg))).toBe(msg);
    });
});

describe('Instagram share & tracking URL handling', () => {
    test('detects Instagram /share/ URLs', () => {
        expect(isInstagramShareUrl('https://www.instagram.com/share/BAnKaY2ZUU')).toBe(true);
        expect(isInstagramShareUrl('https://www.instagram.com/reel/DgNaQsIlg3R/')).toBe(false);
    });

    test('extracts shortcode from /reel/, /reels/, /p/, and login ?next= bounce URLs', () => {
        expect(shortcodeFromInstagramUrl('https://www.instagram.com/reel/DgNaQsIlg3R/')).toBe('DgNaQsIlg3R');
        expect(shortcodeFromInstagramUrl('https://www.instagram.com/reels/DgNaQsIlg3R/')).toBe('DgNaQsIlg3R');
        expect(shortcodeFromInstagramUrl('https://www.instagram.com/accounts/login/?next=%2Freel%2FDgNaQsIlg3R%2F')).toBe(
            'DgNaQsIlg3R'
        );
    });

    test('strips jplx Instagram tracking parameter', () => {
        expect(normalizeSourceUrl('https://www.instagram.com/reel/DgNaQsIlg3R/?jplx=MWVkOTJ5dGNoZGducQ%3D%3D')).toBe(
            'https://www.instagram.com/reel/DgNaQsIlg3R/'
        );
    });
});
