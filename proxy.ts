import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isLocalOrHomeRequest, timingSafeEqualStr, verifyAuthToken } from '@/lib/request-trust';

// Public routes accessible without login
const PUBLIC_PREFIXES = ['/login', '/api/login', '/api/logout', '/api/auth/session', '/share/', '/manifest.json', '/manifest.webmanifest', '/favicon.ico', '/icon-', '/apple-icon'];

// Safe static asset extensions (only outside /api/)
const PUBLIC_STATIC_EXT_RE = /\.(?:svg|png|jpe?g|webp|gif|ico|mp3|css|js|woff2?|map|webmanifest)$/i;

// Public read-only media/recipe routes needed by /share/[id]
const PUBLIC_GET_PREFIXES = ['/api/thumbnail/', '/api/v/', '/api/video/'];

function attachSecurityHeaders(request: NextRequest, response: NextResponse): NextResponse {
    const proto = request.headers.get('x-forwarded-proto') || request.nextUrl.protocol.replace(':', '');
    if (proto === 'https') {
        response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (request.nextUrl.pathname.startsWith('/api/')) {
        response.headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    }
    return response;
}

export async function proxy(request: NextRequest) {
    const { pathname } = request.nextUrl;

    // 1. Always allow public paths
    if (PUBLIC_PREFIXES.some((p) => pathname.startsWith(p))) {
        return attachSecurityHeaders(request, NextResponse.next());
    }

    // 2. Allow Next.js internals and non-API static assets
    if (pathname.startsWith('/_next/') || (!pathname.startsWith('/api/') && PUBLIC_STATIC_EXT_RE.test(pathname))) {
        return attachSecurityHeaders(request, NextResponse.next());
    }

    // 3. Allow public GET requests for shared recipe media and individual recipe detail (/share/[id])
    if (request.method === 'GET') {
        if (PUBLIC_GET_PREFIXES.some((p) => pathname.startsWith(p))) {
            return attachSecurityHeaders(request, NextResponse.next());
        }
        // Individual recipe read for /share/[id] (cuid is unguessable; list endpoint /api/recept stays protected)
        if (/^\/api\/recept\/[^/]+$/.test(pathname)) {
            return attachSecurityHeaders(request, NextResponse.next());
        }
    }

    // 3b. Allow PowerShell cookie helper routes to perform their own single-use HMAC upload-token auth
    if (request.method === 'GET' && pathname === '/api/admin/ytdlp-cookies/script') {
        return attachSecurityHeaders(request, NextResponse.next());
    }
    if (request.method === 'POST' && pathname === '/api/admin/ytdlp-cookies' && request.headers.has('x-cookie-upload-token')) {
        return attachSecurityHeaders(request, NextResponse.next());
    }

    // 4. Local/home network trust check (spoof-safe via cf-connecting-ip / rightmost XFF)
    if (await isLocalOrHomeRequest(request.headers)) {
        return attachSecurityHeaders(request, NextResponse.next());
    }

    // 5. Authenticated session cookie check
    const authToken = request.cookies.get('auth-token')?.value;
    if (authToken && verifyAuthToken(authToken)) {
        return attachSecurityHeaders(request, NextResponse.next());
    }

    // 6. Site password header (e.g. CLI helper scripts)
    const expectedPassword = process.env.SITE_PASSWORD;
    if (expectedPassword) {
        const auth = request.headers.get('authorization');
        const headerPw = request.headers.get('x-site-password');
        const candidate = auth?.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : headerPw;
        if (candidate && timingSafeEqualStr(candidate, expectedPassword)) {
            return attachSecurityHeaders(request, NextResponse.next());
        }
    }

    // 7. Reject unauthenticated API requests with 401 JSON instead of HTML redirect
    if (pathname.startsWith('/api/')) {
        return attachSecurityHeaders(
            request,
            NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 })
        );
    }

    // 8. Redirect unauthenticated page requests to /login
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('from', pathname + request.nextUrl.search);
    return attachSecurityHeaders(request, NextResponse.redirect(loginUrl));
}

export const config = {
    matcher: [
        '/((?!api/login|api/thumbnail|api/v/|api/video|_next/static|_next/image|favicon.ico|manifest.json|manifest.webmanifest).*)',
    ],
};
