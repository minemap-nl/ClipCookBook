import { describe, expect, test } from 'bun:test';
import { resolveDefaultTheme, resolveInitialTheme } from './theme';

describe('theme resolution', () => {
    test('defaults to light when DEFAULT_THEME is unset or invalid', () => {
        expect(resolveDefaultTheme(undefined)).toBe('light');
        expect(resolveDefaultTheme('')).toBe('light');
        expect(resolveDefaultTheme('LIGHT')).toBe('light');
        expect(resolveDefaultTheme('auto')).toBe('light');
        expect(resolveDefaultTheme('dark')).toBe('dark');
        expect(resolveDefaultTheme('SYSTEM')).toBe('system');
    });

    test('always starts in light mode by default even when OS prefers dark', () => {
        expect(
            resolveInitialTheme({
                stored: null,
                defaultTheme: 'light',
                prefersDark: true,
            })
        ).toBe('light');
    });

    test('honors DEFAULT_THEME=dark and DEFAULT_THEME=system', () => {
        expect(
            resolveInitialTheme({
                stored: null,
                defaultTheme: 'dark',
                prefersDark: false,
            })
        ).toBe('dark');
        expect(
            resolveInitialTheme({
                stored: null,
                defaultTheme: 'system',
                prefersDark: true,
            })
        ).toBe('dark');
        expect(
            resolveInitialTheme({
                stored: null,
                defaultTheme: 'system',
                prefersDark: false,
            })
        ).toBe('light');
    });

    test('explicit user choice in localStorage overrides defaultTheme', () => {
        expect(
            resolveInitialTheme({
                stored: 'dark',
                defaultTheme: 'light',
                prefersDark: false,
            })
        ).toBe('dark');
        expect(
            resolveInitialTheme({
                stored: 'light',
                defaultTheme: 'dark',
                prefersDark: true,
            })
        ).toBe('light');
    });
});
