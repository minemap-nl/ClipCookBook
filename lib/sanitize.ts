import DOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';

let cachedPurify: ReturnType<typeof DOMPurify> | null = null;

function getPurify() {
    if (!cachedPurify) {
        const window = new JSDOM('').window;
        cachedPurify = DOMPurify(window as unknown as Parameters<typeof DOMPurify>[0]);
    }
    return cachedPurify;
}

export function sanitizeText(text: string | null | undefined): string {
    if (!text) return '';
    return getPurify().sanitize(text);
}

const SAFE_IMAGE_DATA_URI_RE = /^data:image\/(jpeg|jpg|png|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;
const MAX_BASE64_IMAGE_BYTES = 12 * 1024 * 1024; // 12 MB decoded

/** Parses a base64 image data URI with MIME and size validation; returns null if invalid. */
export function parseSafeBase64Image(dataUri: string): { buffer: Buffer; ext: string } | null {
    const match = SAFE_IMAGE_DATA_URI_RE.exec(dataUri.trim());
    if (!match) return null;
    const rawMime = match[1].toLowerCase();
    const ext = rawMime === 'png' ? '.png' : rawMime === 'webp' ? '.webp' : rawMime === 'gif' ? '.gif' : '.jpg';
    const b64 = match[2].replace(/\s+/g, '');
    // Quick length check before allocating Buffer
    if (b64.length > Math.ceil((MAX_BASE64_IMAGE_BYTES * 4) / 3) + 4) return null;
    const buffer = Buffer.from(b64, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_BASE64_IMAGE_BYTES) return null;
    return { buffer, ext };
}
