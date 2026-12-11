import type { MetadataRoute } from 'next';

type ManifestWithShareTarget = MetadataRoute.Manifest & {
    share_target?: {
        action: string;
        method: 'GET' | 'POST';
        enctype: string;
        params: {
            title?: string;
            text?: string;
            url?: string;
        };
    };
};

export default function manifest(): ManifestWithShareTarget {
    const appName = process.env.APP_NAME || 'ClipCookBook';

    return {
        name: appName,
        short_name: appName,
        description: 'Onze heerlijke familie receptendatabase.',
        start_url: '/',
        display: 'standalone',
        background_color: '#F8F9FA',
        theme_color: '#FF5A5F',
        icons: [
            {
                src: '/icon-192x192.png',
                sizes: '192x192',
                type: 'image/png',
                purpose: 'maskable',
            },
            {
                src: '/icon-512x512.png',
                sizes: '512x512',
                type: 'image/png',
                purpose: 'maskable',
            },
        ],
        share_target: {
            action: '/toevoegen',
            method: 'GET',
            enctype: 'application/x-www-form-urlencoded',
            params: {
                title: 'title',
                text: 'text',
                url: 'url',
            },
        },
    };
}
