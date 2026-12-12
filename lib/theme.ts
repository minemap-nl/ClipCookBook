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
 * Resolves SHOW_THEME_TOGGLE from environment variables.
 * Enabled by default (true) unless explicitly set to false/0/no/off.
 */
export function resolveShowThemeToggle(raw?: string | null): boolean {
    const normalized = (raw || '').trim().toLowerCase();
    if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
        return false;
    }
    return true;
}

/**
 * Resolves the active client theme:
 * 1. Explicit user choice saved in localStorage ('light' | 'dark') wins when allowUserOverride is true (default).
 * 2. Otherwise uses DEFAULT_THEME ('light' by default, 'dark', or OS preference when 'system').
 */
export function resolveInitialTheme(opts: {
    stored?: string | null;
    defaultTheme: DefaultThemeSetting;
    prefersDark?: boolean;
    allowUserOverride?: boolean;
}): ThemeMode {
    const allowOverride = opts.allowUserOverride !== false;
    if (allowOverride && (opts.stored === 'dark' || opts.stored === 'light')) {
        return opts.stored;
    }
    if (opts.defaultTheme === 'dark') return 'dark';
    if (opts.defaultTheme === 'system') return opts.prefersDark ? 'dark' : 'light';
    return 'light';
}
