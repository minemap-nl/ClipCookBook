export type ThemeMode = 'light' | 'dark';
export type DefaultThemeSetting = 'light' | 'dark' | 'system';

/**
 * Resolves DEFAULT_THEME from environment variables.
 * Always defaults to 'light' unless explicitly set to 'dark' or 'system'.
 */
export function resolveDefaultTheme(raw?: string | null): DefaultThemeSetting {
    const normalized = (raw || '').trim().toLowerCase();
    if (normalized === 'dark') return 'dark';
    if (normalized === 'system') return 'system';
    return 'light';
}

/**
 * Resolves the active client theme:
 * 1. Explicit user choice saved in localStorage ('light' | 'dark') wins.
 * 2. Otherwise uses DEFAULT_THEME ('light' by default, 'dark', or OS preference when 'system').
 */
export function resolveInitialTheme(opts: {
    stored?: string | null;
    defaultTheme: DefaultThemeSetting;
    prefersDark?: boolean;
}): ThemeMode {
    if (opts.stored === 'dark' || opts.stored === 'light') {
        return opts.stored;
    }
    if (opts.defaultTheme === 'dark') return 'dark';
    if (opts.defaultTheme === 'system') return opts.prefersDark ? 'dark' : 'light';
    return 'light';
}
