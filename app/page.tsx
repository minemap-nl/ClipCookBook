'use client';

import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import {
    IconCart,
    IconCheck,
    IconClipboard,
    IconClock,
    IconFilter,
    IconHeart,
    IconRefresh,
    IconTag,
    IconX,
} from '@/components/ui-icons';
import { SafeImg, SafeVideo } from '@/components/SafeMedia';
import { sanitizeRecipeForDisplay } from '@/lib/safe-url-client';
import {
    buildShoppingListEntries,
    filterAndSortRecipes,
    formatDurationLabel,
    formatShoppingListText,
    type ShoppingListEntry,
} from '@/lib/recipe-helpers';
import type { ImportJobItem, RecipeItem, RecipeSortMode } from '@/types/recipe';

export default function Home() {
    const { t, isNL } = useI18n();
    const [recipes, setRecipes] = useState<RecipeItem[]>([]);
    const [search, setSearch] = useState('');
    const [selectedTags, setSelectedTags] = useState<string[]>([]);
    const [favoritesOnly, setFavoritesOnly] = useState(false);
    const [sortBy, setSortBy] = useState<RecipeSortMode>('newest');
    const [loading, setLoading] = useState(true);

    const [selectionMode, setSelectionMode] = useState(false);
    const [selectedRecipes, setSelectedRecipes] = useState<Set<string>>(new Set());
    const [showShoppingList, setShowShoppingList] = useState(false);
    const [showPortionModal, setShowPortionModal] = useState(false);
    const [shoppingListPortions, setShoppingListPortions] = useState<Record<string, number>>({});
    const [shoppingEntries, setShoppingEntries] = useState<ShoppingListEntry[]>([]);
    const [checkedShoppingKeys, setCheckedShoppingKeys] = useState<Record<string, boolean>>({});
    const [showFilters, setShowFilters] = useState(false);
    const [toast, setToast] = useState('');

    // Queue State
    const [activeJobs, setActiveJobs] = useState<ImportJobItem[]>([]);
    const [retryJobs, setRetryJobs] = useState<ImportJobItem[]>([]);

    const showToast = (msg: string) => {
        setToast(msg);
        setTimeout(() => setToast(''), 2500);
    };

    useEffect(() => {
        const fetchJobs = async () => {
            try {
                const res = await fetch('/api/extract/status?limit=20', { credentials: 'include', cache: 'no-store' });
                if (res.ok) {
                    const data = (await res.json()) as { jobs?: ImportJobItem[] };
                    const all = data.jobs || [];
                    setActiveJobs(all.filter((j) => j.status === 'PROCESSING' || j.status === 'PENDING'));
                    setRetryJobs(all.filter((j) => j.status === 'RETRY_SCHEDULED'));
                }
            } catch (e) {
                console.error('Failed to fetch active jobs', e);
            }
        };

        void fetchJobs();
        const interval = setInterval(() => void fetchJobs(), 5000);
        return () => clearInterval(interval);
    }, []);

    useEffect(() => {
        fetch('/api/recept', { credentials: 'include' })
            .then((res) => {
                if (res.status === 401) {
                    window.location.reload();
                    return null;
                }
                return res.json() as Promise<RecipeItem[]>;
            })
            .then((data) => {
                if (!data) return;
                setRecipes(
                    Array.isArray(data)
                        ? data.map((item) => sanitizeRecipeForDisplay(item as unknown as Record<string, unknown>) as unknown as RecipeItem)
                        : []
                );
                setLoading(false);
            })
            .catch((e) => {
                console.error(e);
                setLoading(false);
            });
    }, []);

    // Escape closes open modals
    useEffect(() => {
        if (!showPortionModal && !showShoppingList) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setShowPortionModal(false);
                setShowShoppingList(false);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [showPortionModal, showShoppingList]);

    const filtered = useMemo(
        () => filterAndSortRecipes(recipes, { search, selectedTags, favoritesOnly, sortBy }),
        [recipes, search, selectedTags, favoritesOnly, sortBy]
    );

    const allUniqueTags = useMemo(
        () =>
            Array.from(
                new Set(recipes.flatMap((r) => (r.tags ? r.tags.split(',').map((tag) => tag.trim()) : [])))
            )
                .filter(Boolean)
                .sort(),
        [recipes]
    );

    const toggleTag = (tag: string) => {
        setSelectedTags((prev) => (prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]));
    };

    const toggleFavoriteOnCard = async (e: React.MouseEvent, recipe: RecipeItem) => {
        e.preventDefault();
        e.stopPropagation();
        const nextFav = !recipe.isFavorite;
        setRecipes((prev) => prev.map((r) => (r.id === recipe.id ? { ...r, isFavorite: nextFav } : r)));
        try {
            const res = await fetch(`/api/recept/${recipe.id}`, {
                method: 'PATCH',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ isFavorite: nextFav }),
            });
            if (!res.ok) throw new Error();
        } catch {
            // Revert optimistic toggle
            setRecipes((prev) => prev.map((r) => (r.id === recipe.id ? { ...r, isFavorite: !nextFav } : r)));
            showToast(isNL ? 'Kon favoriet niet opslaan' : 'Could not update favorite');
        }
    };

    const toggleSelectionMode = () => {
        setSelectionMode((prev) => !prev);
        setSelectedRecipes(new Set());
        setShoppingListPortions({});
    };

    const toggleRecipeSelection = (e: React.MouseEvent, id: string) => {
        if (!selectionMode) return;
        e.preventDefault();
        e.stopPropagation();
        setSelectedRecipes((prev) => {
            const next = new Set(prev);
            if (next.has(id)) {
                next.delete(id);
                setShoppingListPortions((p) => {
                    const nextPortions = { ...p };
                    delete nextPortions[id];
                    return nextPortions;
                });
            } else {
                next.add(id);
                const r = recipes.find((rec) => rec.id === id);
                setShoppingListPortions((p) => ({ ...p, [id]: r?.portions || 4 }));
            }
            return next;
        });
    };

    const generateShoppingList = () => {
        const selected = recipes.filter((r) => selectedRecipes.has(r.id));
        const entries = buildShoppingListEntries(selected, shoppingListPortions);
        setShoppingEntries(entries);
        setCheckedShoppingKeys({});
        setShowPortionModal(false);
        setShowShoppingList(true);
    };

    const uncheckedShoppingText = useMemo(() => {
        const remaining = shoppingEntries.filter((e) => !checkedShoppingKeys[e.key]);
        return formatShoppingListText(remaining, isNL);
    }, [shoppingEntries, checkedShoppingKeys, isNL]);

    const copyShoppingList = async () => {
        try {
            await navigator.clipboard.writeText(uncheckedShoppingText);
            showToast(t('copied'));
            setShowShoppingList(false);
            setSelectionMode(false);
            setSelectedRecipes(new Set());
            setShoppingListPortions({});
        } catch {
            showToast(isNL ? 'Kopiëren mislukt.' : 'Copy failed.');
        }
    };

    const shareShoppingList = async () => {
        if (!navigator.share) {
            await copyShoppingList();
            return;
        }
        try {
            await navigator.share({
                title: t('shoppingList'),
                text: uncheckedShoppingText,
            });
        } catch {
            // User cancelled share sheet
        }
    };

    return (
        <div>
            {toast && <div className="toast">{toast}</div>}

            <div style={{ marginBottom: '30px', textAlign: 'center' }}>
                <h1 style={{ fontSize: 'clamp(1.5rem, 7vw, 2.5rem)', marginBottom: '10px', whiteSpace: 'nowrap' }}>
                    {isNL ? 'Welkom in de Keuken' : 'Welcome to the Kitchen'}
                </h1>
                <p style={{ color: 'var(--text-secondary)' }}>
                    {isNL ? 'Vind eenvoudig al je bewaarde recepten terug.' : 'Easily find all your saved recipes.'}
                </p>
            </div>

            {activeJobs.length > 0 && (
                <div
                    style={{
                        marginBottom: '12px',
                        padding: '12px 20px',
                        backgroundColor: 'rgba(255, 90, 95, 0.08)',
                        border: '1px solid rgba(255, 90, 95, 0.3)',
                        borderRadius: '12px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '12px',
                        animation: 'fadeIn 0.3s ease-out',
                    }}
                >
                    <span
                        className="spinner"
                        style={{ width: '16px', height: '16px', borderWidth: '2px', borderTopColor: 'var(--primary-color)' }}
                    />
                    <span style={{ fontSize: '0.95rem', fontWeight: '500', color: 'var(--primary-color)' }}>
                        {activeJobs.length} {activeJobs.length === 1 ? t('recept') : t('recepten')}{' '}
                        {isNL ? 'aan het importeren op de achtergrond...' : 'importing in the background...'}
                    </span>
                    <Link
                        href="/toevoegen"
                        style={{ marginLeft: 'auto', fontSize: '0.85rem', color: 'var(--text-secondary)', textDecoration: 'underline' }}
                    >
                        {isNL ? 'Bekijk details' : 'View details'}
                    </Link>
                </div>
            )}

            {retryJobs.length > 0 &&
                (() => {
                    const authBlockedCount = retryJobs.filter((j) => j.errorCode === 'AUTH_REQUIRED').length;
                    return (
                        <div
                            style={{
                                marginBottom: '20px',
                                padding: '12px 20px',
                                backgroundColor: 'rgba(245, 184, 65, 0.14)',
                                border: '1px solid rgba(217, 146, 0, 0.45)',
                                borderRadius: '12px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '12px',
                                flexWrap: 'wrap',
                            }}
                        >
                            <span style={{ fontSize: '0.92rem', fontWeight: '500', color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                <IconRefresh size={16} />
                                {retryJobs.length}{' '}
                                {isNL
                                    ? retryJobs.length === 1
                                        ? 'import wacht op automatische herpoging'
                                        : 'imports wachten op automatische herpoging'
                                    : retryJobs.length === 1
                                      ? 'import queued for automatic retry'
                                      : 'imports queued for automatic retry'}
                                {authBlockedCount > 0 && (
                                    <>
                                        {' · '}
                                        <Link href="/cookies" style={{ textDecoration: 'underline', fontWeight: 600 }}>
                                            {isNL
                                                ? `${authBlockedCount} wacht op cookies (/cookies)`
                                                : `${authBlockedCount} waiting for cookies (/cookies)`}
                                        </Link>
                                    </>
                                )}
                            </span>
                            <Link href="/toevoegen" style={{ marginLeft: 'auto', fontSize: '0.85rem', textDecoration: 'underline' }}>
                                {isNL ? 'Wachtrij bekijken' : 'View queue'}
                            </Link>
                        </div>
                    );
                })()}

            <div style={{ marginBottom: '24px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div className="home-search-bar">
                    <input
                        type="text"
                        className="home-search-input"
                        placeholder={
                            isNL
                                ? 'Zoek op recept, ingrediënt, tag of notitie...'
                                : 'Search recipe, ingredient, tag, or note...'
                        }
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                    />
                    <div className="home-search-actions">
                        <button
                            type="button"
                            onClick={() => setFavoritesOnly((prev) => !prev)}
                            className={`btn home-search-btn ${favoritesOnly ? '' : 'btn-secondary'}`}
                            title={isNL ? 'Alleen favorieten' : 'Favorites only'}
                            aria-label={isNL ? 'Filter op favorieten' : 'Filter favorites'}
                            aria-pressed={favoritesOnly}
                        >
                            <IconHeart size={20} filled={favoritesOnly} style={{ flexShrink: 0 }} />
                            <span className="home-action-label">{isNL ? 'Favorieten' : 'Favorites'}</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setShowFilters(!showFilters)}
                            className={`btn home-search-btn ${selectedTags.length > 0 ? 'home-search-btn-badged' : ''} ${showFilters || selectedTags.length > 0 ? '' : 'btn-secondary'}`}
                            title={isNL ? 'Filters bekijken' : 'View filters'}
                            aria-label={isNL ? 'Filters bekijken' : 'View filters'}
                            aria-expanded={showFilters}
                        >
                            <IconFilter size={20} style={{ flexShrink: 0 }} />
                            <span className="home-action-label">{isNL ? 'Filters' : 'Filters'}</span>
                            {selectedTags.length > 0 && (
                                <span className="home-filter-badge">{selectedTags.length}</span>
                            )}
                        </button>
                        <button
                            type="button"
                            onClick={toggleSelectionMode}
                            className={`btn home-search-btn ${selectionMode ? '' : 'btn-secondary'}`}
                            title={t('generateList')}
                            aria-label={t('generateList')}
                            aria-pressed={selectionMode}
                        >
                            <IconCart size={20} style={{ flexShrink: 0 }} />
                            <span className="home-action-label">{isNL ? 'Lijst' : 'List'}</span>
                        </button>
                    </div>
                    {selectionMode && selectedRecipes.size > 0 && (
                        <button type="button" onClick={() => setShowPortionModal(true)} className="btn home-generate-btn">
                            {isNL ? 'Maak Lijst' : 'Generate List'} ({selectedRecipes.size})
                        </button>
                    )}
                </div>

                {/* Sort & Count bar */}
                {!loading && recipes.length > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                        <span>
                            {filtered.length} {filtered.length === 1 ? t('recept') : t('recepten')}
                            {(favoritesOnly || selectedTags.length > 0 || search.trim()) && ` (${isNL ? 'gefilterd' : 'filtered'})`}
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <label htmlFor="recipe-sort" style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                                {isNL ? 'Sorteren:' : 'Sort:'}
                            </label>
                            <select
                                id="recipe-sort"
                                value={sortBy}
                                onChange={(e) => setSortBy(e.target.value as RecipeSortMode)}
                                style={{ width: 'auto', padding: '6px 12px', fontSize: '0.88rem', borderRadius: '10px' }}
                            >
                                <option value="newest">{isNL ? 'Nieuwste eerst' : 'Newest first'}</option>
                                <option value="favorites">{isNL ? 'Favorieten eerst' : 'Favorites first'}</option>
                                <option value="least-recent">{isNL ? 'Lang niet gemaakt' : 'Least recently cooked'}</option>
                                <option value="title">{isNL ? 'Titel (A–Z)' : 'Title (A–Z)'}</option>
                            </select>
                        </div>
                    </div>
                )}

                {allUniqueTags.length > 0 && showFilters && (
                    <div
                        style={{
                            marginTop: '4px',
                            padding: '15px',
                            backgroundColor: 'var(--bg-card)',
                            borderRadius: 'var(--border-radius)',
                            border: '1px solid var(--border-color)',
                            boxShadow: 'var(--shadow-sm)',
                            animation: 'fadeIn 0.2s ease-out',
                        }}
                    >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px' }}>
                            <span style={{ fontSize: '1.05rem', fontWeight: '600', color: 'var(--text-primary)', display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                                <span style={{ color: 'var(--text-secondary)', display: 'flex', flexShrink: 0 }} aria-hidden>
                                    <IconTag size={20} />
                                </span>
                                {isNL ? 'Filter op categorie' : 'Filter by category'}
                            </span>
                            {selectedTags.length > 0 && (
                                <button
                                    type="button"
                                    onClick={() => setSelectedTags([])}
                                    style={{ background: 'none', border: 'none', color: 'var(--primary-color)', cursor: 'pointer', fontSize: '0.9rem', fontWeight: '600', padding: '4px 8px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                                >
                                    <IconX size={16} />
                                    {isNL ? 'Wis alle filters' : 'Clear all filters'}
                                </button>
                            )}
                        </div>
                        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                            {allUniqueTags.map((tag) => {
                                const isSelected = selectedTags.includes(tag);
                                return (
                                    <button
                                        type="button"
                                        key={tag}
                                        onClick={() => toggleTag(tag)}
                                        style={{
                                            padding: '8px 16px',
                                            borderRadius: '25px',
                                            fontSize: '0.95rem',
                                            fontWeight: '500',
                                            cursor: 'pointer',
                                            transition: 'all 0.2s ease',
                                            border: '2px solid',
                                            backgroundColor: isSelected ? 'var(--primary-color)' : 'transparent',
                                            color: isSelected ? 'white' : 'var(--text-secondary)',
                                            borderColor: isSelected ? 'var(--primary-color)' : 'var(--border-color)',
                                            boxShadow: isSelected ? '0 4px 12px rgba(255, 90, 95, 0.25)' : 'none',
                                        }}
                                    >
                                        {tag}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>

            {loading ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '20px' }}>
                    {Array.from({ length: 8 }).map((_, idx) => (
                        <div key={idx} className="card" style={{ padding: 0, overflow: 'hidden' }}>
                            <div className="skeleton" style={{ width: '100%', aspectRatio: '4/3', borderRadius: 0 }} />
                            <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                <div className="skeleton" style={{ height: '22px', width: '75%' }} />
                                <div className="skeleton" style={{ height: '14px', width: '50%' }} />
                                <div className="skeleton" style={{ height: '14px', width: '90%' }} />
                            </div>
                        </div>
                    ))}
                </div>
            ) : filtered.length === 0 ? (
                <div className="card" style={{ textAlign: 'center', padding: '40px' }}>
                    <h3 style={{ color: 'var(--text-secondary)' }}>{isNL ? 'Geen recepten gevonden' : 'No recipes found'}</h3>
                    <p>{isNL ? 'Probeer een ander trefwoord, of voeg een nieuw recept toe!' : 'Try a different keyword, or add a new recipe!'}</p>
                    <Link href="/toevoegen" className="btn" style={{ marginTop: '20px' }}>
                        {t('addNewRecipe')}
                    </Link>
                </div>
            ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '20px' }}>
                    {filtered.map((recipe, idx) => {
                        const isSelected = selectedRecipes.has(recipe.id);
                        const isLcpCandidate = idx < 2;
                        const durationLabel = formatDurationLabel(recipe.prepTimeMinutes, recipe.cookTimeMinutes, isNL);

                        const cardContent = (
                            <div
                                className="card"
                                style={{
                                    height: '100%',
                                    marginBottom: 0,
                                    display: 'flex',
                                    flexDirection: 'column',
                                    padding: 0,
                                    overflow: 'hidden',
                                    position: 'relative',
                                    border: selectionMode && isSelected ? '3px solid var(--primary-color)' : '1px solid var(--border-color)',
                                    transform: selectionMode && isSelected ? 'scale(0.98)' : 'scale(1)',
                                    transition: 'var(--transition)',
                                }}
                            >
                                {!selectionMode && (
                                    <button
                                        type="button"
                                        onClick={(e) => void toggleFavoriteOnCard(e, recipe)}
                                        aria-label={isNL ? 'Favoriet schakelen' : 'Toggle favorite'}
                                        aria-pressed={Boolean(recipe.isFavorite)}
                                        style={{
                                            position: 'absolute',
                                            top: '10px',
                                            right: '10px',
                                            zIndex: 5,
                                            width: '34px',
                                            height: '34px',
                                            borderRadius: '50%',
                                            border: 'none',
                                            backgroundColor: recipe.isFavorite ? 'var(--primary-color)' : 'rgba(0,0,0,0.45)',
                                            color: '#fff',
                                            fontSize: '1.05rem',
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            backdropFilter: 'blur(4px)',
                                        }}
                                    >
                                        <IconHeart size={17} filled={Boolean(recipe.isFavorite)} />
                                    </button>
                                )}

                                {recipe.thumbnailPath ? (
                                    <div style={{ width: '100%', aspectRatio: '4/3', overflow: 'hidden', backgroundColor: 'var(--bg-secondary)' }}>
                                        <SafeImg
                                            url={recipe.thumbnailPath}
                                            alt={recipe.title}
                                            style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center' }}
                                            loading={isLcpCandidate ? undefined : 'lazy'}
                                            fetchPriority={isLcpCandidate ? 'high' : undefined}
                                        />
                                    </div>
                                ) : recipe.videoPath ? (
                                    <div style={{ width: '100%', aspectRatio: '4/3', overflow: 'hidden', backgroundColor: 'var(--bg-secondary)' }}>
                                        <SafeVideo
                                            url={recipe.videoPath}
                                            style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: 'center' }}
                                            preload="metadata"
                                            muted
                                        />
                                    </div>
                                ) : null}

                                <div style={{ padding: '16px 18px', flex: 1, display: 'flex', flexDirection: 'column' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                                        <h2 style={{ fontSize: '1.25rem', marginBottom: '6px', lineHeight: '1.3', flex: 1 }}>
                                            {recipe.title}
                                        </h2>
                                        {selectionMode && (
                                            <div
                                                style={{
                                                    width: '28px',
                                                    height: '28px',
                                                    borderRadius: '50%',
                                                    border: `2px solid ${isSelected ? 'var(--primary-color)' : 'var(--border-color)'}`,
                                                    backgroundColor: isSelected ? 'var(--primary-color)' : 'var(--bg-card)',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    marginLeft: '10px',
                                                    flexShrink: 0,
                                                }}
                                            >
                                                {isSelected && <IconCheck size={14} style={{ color: '#fff' }} />}
                                            </div>
                                        )}
                                    </div>
                                    {recipe.tags && recipe.tags.split(',').length > 0 && (
                                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '10px' }}>
                                            {recipe.tags
                                                .split(',')
                                                .map((s) => s.trim())
                                                .filter(Boolean)
                                                .slice(0, 3)
                                                .map((tag, i) => (
                                                    <span
                                                        key={i}
                                                        style={{
                                                            backgroundColor: 'var(--bg-tag)',
                                                            color: 'var(--secondary-color)',
                                                            padding: '2px 8px',
                                                            borderRadius: '8px',
                                                            fontSize: '0.75rem',
                                                            fontWeight: '600',
                                                        }}
                                                    >
                                                        {tag}
                                                    </span>
                                                ))}
                                            {recipe.tags.split(',').filter((s) => s.trim()).length > 3 && (
                                                <span style={{ color: 'var(--text-light)', fontSize: '0.75rem', fontWeight: '600', padding: '2px 4px' }}>
                                                    +{recipe.tags.split(',').filter((s) => s.trim()).length - 3}
                                                </span>
                                            )}
                                        </div>
                                    )}
                                    {recipe.description && (
                                        <p
                                            style={{
                                                color: 'var(--text-secondary)',
                                                fontSize: '0.9rem',
                                                marginBottom: '10px',
                                                display: '-webkit-box',
                                                WebkitLineClamp: 2,
                                                WebkitBoxOrient: 'vertical',
                                                overflow: 'hidden',
                                            }}
                                        >
                                            {recipe.description}
                                        </p>
                                    )}
                                    <p
                                        style={{
                                            marginTop: 'auto',
                                            paddingTop: '4px',
                                            color: 'var(--text-secondary)',
                                            fontSize: '0.85rem',
                                            display: 'flex',
                                            alignItems: 'center',
                                            columnGap: '10px',
                                            rowGap: '4px',
                                            flexWrap: 'wrap',
                                        }}
                                    >
                                        <span>
                                            {isNL ? 'Voor' : 'For'} {recipe.portions} {isNL ? 'personen' : 'servings'} ·{' '}
                                            {recipe.ingredients?.length || 0} {t('ingredients').toLowerCase()}
                                        </span>
                                        {durationLabel && (
                                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' }}>
                                                <IconClock size={14} /> {durationLabel}
                                            </span>
                                        )}
                                    </p>
                                </div>
                            </div>
                        );

                        if (selectionMode) {
                            return (
                                <div key={recipe.id} onClick={(e) => toggleRecipeSelection(e, recipe.id)} style={{ cursor: 'pointer', display: 'block' }}>
                                    {cardContent}
                                </div>
                            );
                        }

                        return (
                            <Link href={`/recept/${recipe.id}`} key={recipe.id} style={{ display: 'block', textDecoration: 'none' }}>
                                {cardContent}
                            </Link>
                        );
                    })}
                </div>
            )}

            {showPortionModal &&
                typeof document !== 'undefined' &&
                createPortal(
                    <div
                        role="dialog"
                        aria-modal="true"
                        onClick={() => setShowPortionModal(false)}
                        style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 9999 }}
                    >
                        <div
                            className="card"
                            onClick={(e) => e.stopPropagation()}
                            style={{ width: '90%', maxWidth: '500px', maxHeight: '80vh', display: 'flex', flexDirection: 'column', overflowY: 'auto' }}
                        >
                            <h2 style={{ marginBottom: '15px' }}>{isNL ? 'Voor hoeveel personen?' : 'How many servings?'}</h2>
                            <p style={{ color: 'var(--text-secondary)', marginBottom: '20px' }}>
                                {isNL
                                    ? 'Pas indien nodig het aantal personen per recept aan voordat de lijst wordt gegenereerd.'
                                    : 'Adjust the number of servings per recipe before the list is generated.'}
                            </p>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: '15px', marginBottom: '25px' }}>
                                {recipes
                                    .filter((r) => selectedRecipes.has(r.id))
                                    .map((recipe) => (
                                        <div
                                            key={recipe.id}
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'space-between',
                                                padding: '10px',
                                                backgroundColor: 'var(--bg-secondary)',
                                                borderRadius: '8px',
                                            }}
                                        >
                                            <span style={{ fontWeight: '500', flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginRight: '10px' }}>
                                                {recipe.title}
                                            </span>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                                <button
                                                    type="button"
                                                    className="btn btn-secondary"
                                                    style={{ padding: '4px 10px' }}
                                                    onClick={() =>
                                                        setShoppingListPortions((p) => ({
                                                            ...p,
                                                            [recipe.id]: Math.max(1, (p[recipe.id] || recipe.portions || 4) - 1),
                                                        }))
                                                    }
                                                >
                                                    -
                                                </button>
                                                <span style={{ fontWeight: 'bold', width: '24px', textAlign: 'center' }}>
                                                    {shoppingListPortions[recipe.id] || recipe.portions || 4}
                                                </span>
                                                <button
                                                    type="button"
                                                    className="btn btn-secondary"
                                                    style={{ padding: '4px 10px' }}
                                                    onClick={() =>
                                                        setShoppingListPortions((p) => ({
                                                            ...p,
                                                            [recipe.id]: (p[recipe.id] || recipe.portions || 4) + 1,
                                                        }))
                                                    }
                                                >
                                                    +
                                                </button>
                                            </div>
                                        </div>
                                    ))}
                            </div>

                            <div style={{ display: 'flex', gap: '10px' }}>
                                <button type="button" className="btn" style={{ flex: 1 }} onClick={generateShoppingList}>
                                    {isNL ? 'Genereer' : 'Generate'}
                                </button>
                                <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={() => setShowPortionModal(false)}>
                                    {t('cancel')}
                                </button>
                            </div>
                        </div>
                    </div>,
                    document.body
                )}

            {showShoppingList &&
                typeof document !== 'undefined' &&
                createPortal(
                    <div
                        role="dialog"
                        aria-modal="true"
                        onClick={() => setShowShoppingList(false)}
                        style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 9999 }}
                    >
                        <div
                            className="card"
                            onClick={(e) => e.stopPropagation()}
                            style={{ width: '90%', maxWidth: '520px', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}
                        >
                            <h2 style={{ marginBottom: '6px' }}>{t('shoppingList')}</h2>
                            <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', marginBottom: '12px' }}>
                                {isNL
                                    ? 'Vink af wat je al in huis hebt — alleen de rest wordt gekopieerd of gedeeld.'
                                    : 'Check off items you already have — only unchecked items are copied or shared.'}
                            </p>
                            <div style={{ flex: 1, overflowY: 'auto', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '8px', maxHeight: '45vh' }}>
                                {shoppingEntries.map((entry) => {
                                    const checked = Boolean(checkedShoppingKeys[entry.key]);
                                    return (
                                        <div
                                            key={entry.key}
                                            onClick={() =>
                                                setCheckedShoppingKeys((prev) => ({
                                                    ...prev,
                                                    [entry.key]: !prev[entry.key],
                                                }))
                                            }
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '10px',
                                                padding: '8px 10px',
                                                borderBottom: '1px solid var(--border-color)',
                                                cursor: 'pointer',
                                                opacity: checked ? 0.5 : 1,
                                                textDecoration: checked ? 'line-through' : 'none',
                                            }}
                                        >
                                            <span
                                                style={{
                                                    width: '20px',
                                                    height: '20px',
                                                    borderRadius: '4px',
                                                    border: `2px solid ${checked ? 'var(--primary-color)' : 'var(--border-color)'}`,
                                                    backgroundColor: checked ? 'var(--primary-color)' : 'transparent',
                                                    color: '#fff',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    fontSize: '12px',
                                                    flexShrink: 0,
                                                }}
                                            >
                                                {checked ? '✓' : ''}
                                            </span>
                                            <span>{entry.label}</span>
                                        </div>
                                    );
                                })}
                            </div>
                            <div style={{ display: 'flex', gap: '10px', marginTop: '18px', flexWrap: 'wrap' }}>
                                <button
                                    type="button"
                                    className="btn"
                                    style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}
                                    onClick={() => void copyShoppingList()}
                                >
                                    <IconClipboard size={18} />
                                    {t('copyToClipboard')}
                                </button>
                                <button
                                    type="button"
                                    className="btn btn-secondary"
                                    style={{ flex: 1 }}
                                    onClick={() => void shareShoppingList()}
                                >
                                    {t('share')}
                                </button>
                                <button
                                    type="button"
                                    className="btn btn-secondary"
                                    onClick={() => {
                                        setShowShoppingList(false);
                                        setSelectionMode(false);
                                        setSelectedRecipes(new Set());
                                    }}
                                >
                                    {t('close')}
                                </button>
                            </div>
                        </div>
                    </div>,
                    document.body
                )}
        </div>
    );
}
