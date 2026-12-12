import { NextResponse } from 'next/server';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { isTrustedAdminRequest } from '@/lib/request-trust';

const ALLOWED_IMAGE_MIMES: Record<string, string> = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/heic': '.heic',
    'image/heif': '.heif',
};

const ALLOWED_VIDEO_MIMES: Record<string, string> = {
    'video/mp4': '.mp4',
    'video/quicktime': '.mov',
    'video/webm': '.webm',
};

const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB
const MAX_VIDEO_BYTES = 150 * 1024 * 1024; // 150 MB
const MAX_FILES_PER_REQUEST = 15;

export async function POST(req: Request) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    try {
        const formData = await req.formData();
        const files = formData.getAll('file') as File[];

        if (!files || files.length === 0) {
            return NextResponse.json({ error: 'Geen bestanden geselecteerd' }, { status: 400 });
        }
        if (files.length > MAX_FILES_PER_REQUEST) {
            return NextResponse.json({ error: `Maximaal ${MAX_FILES_PER_REQUEST} bestanden per upload` }, { status: 400 });
        }

        const thumbsDir = path.join(process.cwd(), 'public', 'thumbnails');
        const videosDir = path.join(process.cwd(), 'public', 'videos');

        if (!fs.existsSync(thumbsDir)) fs.mkdirSync(thumbsDir, { recursive: true });
        if (!fs.existsSync(videosDir)) fs.mkdirSync(videosDir, { recursive: true });

        const savedUrls: string[] = [];

        for (const file of files) {
            if (!file || typeof file.arrayBuffer !== 'function' || file.size === 0) continue;

            const mime = (file.type || '').toLowerCase().trim();
            const videoExt = ALLOWED_VIDEO_MIMES[mime];
            const imageExt = ALLOWED_IMAGE_MIMES[mime];

            if (!videoExt && !imageExt) {
                return NextResponse.json(
                    { error: 'Ongeldig bestandstype. Alleen JPEG, PNG, WebP, GIF, HEIC, MP4, MOV of WebM zijn toegestaan.' },
                    { status: 400 }
                );
            }

            const isVideo = Boolean(videoExt);
            const maxSize = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
            if (file.size > maxSize) {
                return NextResponse.json(
                    { error: `Bestand te groot (max ${Math.round(maxSize / (1024 * 1024))} MB).` },
                    { status: 413 }
                );
            }

            const ext = videoExt || imageExt;
            const id = crypto.randomUUID();
            const fileName = `${id}${ext}`;
            const targetDir = isVideo ? videosDir : thumbsDir;
            const filePath = path.join(/*turbopackIgnore: true*/ targetDir, fileName);

            const buffer = Buffer.from(await file.arrayBuffer());
            fs.writeFileSync(filePath, buffer);

            const apiUrl = isVideo ? `/api/v/${id}` : `/api/thumbnail/${fileName}`;
            savedUrls.push(apiUrl);
        }

        return NextResponse.json({ success: true, urls: savedUrls });
    } catch (error) {
        console.error('Media upload error:', error);
        return NextResponse.json({ error: 'Fout bij uploaden van media' }, { status: 500 });
    }
}
