import { NextResponse } from 'next/server';

export async function POST(req: Request) {
    const response = NextResponse.json({ success: true });
    const proto = req.headers.get('x-forwarded-proto') || new URL(req.url).protocol.replace(':', '');

    // Clear only the auth-token cookie (keep localStorage preferences & PWA cache intact)
    response.cookies.set({
        name: 'auth-token',
        value: '',
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production' && proto === 'https',
        sameSite: 'lax',
        maxAge: 0,
        path: '/',
    });

    return response;
}
