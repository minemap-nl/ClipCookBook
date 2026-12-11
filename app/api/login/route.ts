import { NextResponse } from 'next/server';
import { generateAuthToken, getClientIp, timingSafeEqualStr, verifyAuthToken } from '@/lib/request-trust';

export { verifyAuthToken };

// --- Rate Limiting voor Login ---
// Max 10 pogingen per 5 minuten per IP
const loginRateLimitMap = new Map<string, { count: number; resetTime: number }>();
const LOGIN_RATE_LIMIT = 10;
const LOGIN_TIME_WINDOW_MS = 5 * 60 * 1000;

function checkLoginRateLimit(req: Request): boolean {
    const ip = getClientIp(req) || 'unknown';
    const now = Date.now();

    // Prevent unbounded map growth under distributed attempts
    if (loginRateLimitMap.size > 500) {
        for (const [key, rec] of loginRateLimitMap.entries()) {
            if (rec.resetTime < now) loginRateLimitMap.delete(key);
        }
    }

    const record = loginRateLimitMap.get(ip);
    if (!record || record.resetTime < now) {
        loginRateLimitMap.set(ip, { count: 1, resetTime: now + LOGIN_TIME_WINDOW_MS });
        return true;
    }

    if (record.count >= LOGIN_RATE_LIMIT) {
        return false;
    }

    record.count++;
    return true;
}

export async function POST(request: Request) {
    if (!checkLoginRateLimit(request)) {
        return NextResponse.json(
            { error: 'Te veel inlogpogingen. Probeer het over 5 minuten opnieuw.' },
            { status: 429 }
        );
    }

    try {
        const body = await request.json();
        const password = typeof body?.password === 'string' ? body.password : '';
        const expectedPassword = process.env.SITE_PASSWORD;

        if (!expectedPassword) {
            console.error('SITE_PASSWORD is not set in the environment variables.');
            return NextResponse.json({ error: 'Server niet goed geconfigureerd.' }, { status: 500 });
        }

        if (password && timingSafeEqualStr(password, expectedPassword)) {
            const response = NextResponse.json({ success: true });
            const proto = request.headers.get('x-forwarded-proto') || new URL(request.url).protocol.replace(':', '');

            response.cookies.set({
                name: 'auth-token',
                value: generateAuthToken(),
                httpOnly: true,
                secure: process.env.NODE_ENV === 'production' && proto === 'https',
                sameSite: 'lax',
                maxAge: 30 * 24 * 60 * 60, // 30 days
                path: '/',
            });

            return response;
        }

        return NextResponse.json({ error: 'Ongeldig wachtwoord.' }, { status: 401 });
    } catch {
        return NextResponse.json({ error: 'Fout bij het verwerken van het verzoek.' }, { status: 500 });
    }
}
