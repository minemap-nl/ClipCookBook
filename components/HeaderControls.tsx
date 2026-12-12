'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { IconLogOut, IconMoon, IconSun } from '@/components/ui-icons';
import {
    resolveInitialTheme,
    type DefaultThemeSetting,
    type ThemeMode,
} from '@/lib/theme';

const STORAGE_KEY = 'clipcookbook-theme';

export default function HeaderControls({
    defaultTheme = 'light',
    showThemeToggle = true,
}: {
    defaultTheme?: DefaultThemeSetting;
    showThemeToggle?: boolean;
}) {
    const { isNL } = useI18n();
    const router = useRouter();
    const [theme, setTheme] = useState<ThemeMode>(defaultTheme === 'dark' ? 'dark' : 'light');
    const [loggedInByCookie, setLoggedInByCookie] = useState(false);

    useEffect(() => {
        let stored: string | null = null;
        try {
            stored = window.localStorage.getItem(STORAGE_KEY);
        } catch {
            // ignore storage errors
        }
        const prefersDark = Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
        const initial = resolveInitialTheme({
            stored,
            defaultTheme,
            prefersDark,
            allowUserOverride: showThemeToggle,
        });
        document.documentElement.dataset.theme = initial;

        const raf = requestAnimationFrame(() => {
            setTheme(initial);
        });

        fetch('/api/auth/session', { credentials: 'include', cache: 'no-store' })
            .then((r) => (r.ok ? (r.json() as Promise<{ loggedInByCookie?: boolean }>) : null))
            .then((data) => {
                if (data?.loggedInByCookie) setLoggedInByCookie(true);
            })
            .catch(() => {});

        return () => cancelAnimationFrame(raf);
    }, [defaultTheme, showThemeToggle]);

    const toggleTheme = () => {
        const next: ThemeMode = theme === 'dark' ? 'light' : 'dark';
        setTheme(next);
        document.documentElement.dataset.theme = next;
        try {
            window.localStorage.setItem(STORAGE_KEY, next);
        } catch {
            // ignore storage errors
        }
    };

    const handleLogout = async () => {
        try {
            await fetch('/api/logout', { method: 'POST', credentials: 'include' });
        } finally {
            setLoggedInByCookie(false);
            router.replace('/login');
            router.refresh();
        }
    };

    return (
        <>
            {showThemeToggle && (
                <button
                    type="button"
                    onClick={toggleTheme}
                    className="btn btn-secondary header-add-btn"
                    aria-label={
                        theme === 'dark'
                            ? isNL
                                ? 'Schakel naar lichte modus'
                                : 'Switch to light mode'
                            : isNL
                              ? 'Schakel naar donkere modus'
                              : 'Switch to dark mode'
                    }
                    title={
                        theme === 'dark'
                            ? isNL
                                ? 'Lichte modus'
                                : 'Light mode'
                            : isNL
                              ? 'Donkere modus'
                              : 'Dark mode'
                    }
                    style={{ width: '38px', height: '38px', padding: 0 }}
                >
                    {theme === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
                </button>
            )}
            {loggedInByCookie && (
                <button
                    type="button"
                    onClick={() => void handleLogout()}
                    className="btn btn-secondary header-add-btn header-logout-btn"
                    title={isNL ? 'Uitloggen' : 'Log out'}
                    aria-label={isNL ? 'Uitloggen' : 'Log out'}
                >
                    <IconLogOut size={16} />
                    <span className="header-btn-label">{isNL ? 'Uitloggen' : 'Log out'}</span>
                </button>
            )}
        </>
    );
}
