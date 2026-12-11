'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import {
    IconCheck,
    IconClipboard,
    IconRefresh,
    IconTerminal,
    IconUpload,
} from '@/components/ui-icons';

type CookieStatus = {
    configured: boolean;
    path: string;
    exists: boolean;
    mtime: string | null;
    size: number | null;
    hasSessionId: boolean | null;
    authVia?: string;
};

type PowerShellTokenInfo = {
    command: string;
    scriptUrl: string;
    expiresAt: string;
    ttlSeconds: number;
};

export default function CookiesPage() {
    const { isNL } = useI18n();
    const [status, setStatus] = useState<CookieStatus | null>(null);
    const [psToken, setPsToken] = useState<PowerShellTokenInfo | null>(null);
    const [tokenBusy, setTokenBusy] = useState(false);
    const [copied, setCopied] = useState(false);
    const [paste, setPaste] = useState('');
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const lastSeenMtimeRef = useRef<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const originHint = (() => {
        if (psToken?.scriptUrl) {
            try {
                return new URL(psToken.scriptUrl).origin;
            } catch {
                // fallback
            }
        }
        return isNL ? 'https://jouw-app-url' : 'https://your-app-url';
    })();

    const loadStatus = useCallback(
        async (opts?: { detectExternalUpload?: boolean }) => {
            try {
                const res = await fetch('/api/admin/ytdlp-cookies', {
                    credentials: 'include',
                    cache: 'no-store',
                });
                if (!res.ok) {
                    setError(
                        isNL
                            ? 'Niet geautoriseerd of status ophalen mislukt.'
                            : 'Unauthorized or failed to load status.'
                    );
                    return null;
                }
                const data = (await res.json()) as CookieStatus;
                if (
                    opts?.detectExternalUpload &&
                    data.mtime &&
                    lastSeenMtimeRef.current !== null &&
                    data.mtime !== lastSeenMtimeRef.current
                ) {
                    setMessage(
                        isNL
                            ? 'Nieuwe Instagram-cookies ontvangen! Geblokkeerde imports worden automatisch opnieuw geprobeerd.'
                            : 'New Instagram cookies received! Blocked imports are automatically being retried.'
                    );
                    setPsToken(null);
                }
                lastSeenMtimeRef.current = data.mtime ?? '';
                setStatus(data);
                setError('');
                return data;
            } catch {
                setError(isNL ? 'Status ophalen mislukt.' : 'Failed to load status.');
                return null;
            }
        },
        [isNL]
    );

    const generatePowerShellCommand = useCallback(async () => {
        setTokenBusy(true);
        setCopied(false);
        try {
            const res = await fetch('/api/admin/ytdlp-cookies/token', {
                method: 'POST',
                credentials: 'include',
                cache: 'no-store',
            });
            if (!res.ok) {
                setPsToken(null);
                return;
            }
            const data = (await res.json()) as PowerShellTokenInfo;
            setPsToken(data);
        } catch {
            setPsToken(null);
        } finally {
            setTokenBusy(false);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            const loaded = await loadStatus();
            if (!cancelled && loaded) {
                await generatePowerShellCommand();
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [loadStatus, generatePowerShellCommand]);

    // Auto-poll status while a PowerShell command is active so the page updates as soon as upload succeeds
    useEffect(() => {
        if (!psToken) return;
        const expiresMs = new Date(psToken.expiresAt).getTime();
        const timer = setInterval(() => {
            if (Date.now() > expiresMs) {
                setPsToken(null);
                return;
            }
            void loadStatus({ detectExternalUpload: true });
        }, 5000);
        return () => clearInterval(timer);
    }, [psToken, loadStatus]);

    const copyCommand = async () => {
        if (!psToken?.command) return;
        try {
            await navigator.clipboard.writeText(psToken.command);
            setCopied(true);
            setTimeout(() => setCopied(false), 2500);
        } catch {
            // Fallback for non-HTTPS LAN origins where clipboard API may be restricted
            const ta = document.createElement('textarea');
            ta.value = psToken.command;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            setCopied(true);
            setTimeout(() => setCopied(false), 2500);
        }
    };

    const uploadText = async (cookies: string) => {
        setBusy(true);
        setMessage('');
        setError('');
        try {
            const res = await fetch('/api/admin/ytdlp-cookies', {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cookies }),
            });
            const data = await res.json();
            if (!res.ok) {
                setError(data.error || (isNL ? 'Upload mislukt' : 'Upload failed'));
                return;
            }
            setMessage(data.message || (isNL ? 'Cookies opgeslagen.' : 'Cookies saved.'));
            setPaste('');
            await loadStatus();
        } catch {
            setError(isNL ? 'Upload mislukt.' : 'Upload failed.');
        } finally {
            setBusy(false);
        }
    };

    const onFile = async (file: File | null) => {
        if (!file) return;
        const text = await file.text();
        await uploadText(text);
        if (fileInputRef.current) {
            fileInputRef.current.value = '';
        }
    };

    const expiryTimeLabel = psToken?.expiresAt
        ? new Date(psToken.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : null;

    return (
        <div style={{ maxWidth: 760, margin: '0 auto' }}>
            <div style={{ marginBottom: 16 }}>
                <Link href="/" className="btn btn-secondary" style={{ fontSize: '0.9rem' }}>
                    {isNL ? '← Terug' : '← Back'}
                </Link>
            </div>

            <h1 style={{ fontSize: '1.75rem', marginBottom: 6 }}>
                {isNL ? 'Instagram cookies' : 'Instagram cookies'}
            </h1>
            <p style={{ color: 'var(--text-secondary)', marginBottom: 24 }}>
                {isNL
                    ? 'Nodig voor videodownloads van Instagram. Zodra je verse cookies opslaat, worden geblokkeerde imports automatisch opnieuw gestart.'
                    : 'Required for Instagram video downloads. Once fresh cookies are saved, blocked imports automatically resume.'}
            </p>

            {message && (
                <div
                    role="status"
                    style={{
                        background: 'rgba(46, 125, 50, 0.12)',
                        color: 'var(--text-primary)',
                        border: '1px solid rgba(46, 125, 50, 0.35)',
                        borderRadius: 'var(--border-radius-sm)',
                        padding: '12px 16px',
                        marginBottom: 20,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        fontWeight: 500,
                    }}
                >
                    <IconCheck size={18} style={{ color: '#2E7D32', flexShrink: 0 }} />
                    <span>{message}</span>
                </div>
            )}

            {error && (
                <div
                    role="alert"
                    style={{
                        background: 'rgba(198, 40, 40, 0.1)',
                        color: '#C62828',
                        border: '1px solid rgba(198, 40, 40, 0.3)',
                        borderRadius: 'var(--border-radius-sm)',
                        padding: '12px 16px',
                        marginBottom: 20,
                    }}
                >
                    {error}
                </div>
            )}

            {/* Status card */}
            {status && (
                <div
                    style={{
                        background: 'var(--bg-card)',
                        borderRadius: 'var(--border-radius-sm)',
                        padding: 16,
                        marginBottom: 24,
                        border: '1px solid var(--border-color)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: 12,
                        flexWrap: 'wrap',
                    }}
                >
                    <div>
                        <div style={{ fontWeight: 600, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span
                                aria-hidden
                                style={{
                                    width: 10,
                                    height: 10,
                                    borderRadius: '50%',
                                    backgroundColor: status.exists && status.hasSessionId ? '#2E7D32' : '#D97706',
                                    display: 'inline-block',
                                }}
                            />
                            {status.exists
                                ? isNL
                                    ? 'Status: cookies aanwezig'
                                    : 'Status: cookies present'
                                : isNL
                                  ? 'Status: geen cookiesbestand'
                                  : 'Status: no cookies file'}
                        </div>
                        <div style={{ fontSize: '0.88rem', color: 'var(--text-secondary)', lineHeight: 1.65 }}>
                            <div>
                                <strong>{isNL ? 'Pad:' : 'Path:'}</strong> {status.path}
                            </div>
                            {status.mtime && (
                                <div>
                                    <strong>{isNL ? 'Laatst bijgewerkt:' : 'Last updated:'}</strong>{' '}
                                    {new Date(status.mtime).toLocaleString()}
                                </div>
                            )}
                            {status.hasSessionId != null && (
                                <div>
                                    <strong>sessionid:</strong>{' '}
                                    {status.hasSessionId
                                        ? isNL
                                            ? 'gevonden'
                                            : 'found'
                                        : isNL
                                          ? 'ontbreekt'
                                          : 'missing'}
                                </div>
                            )}
                        </div>
                    </div>
                    <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => void loadStatus()}
                        style={{ padding: '8px 12px', fontSize: '0.85rem', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    >
                        <IconRefresh size={15} />
                        {isNL ? 'Ververs' : 'Refresh'}
                    </button>
                </div>
            )}

            {/* Primary: 1-liner Windows PowerShell helper */}
            <section
                style={{
                    background: 'var(--bg-card)',
                    borderRadius: 'var(--border-radius)',
                    padding: 20,
                    marginBottom: 24,
                    border: '1px solid var(--border-color)',
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                    <IconTerminal size={20} style={{ color: 'var(--primary-color)', flexShrink: 0 }} />
                    <h2 style={{ fontSize: '1.15rem', margin: 0 }}>
                        {isNL
                            ? 'Snelste manier op Windows (1 commando, niets installeren)'
                            : 'Fastest way on Windows (1 command, zero installs)'}
                    </h2>
                </div>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.92rem', marginBottom: 14, lineHeight: 1.5 }}>
                    {isNL
                        ? 'Opent tijdelijk Edge of Chrome op de Instagram-inlogpagina. Zodra je inlogt worden de cookies automatisch geüpload en sluit het venster weer. Gebruikt een eenmalig, kortlevend token (bevat nooit je wachtwoord).'
                        : 'Opens a temporary Edge or Chrome window to the Instagram login page. As soon as you sign in, cookies are uploaded automatically and the window closes. Uses a single-use short-lived token (never contains your password).'}
                </p>

                {psToken ? (
                    <>
                        <pre
                            style={{
                                background: '#171717',
                                color: '#f3f4f6',
                                padding: '14px 16px',
                                borderRadius: 'var(--border-radius-sm)',
                                overflowX: 'auto',
                                fontSize: '0.82rem',
                                lineHeight: 1.5,
                                margin: '0 0 12px 0',
                                border: '1px solid rgba(255,255,255,0.08)',
                                userSelect: 'all',
                            }}
                        >
                            {psToken.command}
                        </pre>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
                            <button
                                type="button"
                                className="btn btn-primary"
                                onClick={() => void copyCommand()}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 16px', fontSize: '0.9rem' }}
                            >
                                {copied ? <IconCheck size={16} /> : <IconClipboard size={16} />}
                                {copied
                                    ? isNL
                                        ? 'Gekopieerd!'
                                        : 'Copied!'
                                    : isNL
                                      ? 'Kopieer PowerShell-commando'
                                      : 'Copy PowerShell command'}
                            </button>
                            <button
                                type="button"
                                className="btn btn-secondary"
                                disabled={tokenBusy}
                                onClick={() => void generatePowerShellCommand()}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '10px 14px', fontSize: '0.88rem' }}
                            >
                                <IconRefresh size={15} />
                                {isNL ? 'Nieuw commando' : 'New command'}
                            </button>
                            {expiryTimeLabel && (
                                <span style={{ fontSize: '0.82rem', color: 'var(--text-light)' }}>
                                    {isNL
                                        ? `Eenmalig geldig tot ${expiryTimeLabel}`
                                        : `Single-use, valid until ${expiryTimeLabel}`}
                                </span>
                            )}
                        </div>
                    </>
                ) : (
                    <div style={{ marginBottom: 14 }}>
                        <button
                            type="button"
                            className="btn btn-primary"
                            disabled={tokenBusy}
                            onClick={() => void generatePowerShellCommand()}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 16px', fontSize: '0.9rem' }}
                        >
                            <IconTerminal size={16} />
                            {tokenBusy
                                ? isNL
                                    ? 'Commando aanmaken…'
                                    : 'Generating command…'
                                : isNL
                                  ? 'Genereer PowerShell-commando'
                                  : 'Generate PowerShell command'}
                        </button>
                    </div>
                )}

                <ol
                    style={{
                        margin: 0,
                        paddingLeft: 20,
                        fontSize: '0.88rem',
                        color: 'var(--text-secondary)',
                        lineHeight: 1.7,
                    }}
                >
                    <li>
                        {isNL
                            ? 'Open PowerShell of Windows Terminal (Win + X → Terminal).'
                            : 'Open PowerShell or Windows Terminal (Win + X → Terminal).'}
                    </li>
                    <li>
                        {isNL
                            ? 'Plak het commando en druk op Enter.'
                            : 'Paste the command and press Enter.'}
                    </li>
                    <li>
                        {isNL
                            ? 'Log in op Instagram in het venster dat opent — de rest gebeurt automatisch.'
                            : 'Sign in to Instagram in the window that opens — everything else happens automatically.'}
                    </li>
                </ol>
            </section>

            {/* Manual upload / paste */}
            <section
                style={{
                    background: 'var(--bg-card)',
                    borderRadius: 'var(--border-radius)',
                    padding: 20,
                    marginBottom: 24,
                    border: '1px solid var(--border-color)',
                }}
            >
                <h2 style={{ fontSize: '1.1rem', marginTop: 0, marginBottom: 8 }}>
                    {isNL ? 'Handmatig uploaden of plakken' : 'Upload or paste manually'}
                </h2>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: 12 }}>
                    {isNL
                        ? 'Heb je al een Netscape cookies.txt (bijv. uit een browserextensie)? Upload het bestand of plak de inhoud hieronder.'
                        : 'Already have a Netscape cookies.txt (e.g. from a browser extension)? Upload the file or paste its contents below.'}
                </p>

                <input
                    ref={fileInputRef}
                    type="file"
                    accept=".txt,text/plain"
                    disabled={busy}
                    onChange={(e) => void onFile(e.target.files?.[0] || null)}
                    style={{ display: 'none' }}
                />
                <div style={{ marginBottom: 12 }}>
                    <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={busy}
                        onClick={() => fileInputRef.current?.click()}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '9px 14px', fontSize: '0.9rem' }}
                    >
                        <IconUpload size={16} />
                        {isNL ? 'Kies cookies.txt bestand' : 'Choose cookies.txt file'}
                    </button>
                </div>

                <textarea
                    value={paste}
                    onChange={(e) => setPaste(e.target.value)}
                    placeholder="# Netscape HTTP Cookie File"
                    rows={6}
                    style={{
                        width: '100%',
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                        fontSize: '0.8rem',
                        padding: 12,
                        borderRadius: 'var(--border-radius-sm)',
                        border: '1px solid var(--border-color)',
                        background: 'var(--bg-secondary)',
                        color: 'var(--text-primary)',
                        marginBottom: 12,
                    }}
                />
                <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || !paste.trim()}
                    onClick={() => void uploadText(paste)}
                >
                    {busy
                        ? isNL
                            ? 'Bezig…'
                            : 'Working…'
                        : isNL
                          ? 'Cookies opslaan'
                          : 'Save cookies'}
                </button>
            </section>

            {/* Collapsible macOS / Linux helper */}
            <details
                style={{
                    background: 'var(--bg-card)',
                    borderRadius: 'var(--border-radius-sm)',
                    padding: '14px 18px',
                    border: '1px solid var(--border-color)',
                }}
            >
                <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: '0.95rem' }}>
                    {isNL ? 'macOS / Linux (Playwright CLI-hulpmiddel)' : 'macOS / Linux (Playwright CLI helper)'}
                </summary>
                <div style={{ marginTop: 12 }}>
                    <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: 10 }}>
                        {isNL
                            ? 'Gebruik op macOS of Linux het lokale Playwright-script uit de repository:'
                            : 'On macOS or Linux, use the local Playwright script from the repository:'}
                    </p>
                    <pre
                        style={{
                            background: '#171717',
                            color: '#f3f4f6',
                            padding: 14,
                            borderRadius: 'var(--border-radius-sm)',
                            overflow: 'auto',
                            fontSize: '0.8rem',
                            lineHeight: 1.5,
                            margin: 0,
                        }}
                    >{`cd tools/instagram-cookies
bun install
bunx playwright install chromium
bun run refresh -- --url ${originHint} --password "${isNL ? 'JE_SITE_WACHTWOORD' : 'YOUR_SITE_PASSWORD'}"`}</pre>
                    <p style={{ color: 'var(--text-light)', fontSize: '0.84rem', marginTop: 10, marginBottom: 0 }}>
                        {isNL
                            ? 'Tip: gebruik bij voorkeur een apart Instagram-account. Sessies kunnen verlopen; draai het script opnieuw zodra je een alert krijgt.'
                            : 'Tip: prefer a dedicated Instagram account. Sessions may expire; re-run the helper whenever you receive an alert.'}
                    </p>
                </div>
            </details>
        </div>
    );
}
