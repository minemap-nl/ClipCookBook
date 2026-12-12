'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useI18n } from '@/lib/i18n';
import CoverPhotoSelector from '@/components/CoverPhotoSelector';
import FilmstripScrubber from '@/components/FilmstripScrubber';
import MediaCarousel from '@/components/MediaCarousel';
import TimerBar, { useRecipeTimers } from '@/components/TimerBar';
import RecipeViewContent from '@/components/RecipeViewContent';
import { IconCalendarCheck, IconClock, IconFlame, IconHeart, IconNote, IconSmartphone } from '@/components/ui-icons';
import { safeImageSrc, sanitizeRecipeForDisplay } from '@/lib/safe-url-client';
import { SafeExternalLink, SafeImg, SafeVideo } from '@/components/SafeMedia';
import { buildRecipeMediaList, formatDurationLabel, isVideoMediaUrl } from '@/lib/recipe-helpers';
import type { RecipeItem } from '@/types/recipe';

interface EditableIngredient {
    name: string;
    amount: string | number | null;
    unit: string;
}

interface EditableStep {
    description: string;
}

export default function ReceptDetail() {
    const { t, isNL } = useI18n();
    const params = useParams();
    const id = typeof params?.id === 'string' ? params.id : Array.isArray(params?.id) ? params.id[0] : '';
    const router = useRouter();

    const [recipe, setRecipe] = useState<RecipeItem | null>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [errorMsg, setErrorMsg] = useState('');
    const [targetPortions, setTargetPortions] = useState(4);
    const [checkedItems, setCheckedItems] = useState<Record<number, boolean>>({});
    const [checkedSteps, setCheckedSteps] = useState<Record<number, boolean>>({});
    const [wakeLockEnabled, setWakeLockEnabled] = useState(false);
    const [wakeLockSentinel, setWakeLockSentinel] = useState<WakeLockSentinel | null>(null);

    const { activeTimers, now, startTimer, stopTimer } = useRecipeTimers();

    // Edit Mode State
    const [editing, setEditing] = useState(false);
    const [editTitle, setEditTitle] = useState('');
    const [editDescription, setEditDescription] = useState('');
    const [editPortions, setEditPortions] = useState(4);
    const [editPrepMinutes, setEditPrepMinutes] = useState('');
    const [editCookMinutes, setEditCookMinutes] = useState('');
    const [editTags, setEditTags] = useState<string[]>([]);
    const [tagInput, setTagInput] = useState('');
    const [editIngredients, setEditIngredients] = useState<EditableIngredient[]>([]);
    const [editSteps, setEditSteps] = useState<EditableStep[]>([]);

    // Thumbnail & Media Editor State
    const [editThumbnail, setEditThumbnail] = useState<string | null>(null);
    const [sourceImage, setSourceImage] = useState<string | null>(null);
    const [uploadingThumbnail, setUploadingThumbnail] = useState(false);
    const [autoPickingThumbnail, setAutoPickingThumbnail] = useState(false);
    const [scrubbing, setScrubbing] = useState(false);
    const [choosingVideo, setChoosingVideo] = useState(false);
    const [editSuggestedThumbnails, setEditSuggestedThumbnails] = useState<string[]>([]);
    const [scrubbingVideoUrl, setScrubbingVideoUrl] = useState<string | null>(null);
    const videoRef = useRef<HTMLVideoElement>(null);

    const [editMedia, setEditMedia] = useState<string[]>([]);
    const [uploadingMedia, setUploadingMedia] = useState(false);
    const [dragOverMediaIdx, setDragOverMediaIdx] = useState<number | null>(null);
    const [dragMediaPosition, setDragMediaPosition] = useState<'left' | 'right' | null>(null);

    // Quick Cooking Notes State
    const [notesDraft, setNotesDraft] = useState('');
    const [savingNotes, setSavingNotes] = useState(false);

    // Email & Modal State
    const [emailOpen, setEmailOpen] = useState(false);
    const [emailAddress, setEmailAddress] = useState('');
    const [emailStatus, setEmailStatus] = useState('');

    const [modalOpen, setModalOpen] = useState(false);
    const [modalMessage, setModalMessage] = useState('');
    const [modalType, setModalType] = useState<'confirm' | 'info'>('info');
    const [modalCallback, setModalCallback] = useState<(() => void) | null>(null);
    const [toast, setToast] = useState('');

    const showToast = (msg: string) => {
        setToast(msg);
        setTimeout(() => setToast(''), 2500);
    };

    const showConfirm = (msg: string, onConfirm: () => void) => {
        setModalMessage(msg);
        setModalType('confirm');
        setModalCallback(() => onConfirm);
        setModalOpen(true);
    };

    const allMedia = useMemo(() => buildRecipeMediaList(recipe), [recipe]);

    useEffect(() => {
        if (!id) return;
        let cancelled = false;
        fetch(`/api/recept/${id}`, { credentials: 'include' })
            .then((r) => {
                if (r.status === 401) {
                    window.location.reload();
                    return null;
                }
                if (!r.ok) throw new Error(isNL ? 'Niet gevonden' : 'Not found');
                return r.json() as Promise<RecipeItem>;
            })
            .then((data) => {
                if (cancelled || !data) return;
                const safe = sanitizeRecipeForDisplay(data as unknown as Record<string, unknown>) as unknown as RecipeItem;
                setRecipe(safe);
                setTargetPortions(safe.portions || 4);
                setNotesDraft(safe.notes || '');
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

    // Escape closes confirm modal
    useEffect(() => {
        if (!modalOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setModalOpen(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [modalOpen]);

    const toggleWakeLock = async () => {
        if (!('wakeLock' in navigator) || !navigator.wakeLock) {
            showToast(isNL ? 'Je browser ondersteunt Kookmodus (Wake Lock) niet.' : 'Your browser does not support Cook Mode.');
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

    const patchQuickFields = async (patch: Partial<RecipeItem>, successToast?: string) => {
        if (!recipe) return;
        try {
            const res = await fetch(`/api/recept/${id}`, {
                method: 'PATCH',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(patch),
            });
            if (!res.ok) throw new Error('Update failed');
            const updated = (await res.json()) as RecipeItem;
            const safe = sanitizeRecipeForDisplay(updated as unknown as Record<string, unknown>) as unknown as RecipeItem;
            setRecipe(safe);
            if (typeof safe.notes === 'string') setNotesDraft(safe.notes);
            if (successToast) showToast(successToast);
        } catch {
            showToast(isNL ? 'Fout bij opslaan' : 'Error saving');
        }
    };

    const handleToggleFavorite = async () => {
        if (!recipe) return;
        const nextFav = !recipe.isFavorite;
        await patchQuickFields(
            { isFavorite: nextFav },
            nextFav ? (isNL ? 'Toegevoegd aan favorieten ♥' : 'Added to favorites ♥') : isNL ? 'Uit favorieten gehaald' : 'Removed from favorites'
        );
    };

    const handleMarkCookedToday = async () => {
        await patchQuickFields(
            { lastCookedAt: new Date().toISOString() },
            isNL ? 'Gemarkeerd als vandaag gekookt!' : 'Marked as cooked today!'
        );
    };

    const handleSaveNotes = async () => {
        setSavingNotes(true);
        await patchQuickFields({ notes: notesDraft.trim() || null }, isNL ? 'Notitie opgeslagen!' : 'Note saved!');
        setSavingNotes(false);
    };

    const startEditing = () => {
        if (!recipe) return;
        setEditTitle(recipe.title);
        setEditDescription(recipe.description || '');
        setEditPortions(recipe.portions || 4);
        setEditPrepMinutes(recipe.prepTimeMinutes != null ? String(recipe.prepTimeMinutes) : '');
        setEditCookMinutes(recipe.cookTimeMinutes != null ? String(recipe.cookTimeMinutes) : '');
        setEditTags(recipe.tags ? recipe.tags.split(',').map((tag) => tag.trim()).filter(Boolean) : []);
        setEditIngredients(
            recipe.ingredients?.map((i) => ({ name: i.name, amount: i.amount, unit: i.unit || '' })) || []
        );
        setEditSteps(recipe.steps?.map((s) => ({ description: s.description })) || []);
        setEditMedia(allMedia.map((u) => safeImageSrc(u)).filter(Boolean));
        setEditThumbnail(recipe.thumbnailPath || recipe.originalThumbnail || null);
        setSourceImage(recipe.originalThumbnail || recipe.thumbnailPath || null);
        setEditSuggestedThumbnails(
            recipe.suggestedThumbnails
                ? recipe.suggestedThumbnails
                      .split(',')
                      .map((s) => safeImageSrc(s.trim()))
                      .filter(Boolean)
                : []
        );
        setEditing(true);
    };

    const captureThumbnail = () => {
        if (!videoRef.current) return;
        const canvas = document.createElement('canvas');
        canvas.width = videoRef.current.videoWidth;
        canvas.height = videoRef.current.videoHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        setSourceImage(dataUrl);
        setEditThumbnail(dataUrl);
        setEditSuggestedThumbnails((prev) => [...prev.filter((u) => u !== dataUrl), dataUrl]);
        setScrubbing(false);
        setScrubbingVideoUrl(null);
    };

    const cancelEditing = () => {
        setEditing(false);
        setScrubbing(false);
        setChoosingVideo(false);
        setScrubbingVideoUrl(null);
    };

    const saveEditing = async () => {
        setSaving(true);
        try {
            const prepVal = editPrepMinutes.trim() ? parseInt(editPrepMinutes, 10) : null;
            const cookVal = editCookMinutes.trim() ? parseInt(editCookMinutes, 10) : null;
            const res = await fetch(`/api/recept/${id}`, {
                credentials: 'include',
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: editTitle,
                    description: editDescription,
                    portions: editPortions,
                    prepTimeMinutes: Number.isFinite(prepVal) ? prepVal : null,
                    cookTimeMinutes: Number.isFinite(cookVal) ? cookVal : null,
                    tags: editTags.join(','),
                    ingredients: editIngredients,
                    steps: editSteps,
                    editMedia,
                    thumbnailPath: editThumbnail,
                    suggestedThumbnails: editSuggestedThumbnails,
                }),
            });
            if (!res.ok) throw new Error(isNL ? 'Opslaan mislukt' : 'Save failed');
            const updated = (await res.json()) as RecipeItem;
            const safe = sanitizeRecipeForDisplay(updated as unknown as Record<string, unknown>) as unknown as RecipeItem;
            setRecipe(safe);
            setTargetPortions(safe.portions || 4);
            setEditing(false);
            showToast(isNL ? 'Recept opgeslagen!' : 'Recipe saved!');
        } catch {
            showToast(isNL ? 'Fout bij opslaan' : 'Error saving');
        }
        setSaving(false);
    };

    const addTag = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            const val = tagInput.trim().toLowerCase();
            if (val && !editTags.includes(val)) {
                setEditTags([...editTags, val]);
            }
            setTagInput('');
        }
    };

    const handleDelete = () => {
        showConfirm(
            isNL ? 'Weet je zeker dat je dit recept wil verwijderen?' : 'Are you sure you want to delete this recipe?',
            async () => {
                try {
                    const res = await fetch(`/api/recept/${id}`, { method: 'DELETE', credentials: 'include' });
                    if (!res.ok) throw new Error();
                    router.push('/');
                } catch {
                    showToast(isNL ? 'Kan niet verwijderen' : 'Cannot delete');
                }
            }
        );
    };

    const sendEmail = async (e: React.FormEvent) => {
        e.preventDefault();
        setEmailStatus(t('sending'));
        try {
            const res = await fetch('/api/email', {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ recipeId: id, targetEmail: emailAddress }),
            });
            if (res.ok) {
                setEmailStatus(isNL ? 'Verstuurd!' : 'Sent!');
                setTimeout(() => setEmailOpen(false), 2000);
            } else {
                const err = (await res.json()) as { error?: string };
                setEmailStatus((isNL ? 'Fout: ' : 'Error: ') + (err.error || (isNL ? 'Onbekend' : 'Unknown')));
            }
        } catch {
            setEmailStatus(isNL ? 'Netwerkfout' : 'Network error');
        }
    };

    const updateIngredient = (idx: number, field: keyof EditableIngredient, value: string) => {
        setEditIngredients((prev) => prev.map((item, i) => (i === idx ? { ...item, [field]: value } : item)));
    };

    if (loading) {
        return <div className="spinner" style={{ margin: '50px auto', borderTopColor: 'var(--primary-color)' }} />;
    }
    if (errorMsg || !recipe) {
        return (
            <div className="card" style={{ textAlign: 'center' }}>
                <h2>{errorMsg || t('recipeNotFound')}</h2>
                <Link href="/" className="btn">
                    {t('back')}
                </Link>
            </div>
        );
    }

    const inputStyle: React.CSSProperties = {
        padding: '8px 10px',
        fontSize: '0.95rem',
        borderRadius: '8px',
        border: '1px solid var(--border-color)',
        width: '100%',
    };
    const smallInputStyle: React.CSSProperties = { ...inputStyle, width: '70px', textAlign: 'center' };
    const durationLabel = formatDurationLabel(recipe.prepTimeMinutes, recipe.cookTimeMinutes, isNL);
    const lastCookedLabel = recipe.lastCookedAt
        ? new Date(recipe.lastCookedAt).toLocaleDateString(isNL ? 'nl-NL' : 'en-US', {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
          })
        : null;

    return (
        <div className="container-narrow" style={{ paddingBottom: '50px', margin: '0 auto' }}>
            <div className="recipe-top-bar">
                <Link href="/" style={{ fontWeight: '500', whiteSpace: 'nowrap' }}>
                    ← {isNL ? 'Terug naar overzicht' : 'Back to overview'}
                </Link>
                <div className="recipe-top-actions">
                    {!editing && (
                        <>
                            <button
                                type="button"
                                onClick={handleToggleFavorite}
                                className={`btn recipe-fav-btn ${recipe.isFavorite ? '' : 'btn-secondary'}`}
                                aria-label={isNL ? 'Favoriet schakelen' : 'Toggle favorite'}
                                aria-pressed={Boolean(recipe.isFavorite)}
                            >
                                <IconHeart size={18} filled={Boolean(recipe.isFavorite)} />
                            </button>
                            <button
                                type="button"
                                onClick={handleMarkCookedToday}
                                className="btn btn-secondary recipe-action-pill"
                                title={lastCookedLabel ? `${isNL ? 'Laatst gekookt:' : 'Last cooked:'} ${lastCookedLabel}` : undefined}
                            >
                                <IconCalendarCheck size={16} style={{ flexShrink: 0 }} />
                                <span>{isNL ? 'Vandaag gekookt' : 'Cooked today'}</span>
                            </button>
                        </>
                    )}
                    <button
                        type="button"
                        onClick={toggleWakeLock}
                        className={`btn recipe-action-pill ${wakeLockEnabled ? '' : 'btn-secondary'}`}
                    >
                        {wakeLockEnabled ? (
                            <IconFlame size={16} style={{ flexShrink: 0 }} />
                        ) : (
                            <IconSmartphone size={16} style={{ flexShrink: 0 }} />
                        )}
                        <span>
                            {wakeLockEnabled ? (isNL ? 'Scherm aan' : 'Screen on') : isNL ? 'Kookmodus' : 'Cook mode'}
                        </span>
                    </button>
                </div>
            </div>

            {toast && <div className="toast">{toast}</div>}
            <TimerBar activeTimers={activeTimers} now={now} isNL={isNL} onStop={stopTimer} />

            <div className="card">
                {/* Titel, Tags & Beschrijving */}
                {editing ? (
                    <>
                        <input
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            style={{ ...inputStyle, fontSize: '1.6rem', fontWeight: '600', marginBottom: '10px' }}
                        />
                        <textarea
                            value={editDescription}
                            onChange={(e) => setEditDescription(e.target.value)}
                            placeholder={isNL ? 'Korte beschrijving...' : 'Short description...'}
                            style={{ ...inputStyle, marginBottom: '10px', resize: 'vertical' }}
                        />

                        <div style={{ display: 'flex', gap: '12px', marginBottom: '15px', flexWrap: 'wrap' }}>
                            <div style={{ flex: '1 1 140px' }}>
                                <label style={{ fontSize: '0.85rem' }}>{isNL ? 'Voorbereidingstijd (min)' : 'Prep time (min)'}</label>
                                <input
                                    type="number"
                                    min={0}
                                    value={editPrepMinutes}
                                    onChange={(e) => setEditPrepMinutes(e.target.value)}
                                    placeholder="15"
                                    style={inputStyle}
                                />
                            </div>
                            <div style={{ flex: '1 1 140px' }}>
                                <label style={{ fontSize: '0.85rem' }}>{isNL ? 'Kook-/baktijd (min)' : 'Cook time (min)'}</label>
                                <input
                                    type="number"
                                    min={0}
                                    value={editCookMinutes}
                                    onChange={(e) => setEditCookMinutes(e.target.value)}
                                    placeholder="25"
                                    style={inputStyle}
                                />
                            </div>
                        </div>

                        <div style={{ marginBottom: '20px' }}>
                            <label style={{ fontWeight: 'bold', display: 'block', marginBottom: '5px' }}>
                                {isNL ? 'Tags (Druk op Enter)' : 'Tags (Press Enter)'}
                            </label>
                            <div style={{ ...inputStyle, display: 'flex', flexWrap: 'wrap', gap: '8px', padding: '8px' }}>
                                {editTags.map((tag) => (
                                    <span
                                        key={tag}
                                        style={{
                                            backgroundColor: 'var(--primary-color)',
                                            color: 'white',
                                            padding: '4px 10px',
                                            borderRadius: '15px',
                                            fontSize: '0.85rem',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '6px',
                                        }}
                                    >
                                        #{tag}
                                        <button
                                            type="button"
                                            onClick={() => setEditTags(editTags.filter((x) => x !== tag))}
                                            style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.8)', cursor: 'pointer', padding: 0, fontSize: '1rem', lineHeight: '1' }}
                                        >
                                            ✕
                                        </button>
                                    </span>
                                ))}
                                <input
                                    type="text"
                                    value={tagInput}
                                    onChange={(e) => setTagInput(e.target.value)}
                                    onKeyDown={addTag}
                                    placeholder={isNL ? 'Typ tag...' : 'Type tag...'}
                                    style={{ border: 'none', outline: 'none', flex: 1, minWidth: '100px', padding: '4px', background: 'transparent' }}
                                />
                            </div>
                        </div>
                    </>
                ) : (
                    <>
                        <h1 style={{ fontSize: '2rem', marginBottom: '6px' }}>{recipe.title}</h1>
                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '15px' }}>
                            {durationLabel && (
                                <span style={{ backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)', padding: '4px 10px', borderRadius: '12px', fontSize: '0.85rem', fontWeight: '600', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                                    <IconClock size={14} /> {durationLabel}
                                </span>
                            )}
                            {lastCookedLabel && (
                                <span style={{ backgroundColor: 'var(--bg-secondary)', color: 'var(--text-secondary)', padding: '4px 10px', borderRadius: '12px', fontSize: '0.82rem', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                                    <IconCalendarCheck size={14} /> {isNL ? 'Laatst gemaakt:' : 'Last cooked:'} {lastCookedLabel}
                                </span>
                            )}
                            {recipe.tags &&
                                recipe.tags
                                    .split(',')
                                    .map((s) => s.trim())
                                    .filter(Boolean)
                                    .map((tag, i) => (
                                        <span key={i} style={{ backgroundColor: 'var(--bg-tag)', color: 'var(--secondary-color)', padding: '4px 10px', borderRadius: '12px', fontSize: '0.85rem', fontWeight: '500' }}>
                                            #{tag}
                                        </span>
                                    ))}
                        </div>
                        {recipe.description && (
                            <p style={{ fontSize: '1.1rem', color: 'var(--text-secondary)', marginBottom: '20px', lineHeight: '1.6' }}>
                                {recipe.description}
                            </p>
                        )}
                    </>
                )}

                {recipe.originalUrl && (
                    <p style={{ color: 'var(--text-light)', marginBottom: '20px' }}>
                        <SafeExternalLink url={recipe.originalUrl} style={{ textDecoration: 'underline' }}>
                            {isNL ? 'Originele Bron' : 'Original Source'}
                        </SafeExternalLink>
                    </p>
                )}

                {/* OMSLAGFOTO EDITOR */}
                {editing && (
                    <div style={{ marginTop: '15px', marginBottom: '30px', padding: '15px', backgroundColor: 'var(--bg-secondary)', borderRadius: 'var(--border-radius)' }}>
                        <h3 style={{ marginBottom: '10px', fontSize: '1.1rem' }}>
                            {isNL ? 'Omslagfoto (Hoofdafbeelding)' : 'Cover Photo (Main Image)'}
                        </h3>
                        <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: '15px' }}>
                            {isNL
                                ? 'Kies de foto die wordt getoond op de startpagina. Je kan een afbeelding uploaden of uit je media selecteren.'
                                : 'Choose the photo shown on the home page. You can upload an image or select from your media.'}
                        </p>

                        <div style={{ display: 'flex', gap: '15px', alignItems: 'flex-start', flexWrap: 'wrap' }}>
                            <div style={{ width: '100%', maxWidth: '400px', flexShrink: 0, position: 'relative' }}>
                                {sourceImage ? (
                                    <CoverPhotoSelector imageUrl={sourceImage} onCrop={(dataUrl: string) => setEditThumbnail(dataUrl)} />
                                ) : (
                                    <div style={{ width: '100%', aspectRatio: '4/3', display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: 'var(--border-color)', borderRadius: '8px', color: 'var(--text-light)', fontSize: '0.8rem', textAlign: 'center', padding: '10px' }}>
                                        {isNL ? 'Geen Omslagfoto' : 'No Cover Photo'}
                                    </div>
                                )}
                            </div>

                            <div style={{ flex: '1 1 200px', display: 'flex', flexDirection: 'column', gap: '10px', minWidth: 0 }}>
                                <label className="btn" style={{ cursor: 'pointer', textAlign: 'center', padding: '8px', fontSize: '0.9rem', backgroundColor: 'var(--primary-color)', color: 'white' }}>
                                    {uploadingThumbnail ? (isNL ? 'Uploaden...' : 'Uploading...') : isNL ? 'Upload Nieuwe Omslagfoto' : 'Upload New Cover Photo'}
                                    <input
                                        type="file"
                                        accept="image/*"
                                        style={{ display: 'none' }}
                                        onChange={async (e) => {
                                            if (!e.target.files || e.target.files.length === 0) return;
                                            setUploadingThumbnail(true);
                                            const formData = new FormData();
                                            formData.append('file', e.target.files[0]);
                                            try {
                                                const r = await fetch('/api/upload/media', { method: 'POST', credentials: 'include', body: formData });
                                                if (r.ok) {
                                                    const res = (await r.json()) as { success?: boolean; urls?: string[] };
                                                    if (res.success && res.urls && res.urls.length > 0) {
                                                        setSourceImage(res.urls[0]);
                                                        setEditThumbnail(res.urls[0]);
                                                    }
                                                }
                                            } finally {
                                                setUploadingThumbnail(false);
                                            }
                                        }}
                                    />
                                </label>

                                {(recipe.videoPath || recipe.originalThumbnail) && (
                                    <button
                                        type="button"
                                        className="btn btn-secondary"
                                        disabled={autoPickingThumbnail}
                                        style={{ padding: '8px 12px', fontSize: '0.88rem' }}
                                        onClick={async () => {
                                            setAutoPickingThumbnail(true);
                                            try {
                                                const r = await fetch(`/api/recept/${id}/thumbnail/auto`, {
                                                    method: 'POST',
                                                    credentials: 'include',
                                                });
                                                const data = (await r.json()) as {
                                                    success?: boolean;
                                                    thumbnailPath?: string;
                                                    suggestedThumbnails?: string[];
                                                    error?: string;
                                                };
                                                if (!r.ok || !data.thumbnailPath) {
                                                    showToast(
                                                        data.error ||
                                                            (isNL ? 'Kon geen AI-omslagfoto kiezen' : 'Could not auto-pick cover photo')
                                                    );
                                                    return;
                                                }
                                                setSourceImage(data.thumbnailPath);
                                                setEditThumbnail(data.thumbnailPath);
                                                if (Array.isArray(data.suggestedThumbnails)) {
                                                    setEditSuggestedThumbnails(data.suggestedThumbnails);
                                                }
                                                setRecipe((prev) =>
                                                    prev
                                                        ? {
                                                              ...prev,
                                                              thumbnailPath: data.thumbnailPath!,
                                                              suggestedThumbnails:
                                                                  data.suggestedThumbnails?.join(',') ?? prev.suggestedThumbnails,
                                                          }
                                                        : prev
                                                );
                                                showToast(
                                                    isNL
                                                        ? 'Nieuwe AI-omslagfoto gekozen!'
                                                        : 'New AI cover photo selected!'
                                                );
                                            } catch {
                                                showToast(isNL ? 'Fout bij AI-omslagfoto' : 'AI cover photo error');
                                            } finally {
                                                setAutoPickingThumbnail(false);
                                            }
                                        }}
                                    >
                                        {autoPickingThumbnail
                                            ? isNL
                                                ? 'AI kiest beste frame...'
                                                : 'AI picking best frame...'
                                            : isNL
                                              ? 'AI beste omslagfoto kiezen'
                                              : 'Auto-pick best cover (AI)'}
                                    </button>
                                )}

                                {(editMedia.some((u) => !isVideoMediaUrl(u)) || recipe.originalThumbnail || editSuggestedThumbnails.length > 0) && (
                                    <div style={{ marginTop: '5px' }}>
                                        <div style={{ fontSize: '0.85rem', marginBottom: '5px', fontWeight: 'bold' }}>
                                            {isNL ? 'Kies uit suggesties en media:' : 'Choose from suggestions and media:'}
                                        </div>
                                        <div style={{ display: 'flex', gap: '15px', overflowX: 'auto', paddingBottom: '10px' }}>
                                            {recipe.originalThumbnail && (
                                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
                                                    <SafeImg
                                                        url={recipe.originalThumbnail}
                                                        alt="Originele omslagfoto"
                                                        onClick={() => {
                                                            setSourceImage(recipe.originalThumbnail);
                                                            setEditThumbnail(recipe.originalThumbnail);
                                                        }}
                                                        style={{
                                                            width: '50px',
                                                            height: '50px',
                                                            objectFit: 'cover',
                                                            borderRadius: '4px',
                                                            cursor: 'pointer',
                                                            border: sourceImage === recipe.originalThumbnail ? '3px solid var(--primary-color)' : '1px solid var(--border-color)',
                                                        }}
                                                    />
                                                    <span style={{ fontSize: '0.65rem', color: 'var(--text-secondary)' }}>{isNL ? 'Origineel' : 'Original'}</span>
                                                </div>
                                            )}

                                            {editSuggestedThumbnails.map((url, idx) => (
                                                <div key={`sug-${idx}`} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', position: 'relative' }}>
                                                    <SafeImg
                                                        url={url}
                                                        alt={`Suggestie ${idx + 1}`}
                                                        onClick={() => {
                                                            setSourceImage(url);
                                                            setEditThumbnail(url);
                                                        }}
                                                        style={{
                                                            width: '50px',
                                                            height: '50px',
                                                            objectFit: 'cover',
                                                            borderRadius: '4px',
                                                            cursor: 'pointer',
                                                            border: sourceImage === url ? '3px solid var(--primary-color)' : '1px solid var(--border-color)',
                                                        }}
                                                    />
                                                    {(url.includes('ai-cover-') || url.includes('cover-v2-')) && (
                                                        <span style={{ position: 'absolute', left: '6px', top: '-4px', backgroundColor: 'rgba(0,0,0,0.65)', color: 'white', fontSize: '0.6rem', padding: '2px 6px', borderRadius: '999px', fontWeight: 700 }}>
                                                            AI
                                                        </span>
                                                    )}
                                                    <button
                                                        type="button"
                                                        aria-label="Verwijder suggestie"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setEditSuggestedThumbnails((prev) => prev.filter((_, i) => i !== idx));
                                                        }}
                                                        style={{ position: 'absolute', top: '-5px', right: '-5px', backgroundColor: '#ff4444', color: 'white', border: 'none', borderRadius: '50%', width: '20px', height: '20px', fontSize: '12px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10 }}
                                                    >
                                                        ✕
                                                    </button>
                                                    <span style={{ fontSize: '0.65rem', color: 'var(--text-secondary)' }}>
                                                        {isNL ? `Suggestie ${idx + 1}` : `Suggestion ${idx + 1}`}
                                                    </span>
                                                </div>
                                            ))}

                                            {editMedia
                                                .filter((u) => !isVideoMediaUrl(u) && u !== recipe.originalThumbnail && !editSuggestedThumbnails.includes(u))
                                                .map((url, idx) => (
                                                    <div key={`med-${idx}`} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
                                                        <SafeImg
                                                            url={url}
                                                            alt={`Media ${idx + 1}`}
                                                            onClick={() => {
                                                                setSourceImage(url);
                                                                setEditThumbnail(url);
                                                            }}
                                                            style={{
                                                                width: '50px',
                                                                height: '50px',
                                                                objectFit: 'cover',
                                                                borderRadius: '4px',
                                                                cursor: 'pointer',
                                                                border: sourceImage === url ? '3px solid var(--primary-color)' : '1px solid var(--border-color)',
                                                            }}
                                                        />
                                                        <span style={{ fontSize: '0.65rem', color: 'var(--text-secondary)' }}>Media</span>
                                                    </div>
                                                ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>

                        {editMedia.some(isVideoMediaUrl) && !scrubbing && !choosingVideo && (
                            <button
                                type="button"
                                onClick={() => {
                                    const vids = editMedia.filter(isVideoMediaUrl);
                                    if (vids.length === 1) {
                                        setScrubbingVideoUrl(vids[0]);
                                        setScrubbing(true);
                                    } else if (vids.length > 1) {
                                        setChoosingVideo(true);
                                    }
                                }}
                                style={{ marginTop: '15px', width: '100%', padding: '10px', backgroundColor: 'var(--bg-card)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', borderRadius: 'var(--border-radius-sm)', fontWeight: '500', cursor: 'pointer' }}
                            >
                                {isNL ? 'Extraheer foto uit de video als Omslagfoto' : 'Extract frame from video as cover photo'}
                            </button>
                        )}

                        {choosingVideo && (
                            <div style={{ marginTop: '15px', padding: '15px', backgroundColor: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: '8px' }}>
                                <div style={{ fontSize: '0.9rem', marginBottom: '10px', fontWeight: 'bold' }}>
                                    {isNL ? 'Kies de video waaruit je de cover foto wilt halen:' : 'Choose the video to extract the cover photo from:'}
                                </div>
                                <div style={{ display: 'flex', gap: '8px', overflowX: 'auto' }}>
                                    {editMedia.filter(isVideoMediaUrl).map((vUrl, idx) => (
                                        <SafeVideo
                                            key={idx}
                                            url={vUrl}
                                            previewHack
                                            onClick={() => {
                                                setScrubbingVideoUrl(vUrl);
                                                setChoosingVideo(false);
                                                setScrubbing(true);
                                            }}
                                            style={{ width: '80px', height: '80px', objectFit: 'cover', borderRadius: '4px', cursor: 'pointer', border: '1px solid var(--border-color)' }}
                                            muted
                                            preload="metadata"
                                        />
                                    ))}
                                </div>
                                <button type="button" onClick={() => setChoosingVideo(false)} className="btn btn-secondary" style={{ marginTop: '10px', padding: '5px 10px', fontSize: '0.8rem' }}>
                                    {t('cancel')}
                                </button>
                            </div>
                        )}

                        {scrubbing && scrubbingVideoUrl && (
                            <div style={{ marginTop: '15px' }}>
                                <div style={{ marginBottom: '15px', borderRadius: '8px', overflow: 'hidden', backgroundColor: '#000', display: 'flex', justifyContent: 'center' }}>
                                    <SafeVideo ref={videoRef} url={scrubbingVideoUrl} previewHack style={{ maxWidth: '100%', maxHeight: '400px' }} crossOrigin="anonymous" preload="auto" playsInline />
                                </div>
                                <FilmstripScrubber
                                    videoRef={videoRef}
                                    onCapture={captureThumbnail}
                                    onCancel={() => {
                                        setScrubbing(false);
                                        setScrubbingVideoUrl(null);
                                    }}
                                />
                            </div>
                        )}
                    </div>
                )}

                {/* MEDIA VIEWER / EDITOR */}
                {editing ? (
                    <div style={{ marginTop: '15px', marginBottom: '30px', padding: '15px', backgroundColor: 'var(--bg-secondary)', borderRadius: 'var(--border-radius)' }}>
                        <h3 style={{ marginBottom: '10px', fontSize: '1.1rem' }}>
                            {isNL ? "Recept Media (Foto's & Video's)" : 'Recipe Media (Photos & Videos)'}
                        </h3>
                        {uploadingMedia && <div style={{ marginBottom: '10px', color: 'var(--primary-color)' }}>{isNL ? 'Media uploaden...' : 'Uploading media...'}</div>}

                        <div
                            style={{ display: 'flex', gap: '10px', overflowX: 'auto', paddingBottom: '10px' }}
                            onDragLeave={(e) => {
                                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                                    setDragOverMediaIdx(null);
                                    setDragMediaPosition(null);
                                }
                            }}
                            onDrop={() => {
                                setDragOverMediaIdx(null);
                                setDragMediaPosition(null);
                            }}
                        >
                            <label style={{ flexShrink: 0, width: '100px', cursor: 'pointer', border: '2px dashed var(--border-color)', borderRadius: '8px', overflow: 'hidden', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', backgroundColor: 'var(--bg-card)' }}>
                                <span style={{ fontSize: '1.5rem', marginBottom: '5px' }}>+</span>
                                <span style={{ fontSize: '0.7rem', textAlign: 'center' }}>{t('add')}</span>
                                <input
                                    type="file"
                                    multiple
                                    accept="image/*,video/*"
                                    style={{ display: 'none' }}
                                    onChange={async (e) => {
                                        if (!e.target.files || e.target.files.length === 0) return;
                                        setUploadingMedia(true);
                                        const formData = new FormData();
                                        Array.from(e.target.files).forEach((f) => formData.append('file', f));
                                        try {
                                            const r = await fetch('/api/upload/media', { method: 'POST', credentials: 'include', body: formData });
                                            if (r.ok) {
                                                const res = (await r.json()) as { success?: boolean; urls?: string[] };
                                                if (res.success && res.urls) setEditMedia((prev) => [...prev, ...res.urls!]);
                                            }
                                        } finally {
                                            setUploadingMedia(false);
                                        }
                                    }}
                                />
                            </label>

                            {editMedia.map((url, idx) => {
                                const isVid = isVideoMediaUrl(url);
                                return (
                                    <div
                                        key={`${url}-${idx}`}
                                        draggable
                                        onDragStart={(e) => {
                                            e.dataTransfer.setData('text/plain', idx.toString());
                                            e.dataTransfer.effectAllowed = 'move';
                                        }}
                                        onDragOver={(e) => {
                                            e.preventDefault();
                                            const rect = e.currentTarget.getBoundingClientRect();
                                            const position = e.clientX - rect.left < rect.width / 2 ? 'left' : 'right';
                                            if (dragOverMediaIdx !== idx || dragMediaPosition !== position) {
                                                setDragOverMediaIdx(idx);
                                                setDragMediaPosition(position);
                                            }
                                        }}
                                        onDrop={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            const fromIdxStr = e.dataTransfer.getData('text/plain');
                                            if (!fromIdxStr) return;
                                            const fromIdx = parseInt(fromIdxStr, 10);
                                            const finalPosition = dragMediaPosition;
                                            setDragOverMediaIdx(null);
                                            setDragMediaPosition(null);
                                            if (fromIdx === idx) return;
                                            setEditMedia((prev) => {
                                                const arr = [...prev];
                                                const item = arr.splice(fromIdx, 1)[0];
                                                let targetIdx = idx;
                                                if (fromIdx < idx) targetIdx -= 1;
                                                if (finalPosition === 'right') targetIdx += 1;
                                                arr.splice(targetIdx, 0, item);
                                                return arr;
                                            });
                                        }}
                                        style={{
                                            flexShrink: 0,
                                            width: '100px',
                                            cursor: 'grab',
                                            position: 'relative',
                                            borderRadius: '8px',
                                            overflow: 'hidden',
                                            border: '1px solid var(--border-color)',
                                            boxShadow:
                                                dragOverMediaIdx === idx && dragMediaPosition === 'left'
                                                    ? 'inset 4px 0 0 var(--primary-color)'
                                                    : dragOverMediaIdx === idx && dragMediaPosition === 'right'
                                                      ? 'inset -4px 0 0 var(--primary-color)'
                                                      : 'none',
                                            backgroundColor: 'var(--bg-card)',
                                        }}
                                    >
                                        <div style={{ display: 'flex', justifyContent: 'space-between', backgroundColor: 'var(--border-color)', padding: '2px', fontSize: '0.65rem' }}>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    if (idx > 0) setEditMedia((prev) => {
                                                        const n = [...prev];
                                                        [n[idx - 1], n[idx]] = [n[idx], n[idx - 1]];
                                                        return n;
                                                    });
                                                }}
                                                disabled={idx === 0}
                                                style={{ border: 'none', background: 'none', cursor: 'pointer', padding: '0 4px' }}
                                            >
                                                ‹
                                            </button>
                                            <span>{idx + 1}</span>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    if (idx < editMedia.length - 1) setEditMedia((prev) => {
                                                        const n = [...prev];
                                                        [n[idx + 1], n[idx]] = [n[idx], n[idx + 1]];
                                                        return n;
                                                    });
                                                }}
                                                disabled={idx === editMedia.length - 1}
                                                style={{ border: 'none', background: 'none', cursor: 'pointer', padding: '0 4px' }}
                                            >
                                                ›
                                            </button>
                                        </div>
                                        {isVid ? (
                                            <SafeVideo url={url} previewHack style={{ width: '100%', height: '60px', objectFit: 'cover' }} muted preload="metadata" />
                                        ) : (
                                            <SafeImg url={url} alt={`Media ${idx + 1}`} style={{ width: '100%', height: '60px', objectFit: 'cover' }} />
                                        )}
                                        <button
                                            type="button"
                                            aria-label="Verwijder media"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                showConfirm(
                                                    isNL ? 'Weet je zeker dat je deze media wilt verwijderen?' : 'Are you sure you want to delete this media?',
                                                    () => setEditMedia((prev) => prev.filter((_, i) => i !== idx))
                                                );
                                            }}
                                            style={{ position: 'absolute', top: '25px', right: '5px', background: 'rgba(255,0,0,0.8)', color: 'white', border: 'none', borderRadius: '50%', width: '20px', height: '20px', fontSize: '10px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                                        >
                                            ✕
                                        </button>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                ) : (
                    <MediaCarousel media={allMedia} title={recipe.title} />
                )}

                {/* PORTIES, INGREDIËNTEN & STAPPEN */}
                {editing ? (
                    <>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '15px', backgroundColor: 'var(--bg-secondary)', borderRadius: 'var(--border-radius-sm)', marginBottom: '30px' }}>
                            <strong>{isNL ? 'Porties:' : 'Servings:'}</strong>
                            <button type="button" className="btn btn-secondary" style={{ padding: '6px 12px' }} onClick={() => setEditPortions(Math.max(1, editPortions - 1))}>
                                -
                            </button>
                            <span style={{ fontSize: '1.2rem', fontWeight: '600', minWidth: '30px', textAlign: 'center' }}>{editPortions}</span>
                            <button type="button" className="btn btn-secondary" style={{ padding: '6px 12px' }} onClick={() => setEditPortions(editPortions + 1)}>
                                +
                            </button>
                        </div>

                        <h2 style={{ borderBottom: '2px solid var(--border-color)', paddingBottom: '10px', marginBottom: '15px' }}>{t('ingredients')}</h2>
                        <div style={{ marginBottom: '30px' }}>
                            {editIngredients.map((ing, idx) => (
                                <div
                                    key={idx}
                                    draggable
                                    onDragStart={(e) => {
                                        e.dataTransfer.setData('text/plain', idx.toString());
                                        e.dataTransfer.effectAllowed = 'move';
                                    }}
                                    onDragOver={(e) => e.preventDefault()}
                                    onDrop={(e) => {
                                        e.preventDefault();
                                        const fromIdx = parseInt(e.dataTransfer.getData('text/plain'), 10);
                                        if (fromIdx === idx) return;
                                        setEditIngredients((prev) => {
                                            const arr = [...prev];
                                            const item = arr.splice(fromIdx, 1)[0];
                                            arr.splice(idx, 0, item);
                                            return arr;
                                        });
                                    }}
                                    style={{ display: 'flex', gap: '6px', alignItems: 'center', marginBottom: '8px', cursor: 'grab' }}
                                >
                                    <div style={{ color: 'var(--text-light)', padding: '0 8px', fontSize: '1.2rem' }} title={isNL ? 'Sleep om te verplaatsen' : 'Drag to reorder'}>
                                        ⋮⋮
                                    </div>
                                    <input type="number" value={ing.amount ?? ''} onChange={(e) => updateIngredient(idx, 'amount', e.target.value)} placeholder="#" style={smallInputStyle} />
                                    <input value={ing.unit} onChange={(e) => updateIngredient(idx, 'unit', e.target.value)} placeholder={isNL ? 'Eenheid' : 'Unit'} style={{ ...inputStyle, width: '80px' }} />
                                    <input value={ing.name} onChange={(e) => updateIngredient(idx, 'name', e.target.value)} placeholder={t('ingredientName')} style={{ ...inputStyle, flex: 1 }} />
                                    <button type="button" aria-label="Verwijder ingrediënt" onClick={() => setEditIngredients((prev) => prev.filter((_, i) => i !== idx))} style={{ background: 'none', border: 'none', color: '#D47B7B', fontSize: '1.2rem', cursor: 'pointer', padding: '4px 8px' }}>
                                        ✕
                                    </button>
                                </div>
                            ))}
                            <button type="button" className="btn btn-secondary" style={{ marginTop: '8px', padding: '8px 16px', fontSize: '0.85rem' }} onClick={() => setEditIngredients((prev) => [...prev, { name: '', amount: null, unit: '' }])}>
                                {t('addIngredient')}
                            </button>
                        </div>

                        <h2 style={{ borderBottom: '2px solid var(--border-color)', paddingBottom: '10px', marginBottom: '15px' }}>{isNL ? 'Bereidingswijze' : 'Preparation'}</h2>
                        <div style={{ marginBottom: '30px' }}>
                            {editSteps.map((step, idx) => (
                                <div
                                    key={idx}
                                    draggable
                                    onDragStart={(e) => {
                                        e.dataTransfer.setData('text/plain', idx.toString());
                                        e.dataTransfer.effectAllowed = 'move';
                                    }}
                                    onDragOver={(e) => e.preventDefault()}
                                    onDrop={(e) => {
                                        e.preventDefault();
                                        const fromIdx = parseInt(e.dataTransfer.getData('text/plain'), 10);
                                        if (fromIdx === idx) return;
                                        setEditSteps((prev) => {
                                            const arr = [...prev];
                                            const item = arr.splice(fromIdx, 1)[0];
                                            arr.splice(idx, 0, item);
                                            return arr;
                                        });
                                    }}
                                    style={{ display: 'flex', gap: '6px', alignItems: 'flex-start', marginBottom: '8px', cursor: 'grab' }}
                                >
                                    <div style={{ color: 'var(--text-light)', padding: '10px 8px 0', fontSize: '1.2rem' }} title={isNL ? 'Sleep om te verplaatsen' : 'Drag to reorder'}>
                                        ⋮⋮
                                    </div>
                                    <span style={{ color: 'var(--text-light)', fontWeight: '600', minWidth: '25px', paddingTop: '10px' }}>{idx + 1}.</span>
                                    <textarea
                                        value={step.description}
                                        onChange={(e) => setEditSteps((prev) => prev.map((item, i) => (i === idx ? { description: e.target.value } : item)))}
                                        style={{ ...inputStyle, flex: 1, minHeight: '60px', resize: 'vertical' }}
                                    />
                                    <button type="button" aria-label="Verwijder stap" onClick={() => setEditSteps((prev) => prev.filter((_, i) => i !== idx))} style={{ background: 'none', border: 'none', color: '#D47B7B', fontSize: '1.2rem', cursor: 'pointer', padding: '4px 8px', marginTop: '8px' }}>
                                        ✕
                                    </button>
                                </div>
                            ))}
                            <button type="button" className="btn btn-secondary" style={{ marginTop: '8px', padding: '8px 16px', fontSize: '0.85rem' }} onClick={() => setEditSteps((prev) => [...prev, { description: '' }])}>
                                {t('addStep')}
                            </button>
                        </div>
                    </>
                ) : (
                    <>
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

                        {/* Persoonlijke Kooknotities */}
                        <div style={{ marginBottom: '30px', padding: '18px', backgroundColor: 'var(--bg-secondary)', borderRadius: 'var(--border-radius-sm)', border: '1px solid var(--border-color)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', gap: '10px' }}>
                                <h3 style={{ margin: 0, fontSize: '1.05rem', display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                                    <IconNote size={17} /> {isNL ? 'Kooknotities' : 'Cooking Notes'}
                                </h3>
                                {notesDraft !== (recipe.notes || '') && (
                                    <button
                                        type="button"
                                        className="btn"
                                        disabled={savingNotes}
                                        onClick={handleSaveNotes}
                                        style={{ padding: '6px 14px', fontSize: '0.85rem' }}
                                    >
                                        {savingNotes ? t('saving') : t('save')}
                                    </button>
                                )}
                            </div>
                            <textarea
                                value={notesDraft}
                                onChange={(e) => setNotesDraft(e.target.value)}
                                placeholder={
                                    isNL
                                        ? 'Eigen aanpassingen, baktijden of tips voor de volgende keer...'
                                        : 'Personal tweaks, oven times, or tips for next time...'
                                }
                                style={{ minHeight: '72px', resize: 'vertical', fontSize: '0.95rem' }}
                            />
                        </div>
                    </>
                )}

                {/* Acties */}
                <div style={{ display: 'flex', gap: '10px', borderTop: '1px solid var(--border-color)', paddingTop: '20px', flexWrap: 'wrap' }}>
                    {editing ? (
                        <>
                            <button type="button" className="btn" style={{ flex: 1, padding: '10px 8px', fontSize: '0.85rem' }} onClick={saveEditing} disabled={saving}>
                                {saving ? t('saving') : t('save')}
                            </button>
                            <button type="button" className="btn btn-secondary" style={{ flex: 1, padding: '10px 8px', fontSize: '0.85rem' }} onClick={cancelEditing}>
                                {t('cancel')}
                            </button>
                        </>
                    ) : (
                        <>
                            <button type="button" className="btn" style={{ flex: 1, padding: '10px 8px', fontSize: '0.85rem' }} onClick={startEditing}>
                                {t('edit')}
                            </button>
                            <button
                                type="button"
                                className="btn btn-secondary"
                                style={{ flex: 1, padding: '10px 8px', fontSize: '0.85rem' }}
                                onClick={() => {
                                    const shareUrl = `${window.location.origin}/share/${id}`;
                                    if (navigator.share) {
                                        navigator.share({ title: recipe.title, url: shareUrl }).catch(() => {});
                                    } else {
                                        navigator.clipboard
                                            ?.writeText(shareUrl)
                                            .then(() => showToast(isNL ? 'Link gekopieerd!' : 'Link copied!'))
                                            .catch(() => showToast(isNL ? 'Kan link niet kopiëren' : 'Cannot copy link'));
                                    }
                                }}
                            >
                                {t('share')}
                            </button>
                            <button type="button" className="btn btn-secondary" style={{ flex: 1, padding: '10px 8px', fontSize: '0.85rem' }} onClick={() => setEmailOpen(!emailOpen)}>
                                {isNL ? 'E-mailen' : 'Email'}
                            </button>
                            <button type="button" className="btn btn-danger" style={{ flex: 1, padding: '10px 8px', fontSize: '0.85rem' }} onClick={handleDelete}>
                                {t('delete')}
                            </button>
                        </>
                    )}
                </div>

                {/* Email */}
                {emailOpen && (
                    <form onSubmit={sendEmail} style={{ marginTop: '20px', padding: '20px', backgroundColor: 'var(--bg-secondary)', borderRadius: 'var(--border-radius-sm)' }}>
                        <label>{isNL ? 'Naar wie wil je het sturen?' : 'Who do you want to send it to?'}</label>
                        <div style={{ display: 'flex', gap: '10px', marginTop: '10px' }}>
                            <input type="email" value={emailAddress} onChange={(e) => setEmailAddress(e.target.value)} required placeholder="oma@familie.nl" style={{ flex: 1 }} />
                            <button type="submit" className="btn">
                                {t('send')}
                            </button>
                        </div>
                        {emailStatus && <p style={{ marginTop: '10px', fontWeight: '500' }}>{emailStatus}</p>}
                    </form>
                )}

                {/* Confirm Modal */}
                {modalOpen &&
                    typeof document !== 'undefined' &&
                    createPortal(
                        <div
                            role="dialog"
                            aria-modal="true"
                            style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}
                            onClick={() => setModalOpen(false)}
                        >
                            <div
                                style={{ backgroundColor: 'var(--bg-card)', color: 'var(--text-primary)', borderRadius: 'var(--border-radius)', padding: '30px', maxWidth: '400px', width: '90%', boxShadow: 'var(--shadow-lg)', textAlign: 'center' }}
                                onClick={(e) => e.stopPropagation()}
                            >
                                <p style={{ fontSize: '1.1rem', marginBottom: '25px', lineHeight: '1.5' }}>{modalMessage}</p>
                                <div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
                                    {modalType === 'confirm' ? (
                                        <>
                                            <button type="button" className="btn btn-secondary" onClick={() => setModalOpen(false)}>
                                                {t('cancel')}
                                            </button>
                                            <button
                                                type="button"
                                                className="btn btn-danger"
                                                onClick={() => {
                                                    setModalOpen(false);
                                                    modalCallback?.();
                                                }}
                                            >
                                                {isNL ? 'Ja, verwijder' : 'Yes, delete'}
                                            </button>
                                        </>
                                    ) : (
                                        <button type="button" className="btn" onClick={() => setModalOpen(false)}>
                                            {isNL ? 'Oké' : 'OK'}
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>,
                        document.body
                    )}
            </div>
        </div>
    );
}
