'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SafeImg, SafeVideo } from '@/components/SafeMedia';
import { isVideoMediaUrl } from '@/lib/recipe-helpers';

interface MediaCarouselProps {
    media: string[];
    title?: string;
}

interface WebkitFullscreenVideo extends HTMLVideoElement {
    webkitEnterFullscreen?: () => void;
}

export default function MediaCarousel({ media, title }: MediaCarouselProps) {
    const [currentIndex, setCurrentIndex] = useState(0);
    const [viewerIndex, setViewerIndex] = useState<number | null>(null);
    const videoRefs = useRef<Record<number, HTMLVideoElement | null>>({});
    const videoTimes = useRef<Record<number, number>>({});

    const safeIndex = media.length > 0 ? Math.min(currentIndex, media.length - 1) : 0;

    const handleTimeUpdate = (index: number, time: number) => {
        videoTimes.current[index] = time;
    };

    const handlePlay = (index: number) => {
        Object.keys(videoRefs.current).forEach((key) => {
            const idx = parseInt(key, 10);
            if (idx !== index) {
                const vid = videoRefs.current[idx];
                if (vid && !vid.paused) vid.pause();
            }
        });
    };

    useEffect(() => {
        Object.keys(videoRefs.current).forEach((key) => {
            const idx = parseInt(key, 10);
            const vid = videoRefs.current[idx];
            if (vid && idx !== safeIndex && !vid.paused) {
                vid.pause();
            }
        });
        const vid = videoRefs.current[safeIndex];
        if (vid && videoTimes.current[safeIndex] !== undefined) {
            if (Math.abs(vid.currentTime - videoTimes.current[safeIndex]) > 0.5) {
                vid.currentTime = videoTimes.current[safeIndex];
            }
        }
    }, [safeIndex]);

    // Keyboard navigation in fullscreen lightbox
    useEffect(() => {
        if (viewerIndex === null) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setViewerIndex(null);
            } else if (e.key === 'ArrowLeft' && media.length > 1) {
                setViewerIndex((prev) => (prev === null ? null : (prev - 1 + media.length) % media.length));
            } else if (e.key === 'ArrowRight' && media.length > 1) {
                setViewerIndex((prev) => (prev === null ? null : (prev + 1) % media.length));
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [viewerIndex, media.length]);

    if (media.length === 0) return null;

    return (
        <div style={{ marginBottom: '30px', position: 'relative' }}>
            <div
                style={{
                    borderRadius: 'var(--border-radius)',
                    overflow: 'hidden',
                    boxShadow: 'var(--shadow-sm)',
                    position: 'relative',
                }}
            >
                {media.map((src, idx) => {
                    const isActive = idx === safeIndex;
                    const isVid = isVideoMediaUrl(src);
                    return (
                        <div
                            key={`${src}-${idx}`}
                            style={{
                                display: isActive ? 'flex' : 'none',
                                justifyContent: 'center',
                                alignItems: 'center',
                                position: 'relative',
                                backgroundColor: 'var(--bg-secondary)',
                            }}
                        >
                            {isVid ? (
                                <>
                                    <SafeVideo
                                        ref={(el) => {
                                            videoRefs.current[idx] = el;
                                        }}
                                        url={src}
                                        previewHack
                                        controls
                                        playsInline
                                        preload="metadata"
                                        onTimeUpdate={(e) => handleTimeUpdate(idx, e.currentTarget.currentTime)}
                                        onPlay={() => handlePlay(idx)}
                                        onLoadedMetadata={(e) => {
                                            if (videoTimes.current[idx]) {
                                                e.currentTarget.currentTime = videoTimes.current[idx];
                                            }
                                        }}
                                        style={{
                                            width: 'auto',
                                            maxWidth: '100%',
                                            maxHeight: '500px',
                                            backgroundColor: 'transparent',
                                            display: 'block',
                                            margin: '0 auto',
                                        }}
                                        onClick={(e) => e.stopPropagation()}
                                    />
                                    <button
                                        type="button"
                                        aria-label="Fullscreen video"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            const v = videoRefs.current[idx] as WebkitFullscreenVideo | null;
                                            if (v) {
                                                if (v.requestFullscreen) {
                                                    v.requestFullscreen().catch(() => {});
                                                } else if (v.webkitEnterFullscreen) {
                                                    v.webkitEnterFullscreen();
                                                }
                                            }
                                        }}
                                        style={{
                                            position: 'absolute',
                                            top: '10px',
                                            right: '10px',
                                            zIndex: 10,
                                            background: 'rgba(0,0,0,0.5)',
                                            color: 'white',
                                            border: 'none',
                                            width: '36px',
                                            height: '36px',
                                            borderRadius: '8px',
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            backdropFilter: 'blur(4px)',
                                        }}
                                    >
                                        <svg
                                            width="18"
                                            height="18"
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                        >
                                            <polyline points="15 3 21 3 21 9" />
                                            <polyline points="9 21 3 21 3 15" />
                                            <line x1="21" y1="3" x2="14" y2="10" />
                                            <line x1="3" y1="21" x2="10" y2="14" />
                                        </svg>
                                    </button>
                                </>
                            ) : (
                                <>
                                    <SafeImg
                                        url={src}
                                        alt={title || 'Recept afbeelding'}
                                        fetchPriority={idx === 0 ? 'high' : 'low'}
                                        loading={idx === 0 ? undefined : 'lazy'}
                                        style={{
                                            width: '100%',
                                            maxHeight: '500px',
                                            objectFit: 'contain',
                                            backgroundColor: 'var(--bg-secondary)',
                                            display: 'block',
                                            cursor: 'pointer',
                                        }}
                                        onClick={() => setViewerIndex(idx)}
                                    />
                                    <button
                                        type="button"
                                        aria-label="Vergroot afbeelding"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setViewerIndex(idx);
                                        }}
                                        style={{
                                            position: 'absolute',
                                            top: '10px',
                                            right: '10px',
                                            zIndex: 10,
                                            background: 'rgba(0,0,0,0.5)',
                                            color: 'white',
                                            border: 'none',
                                            width: '36px',
                                            height: '36px',
                                            borderRadius: '8px',
                                            cursor: 'pointer',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            backdropFilter: 'blur(4px)',
                                        }}
                                    >
                                        <svg
                                            width="18"
                                            height="18"
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                        >
                                            <polyline points="15 3 21 3 21 9" />
                                            <polyline points="9 21 3 21 3 15" />
                                            <line x1="21" y1="3" x2="14" y2="10" />
                                            <line x1="3" y1="21" x2="10" y2="14" />
                                        </svg>
                                    </button>
                                </>
                            )}
                        </div>
                    );
                })}

                {media.length > 1 && (
                    <>
                        <button
                            type="button"
                            aria-label="Vorige media"
                            onClick={(e) => {
                                e.stopPropagation();
                                setCurrentIndex((safeIndex - 1 + media.length) % media.length);
                            }}
                            style={{
                                position: 'absolute',
                                left: '10px',
                                top: '50%',
                                transform: 'translateY(-50%)',
                                background: 'rgba(255,255,255,0.8)',
                                border: 'none',
                                color: '#333',
                                fontSize: '1.5rem',
                                cursor: 'pointer',
                                width: '36px',
                                height: '36px',
                                borderRadius: '50%',
                                zIndex: 10,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                paddingBottom: '3px',
                            }}
                        >
                            ‹
                        </button>
                        <button
                            type="button"
                            aria-label="Volgende media"
                            onClick={(e) => {
                                e.stopPropagation();
                                setCurrentIndex((safeIndex + 1) % media.length);
                            }}
                            style={{
                                position: 'absolute',
                                right: '10px',
                                top: '50%',
                                transform: 'translateY(-50%)',
                                background: 'rgba(255,255,255,0.8)',
                                border: 'none',
                                color: '#333',
                                fontSize: '1.5rem',
                                cursor: 'pointer',
                                width: '36px',
                                height: '36px',
                                borderRadius: '50%',
                                zIndex: 10,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                paddingBottom: '3px',
                            }}
                        >
                            ›
                        </button>
                    </>
                )}
            </div>

            {media.length > 1 && (
                <div style={{ display: 'flex', justifyContent: 'center', gap: '8px', marginTop: '15px' }}>
                    {media.map((_, idx) => (
                        <button
                            type="button"
                            key={idx}
                            aria-label={`Ga naar media ${idx + 1}`}
                            onClick={() => setCurrentIndex(idx)}
                            style={{
                                width: '10px',
                                height: '10px',
                                padding: 0,
                                border: 'none',
                                borderRadius: '50%',
                                cursor: 'pointer',
                                backgroundColor: idx === safeIndex ? 'var(--primary-color)' : '#d1d5db',
                                transition: 'background-color 0.2s',
                            }}
                        />
                    ))}
                </div>
            )}

            {viewerIndex !== null &&
                typeof document !== 'undefined' &&
                createPortal(
                    <div
                        role="dialog"
                        aria-modal="true"
                        style={{
                            position: 'fixed',
                            inset: 0,
                            backgroundColor: 'rgba(0,0,0,0.95)',
                            zIndex: 10000,
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                        }}
                        onClick={() => setViewerIndex(null)}
                    >
                        <button
                            type="button"
                            aria-label="Sluiten"
                            onClick={(e) => {
                                e.stopPropagation();
                                setViewerIndex(null);
                            }}
                            style={{
                                position: 'absolute',
                                top: '20px',
                                right: '20px',
                                background: 'rgba(255,255,255,0.2)',
                                border: 'none',
                                color: 'white',
                                fontSize: '1.5rem',
                                cursor: 'pointer',
                                zIndex: 10001,
                                borderRadius: '50%',
                                width: '40px',
                                height: '40px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                lineHeight: '1',
                            }}
                        >
                            ✕
                        </button>

                        {media.length > 1 && (
                            <button
                                type="button"
                                aria-label="Vorige"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setViewerIndex((viewerIndex - 1 + media.length) % media.length);
                                }}
                                style={{
                                    position: 'absolute',
                                    left: '20px',
                                    top: '50%',
                                    transform: 'translateY(-50%)',
                                    background: 'rgba(255,255,255,0.2)',
                                    border: 'none',
                                    color: 'white',
                                    fontSize: '2.5rem',
                                    cursor: 'pointer',
                                    width: '50px',
                                    height: '50px',
                                    borderRadius: '50%',
                                    zIndex: 10001,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    paddingBottom: '5px',
                                }}
                            >
                                ‹
                            </button>
                        )}

                        {media[viewerIndex] && (
                            <SafeImg
                                url={media[viewerIndex]}
                                alt={title || 'Fullscreen view'}
                                onClick={(e) => e.stopPropagation()}
                                style={{ maxWidth: '90%', maxHeight: '85vh', objectFit: 'contain' }}
                            />
                        )}

                        {media.length > 1 && (
                            <button
                                type="button"
                                aria-label="Volgende"
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setViewerIndex((viewerIndex + 1) % media.length);
                                }}
                                style={{
                                    position: 'absolute',
                                    right: '20px',
                                    top: '50%',
                                    transform: 'translateY(-50%)',
                                    background: 'rgba(255,255,255,0.2)',
                                    border: 'none',
                                    color: 'white',
                                    fontSize: '2.5rem',
                                    cursor: 'pointer',
                                    width: '50px',
                                    height: '50px',
                                    borderRadius: '50%',
                                    zIndex: 10001,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    paddingBottom: '5px',
                                }}
                            >
                                ›
                            </button>
                        )}

                        {media.length > 1 && (
                            <div
                                style={{
                                    position: 'absolute',
                                    bottom: '30px',
                                    color: 'white',
                                    fontSize: '1.1rem',
                                    backgroundColor: 'rgba(0,0,0,0.5)',
                                    padding: '5px 15px',
                                    borderRadius: '20px',
                                }}
                            >
                                {viewerIndex + 1} / {media.length}
                            </div>
                        )}
                    </div>,
                    document.body
                )}
        </div>
    );
}
