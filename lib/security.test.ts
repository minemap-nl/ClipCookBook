import { describe, expect, test } from 'bun:test';
import { getSafeFetchUrl, isPrivateOrReservedIp } from './safe-url';
import {
    generateAuthToken,
    getClientIpFromHeaders,
    timingSafeEqualStr,
    verifyAuthToken,
} from './request-trust';

describe('SSRF URL and IP guards', () => {
    test('blocks IPv6 loopback, IPv4-mapped IPv6, metadata, and private IPv4', () => {
        expect(getSafeFetchUrl('http://[::1]:3000/api/backup')).toBeNull();
        expect(getSafeFetchUrl('http://[::ffff:127.0.0.1]/')).toBeNull();
        expect(getSafeFetchUrl('http://169.254.169.254/latest/meta-data/')).toBeNull();
        expect(getSafeFetchUrl('http://127.0.0.1:9416/')).toBeNull();
        expect(getSafeFetchUrl('http://192.168.1.10/')).toBeNull();
        expect(getSafeFetchUrl('http://100.64.0.1/')).toBeNull();
        expect(getSafeFetchUrl('http://localhost:3000/')).toBeNull();
        expect(isPrivateOrReservedIp('[::ffff:7f00:1]')).toBe(true);
    });

    test('allows legitimate public recipe URLs', () => {
        expect(getSafeFetchUrl('https://www.instagram.com/reel/DgNaQsIlg3R/')).toBe(
            'https://www.instagram.com/reel/DgNaQsIlg3R/'
        );
        expect(getSafeFetchUrl('https://www.ah.nl/allerhande/recept/123')).toBe(
            'https://www.ah.nl/allerhande/recept/123'
        );
    });
});

describe('Auth token and spoof-safe IP detection', () => {
    test('prefers cf-connecting-ip over spoofed x-forwarded-for', () => {
        const headers = new Headers({
            'cf-ray': 'abc123',
            'cf-connecting-ip': '203.0.113.42',
            'x-forwarded-for': '127.0.0.1, 203.0.113.42',
            host: 'recepten.example.com',
        });
        expect(getClientIpFromHeaders(headers)).toBe('203.0.113.42');
    });

    test('uses rightmost x-forwarded-for hop when no cf-connecting-ip is present', () => {
        const headers = new Headers({
            'x-forwarded-for': '127.0.0.1, 198.51.100.9',
            host: 'recepten.example.com',
        });
        expect(getClientIpFromHeaders(headers)).toBe('198.51.100.9');
    });

    test('returns empty string for external host without proxy IP headers', () => {
        const headers = new Headers({ host: 'recepten.example.com' });
        expect(getClientIpFromHeaders(headers)).toBe('');
    });

    test('allows direct LAN Host header when not behind Cloudflare', () => {
        const headers = new Headers({ host: '192.168.1.50:9416' });
        expect(getClientIpFromHeaders(headers)).toBe('192.168.1.50');
    });

    test('verifies HMAC auth tokens with timing-safe equality', () => {
        process.env.JWT_SECRET = 'test-secret-key';
        const token = generateAuthToken();
        expect(verifyAuthToken(token)).toBe(true);
        expect(verifyAuthToken(token + 'x')).toBe(false);
        expect(verifyAuthToken('forged.deadbeef')).toBe(false);
        expect(timingSafeEqualStr('abc', 'abc')).toBe(true);
        expect(timingSafeEqualStr('abc', 'abcd')).toBe(false);
    });
});
