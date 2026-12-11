import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';

const WIN_RESERVED_BASE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

const MIME_BY_EXT: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
    '.heic': 'image/heic',
    '.heif': 'image/heif',
};

function isSafeFilename(name: string): boolean {
    if (!name || name === '.' || name === '..') return false;
    if (name.includes('/') || name.includes('\\') || name.includes(':')) return false;
    if (WIN_RESERVED_BASE.test(name)) return false;
    return true;
}

function isResolvedPathInsideDir(filePath: string, dirPath: string): boolean {
    const dir = path.resolve(dirPath);
    const file = path.resolve(filePath);
    const rel = path.relative(dir, file);
    return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

export async function GET(req: Request, props: { params: Promise<{ filename: string }> }) {
    const params = await props.params;
    const filename = path.basename(params.filename);

    if (!isSafeFilename(filename)) {
        return NextResponse.json({ error: 'Ongeldig pad' }, { status: 400 });
    }

    const thumbsDir = path.resolve(process.cwd(), 'public', 'thumbnails');
    const filePath = path.resolve(thumbsDir, filename);

    if (!isResolvedPathInsideDir(filePath, thumbsDir)) {
        return NextResponse.json({ error: 'Ongeldig pad' }, { status: 400 });
    }

    const ext = path.extname(filename).toLowerCase();
    const contentType = MIME_BY_EXT[ext];
    if (!contentType) {
        return NextResponse.json({ error: 'Niet-ondersteund bestandstype' }, { status: 400 });
    }

    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        return NextResponse.json({ error: 'Thumbnail niet gevonden' }, { status: 404 });
    }

    const buffer = fs.readFileSync(filePath);

    return new Response(buffer, {
        status: 200,
        headers: {
            'Content-Type': contentType,
            'Content-Length': String(buffer.length),
            'Cache-Control': 'public, max-age=31536000, immutable',
            'X-Content-Type-Options': 'nosniff',
            'Cross-Origin-Resource-Policy': 'same-origin',
        },
    });
}
