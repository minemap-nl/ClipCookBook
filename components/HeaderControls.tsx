'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n';

type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'clipcookbook-theme';

export default function HeaderControls() {
    const { isNL } = useI18n();
    const [theme, setTheme] = useState<ThemeMode>('light');
    const [mounted, setMounted] = useState(false);
    const [loggedInByCookie, setLoggedInByCookie] = useState(false);

    useEffect(() => {
        const stored = window.localStorage.getItem(STORAGE_KEY) as ThemeMode | null;
        const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
        const initial: ThemeMode = stored === 'dark' || stored === 'light' ? stored : prefersDark ? 'dark' : 'light';
        document.documentElement.dataset.theme = initial;

        const raf = requestAnimationFrame(() => {
            setTheme(initial);
            setMounted(true);
        });

        fetch('/api/auth/session', { credentials: 'include', cache: 'no-store' })
            .then((r) => (r.ok ? (r.json() as Promise<{ loggedInByCookie?: boolean }>) : null))
            .then((data) => {
                if (data?.loggedInByCookie) setLoggedInByCookie(true);
            })
            .catch(() => {});

        return () => cancelAnimationFrame(raf);
    }, []);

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
            window.location.href = '/login';
        }
    };

    return (
        <>
            {mounted && (
                <button
                    type="button"
                    onClick={toggleTheme}
                    className="btn btn-secondary header-add-btn"
                    aria-label={theme === 'dark' ? (isNL ? 'Schakel naar lichte modus' : 'Switch to light mode') : isNL ? 'Schakel naar donkere modus' : 'Switch to dark mode'}
                    title={theme === 'dark' ? (isNL ? 'Lichte modus' : 'Light mode') : isNL ? 'Donkere modus' : 'Dark mode'}
                    style={{ padding: '8px 11px' }}
                >
                    {theme === 'dark' ? '☀️' : '🌙'}
                </button>
            )}
            {loggedInByCookie && (
                <button
                    type="button"
                    onClick={() => void handleLogout()}
                    className="btn btn-secondary header-add-btn"
                    style={{ padding: '8px 12px', fontSize: '0.85rem' }}
                >
                    {isNL ? 'Uitloggen' : 'Log out'}
                </button>
            )}
        </>
    );
}
