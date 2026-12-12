import type { Metadata } from 'next';
import { Poppins } from 'next/font/google';
import './globals.css';
import Link from 'next/link';
import Image from 'next/image';
import { LanguageProvider } from '@/lib/i18n';
import { getTranslation } from '@/lib/translations';
import { resolveDefaultTheme, resolveShowThemeToggle } from '@/lib/theme';
import { IconPlus } from '@/components/ui-icons';
import HeaderControls from '@/components/HeaderControls';

export const dynamic = 'force-dynamic';

const poppins = Poppins({
    subsets: ['latin'],
    weight: ['300', '400', '500', '600', '700'],
    display: 'swap',
    variable: '--font-poppins',
});

const lang = (process.env.LANGUAGE || 'en').toLowerCase();

export const metadata: Metadata = {
    title: process.env.APP_NAME || 'ClipCookBook',
    description: getTranslation('metaDescription', lang),
    appleWebApp: {
        capable: true,
        statusBarStyle: 'default',
        title: process.env.APP_NAME || 'ClipCookBook',
    },
};

export default function RootLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    const defaultTheme = resolveDefaultTheme(process.env.DEFAULT_THEME);
    const showThemeToggle = resolveShowThemeToggle(process.env.SHOW_THEME_TOGGLE);
    const ssrTheme = defaultTheme === 'dark' ? 'dark' : 'light';
    const addLabel = getTranslation('add', lang).replace(/^\+\s*/, '');

    return (
        <html lang={lang} data-theme={ssrTheme} className={poppins.variable} suppressHydrationWarning>
            <body>
                <LanguageProvider lang={lang}>
                    <header className="header">
                        <Link href="/" className="header-brand flex items-center">
                            <Image
                                src="/logo.svg"
                                alt="ClipCookBook Logo"
                                width={45}
                                height={45}
                                className="object-contain"
                                style={{ flexShrink: 0 }}
                                priority
                            />
                            <span style={{ marginLeft: '10px' }}>{process.env.APP_NAME || 'ClipCookBook'}</span>
                        </Link>
                        <nav className="flex items-center gap-2" style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                            <HeaderControls defaultTheme={defaultTheme} showThemeToggle={showThemeToggle} />
                            <Link
                                href="/toevoegen"
                                className="btn btn-secondary header-add-btn header-add-link"
                                aria-label={addLabel}
                                title={addLabel}
                            >
                                <IconPlus size={18} />
                                <span className="header-btn-label">{addLabel}</span>
                            </Link>
                        </nav>
                    </header>

                    <main className="container animate-in">{children}</main>

                    <footer className="site-footer">
                        <div className="site-footer-inner">
                            <span className="site-footer-line">
                                {getTranslation('footerMadeBy', lang)}{' '}
                                <a
                                    href="https://github.com/minemap-nl/"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="site-footer-link"
                                >
                                    Minemap-NL
                                </a>
                                <span className="site-footer-sep" aria-hidden>
                                    {' · '}
                                </span>
                                <Link href="/cookies" className="site-footer-link">
                                    Cookies
                                </Link>
                                <span className="site-footer-sep" aria-hidden>
                                    {' · '}
                                </span>
                                <span className="site-footer-copy">©2026</span>
                            </span>
                        </div>
                    </footer>
                </LanguageProvider>
            </body>
        </html>
    );
}
