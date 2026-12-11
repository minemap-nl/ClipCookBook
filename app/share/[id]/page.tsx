'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import { IconClock, IconFlame, IconSmartphone } from '@/components/ui-icons';
import { sanitizeRecipeForDisplay } from '@/lib/safe-url-client';
import { SafeExternalLink } from '@/components/SafeMedia';
import MediaCarousel from '@/components/MediaCarousel';
import TimerBar, { useRecipeTimers } from '@/components/TimerBar';
import RecipeViewContent from '@/components/RecipeViewContent';
import { buildRecipeMediaList, formatDurationLabel } from '@/lib/recipe-helpers';
import type { RecipeItem } from '@/types/recipe';

export default function SharedRecipeDetail() {
    const { t, isNL } = useI18n();
    const params = useParams();
    const id = typeof params?.id === 'string' ? params.id : Array.isArray(params?.id) ? params.id[0] : '';

    const [recipe, setRecipe] = useState<RecipeItem | null>(null);
    const [loading, setLoading] = useState(true);
    const [errorMsg, setErrorMsg] = useState('');
    const [targetPortions, setTargetPortions] = useState(4);
    const [checkedItems, setCheckedItems] = useState<Record<number, boolean>>({});
    const [checkedSteps, setCheckedSteps] = useState<Record<number, boolean>>({});
    const [wakeLockEnabled, setWakeLockEnabled] = useState(false);
    const [wakeLockSentinel, setWakeLockSentinel] = useState<WakeLockSentinel | null>(null);
    const [toast, setToast] = useState('');

    const { activeTimers, now, startTimer, stopTimer } = useRecipeTimers();
    const showToast = (msg: string) => {
        setToast(msg);
        setTimeout(() => setToast(''), 2500);
    };

    const allMedia = useMemo(() => buildRecipeMediaList(recipe), [recipe]);

    useEffect(() => {
        if (!id) return;
        let cancelled = false;
        fetch(`/api/recept/${id}`, { credentials: 'include' })
            .then((r) => {
                if (!r.ok) throw new Error(isNL ? 'Oeps, niet gevonden' : 'Oops, not found');
                return r.json() as Promise<RecipeItem>;
            })
            .then((data) => {
                if (cancelled) return;
                const safe = sanitizeRecipeForDisplay(data as unknown as Record<string, unknown>) as unknown as RecipeItem;
                setRecipe(safe);
                setTargetPortions(safe.portions || 4);
                setLoading(false);
            })
            .catch((e: unknown) => {
                if (cancelled) return;
                setErrorMsg(e instanceof Error ? e.message : 'Error');
                setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [id, isNL]);

    const toggleWakeLock = async () => {
        if (!('wakeLock' in navigator) || !navigator.wakeLock) {
            showToast(isNL ? 'Kookmodus niet ondersteund door deze browser.' : 'Cook Mode not supported by this browser.');
            return;
        }
        try {
            if (wakeLockEnabled && wakeLockSentinel) {
                await wakeLockSentinel.release();
                setWakeLockSentinel(null);
                setWakeLockEnabled(false);
            } else {
                const sentinel = await navigator.wakeLock.request('screen');
                setWakeLockSentinel(sentinel);
                setWakeLockEnabled(true);
                sentinel.addEventListener('release', () => {
                    setWakeLockEnabled(false);
                    setWakeLockSentinel(null);
                });
            }
        } catch {
            showToast(isNL ? 'Kon kookmodus niet activeren.' : 'Could not activate cook mode.');
        }
    };

    if (loading) {
        return <div className="spinner" style={{ margin: '50px auto', borderTopColor: 'var(--primary-color)' }} />;
    }
    if (errorMsg || !recipe) {
        return (
            <div className="card" style={{ textAlign: 'center' }}>
                <h2>{errorMsg || t('recipeNotFound')}</h2>
                <Link href="/" className="btn">
                    {isNL ? 'Terug naar menu' : 'Back to menu'}
                </Link>
            </div>
        );
    }

    const durationLabel = formatDurationLabel(recipe.prepTimeMinutes, recipe.cookTimeMinutes, isNL);

    return (
        <div className="container-narrow" style={{ paddingBottom: '50px', margin: '0 auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                <Link href="/" style={{ fontWeight: '500' }}>
                    ← {isNL ? 'Terug naar overzicht' : 'Back to overview'}
                </Link>
                <button
                    type="button"
                    onClick={toggleWakeLock}
                    className={`btn ${wakeLockEnabled ? '' : 'btn-secondary'}`}
                    style={{ padding: '8px 10px', fontSize: '0.9rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                >
                    {wakeLockEnabled ? <IconFlame size={18} /> : <IconSmartphone size={18} />}
                    {wakeLockEnabled ? (isNL ? 'Scherm blijft aan' : 'Screen stays on') : isNL ? 'Kookmodus' : 'Cook mode'}
                </button>
            </div>

            {toast && <div className="toast">{toast}</div>}
            <TimerBar activeTimers={activeTimers} now={now} isNL={isNL} onStop={stopTimer} />

            <div className="card">
                <h1 style={{ fontSize: '2rem', marginBottom: '6px' }}>{recipe.title}</h1>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '15px' }}>
                    {durationLabel && (
                        <span
                            style={{
                                backgroundColor: 'var(--bg-secondary)',
                                color: 'var(--text-primary)',
                                padding: '4px 10px',
                                borderRadius: '12px',
                                fontSize: '0.85rem',
                                fontWeight: '600',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                            }}
                        >
                            <IconClock size={14} /> {durationLabel}
                        </span>
                    )}
                    {recipe.tags &&
                        recipe.tags
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean)
                            .map((tag, i) => (
                                <span
                                    key={i}
                                    style={{
                                        backgroundColor: 'var(--bg-secondary)',
                                        color: 'var(--secondary-color)',
                                        padding: '4px 10px',
                                        borderRadius: '12px',
                                        fontSize: '0.85rem',
                                        fontWeight: '500',
                                    }}
                                >
                                    #{tag}
                                </span>
                            ))}
                </div>
                {recipe.description && (
                    <p style={{ fontSize: '1.05rem', color: 'var(--text-secondary)', marginBottom: '16px', lineHeight: '1.6' }}>
                        {recipe.description}
                    </p>
                )}
                {recipe.originalUrl && (
                    <p style={{ color: 'var(--text-light)', marginBottom: '20px' }}>
                        <SafeExternalLink url={recipe.originalUrl} style={{ textDecoration: 'underline' }}>
                            {isNL ? 'Originele Bron' : 'Original Source'}
                        </SafeExternalLink>
                    </p>
                )}

                <MediaCarousel media={allMedia} title={recipe.title} />

                <RecipeViewContent
                    portions={recipe.portions || 4}
                    targetPortions={targetPortions}
                    onTargetPortionsChange={setTargetPortions}
                    ingredients={recipe.ingredients || []}
                    steps={recipe.steps || []}
                    checkedItems={checkedItems}
                    onToggleIngredient={(idx) => setCheckedItems((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                    checkedSteps={checkedSteps}
                    onToggleStep={(idx) => setCheckedSteps((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                    activeTimers={activeTimers}
                    now={now}
                    onStartTimer={startTimer}
                    onStopTimer={stopTimer}
                    isNL={isNL}
                    ingredientsLabel={t('ingredients')}
                />

                <div style={{ marginTop: '30px', borderTop: '1px solid var(--border-color)', paddingTop: '20px', textAlign: 'center' }}>
                    <p style={{ color: 'var(--text-light)', fontSize: '0.9rem' }}>
                        {isNL ? 'Gedeeld via' : 'Shared via'}{' '}
                        <strong>{process.env.NEXT_PUBLIC_APP_NAME || 'ClipCookBook'}</strong>
                    </p>
                </div>
            </div>
        </div>
    );
}
