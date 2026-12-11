import { expect, test, describe } from 'bun:test';
import { isInstagramUrl, metaFromHtml } from './instagram-public-meta';

describe('isInstagramUrl', () => {
    test('accepts instagram reel URLs', () => {
        expect(isInstagramUrl('https://www.instagram.com/reel/DX4mHxJIrOt/')).toBe(true);
        expect(isInstagramUrl('https://instagram.com/p/abc123/')).toBe(true);
    });

    test('rejects other hosts', () => {
        expect(isInstagramUrl('https://www.youtube.com/watch?v=x')).toBe(false);
        expect(isInstagramUrl('not-a-url')).toBe(false);
    });

    test('metaFromHtml extracts decoded og:title, og:description, and og:image cleanly', () => {
        const html = `
            <html><head>
                <meta property="og:title" content="chef on Instagram: &quot;Monchou Kerstkrans&quot;" />
                <meta property="og:description" content="992 likes - chef: &quot;Een heerlijke monchoutaart met kerst! Ingredi&#xeb;nten: 200g monchou, 250ml slagroom.&quot;" />
                <meta property="og:image" content="https://scontent.cdninstagram.com/photo.jpg?a=1&amp;b=2" />
            </head><body></body></html>
        `;
        const meta = metaFromHtml(html);
        expect(meta.title).toBe('chef: "Monchou Kerstkrans"');
        expect(meta.description).toContain('Ingrediënten: 200g monchou');
        expect(meta.thumbnailUrl).toBe('https://scontent.cdninstagram.com/photo.jpg?a=1&b=2');
    });
});
