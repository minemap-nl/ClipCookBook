import { describe, expect, test } from 'bun:test';
import { resolveDefaultTheme, resolveInitialTheme, resolveShowThemeToggle } from './theme';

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

    test('explicit user choice in localStorage overrides defaultTheme when allowed', () => {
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

    test('resolveShowThemeToggle defaults to true and disables on falsy values', () => {
        expect(resolveShowThemeToggle(undefined)).toBe(true);
        expect(resolveShowThemeToggle('')).toBe(true);
        expect(resolveShowThemeToggle('true')).toBe(true);
        expect(resolveShowThemeToggle('1')).toBe(true);
        expect(resolveShowThemeToggle('false')).toBe(false);
        expect(resolveShowThemeToggle('FALSE')).toBe(false);
        expect(resolveShowThemeToggle('0')).toBe(false);
        expect(resolveShowThemeToggle('no')).toBe(false);
        expect(resolveShowThemeToggle('off')).toBe(false);
    });

    test('ignores stored localStorage theme when theme toggle is hidden (allowUserOverride=false)', () => {
        expect(
            resolveInitialTheme({
                stored: 'dark',
                defaultTheme: 'light',
                prefersDark: true,
                allowUserOverride: false,
            })
        ).toBe('light');
        expect(
            resolveInitialTheme({
                stored: 'light',
                defaultTheme: 'dark',
                prefersDark: false,
                allowUserOverride: false,
            })
        ).toBe('dark');
    });
});
