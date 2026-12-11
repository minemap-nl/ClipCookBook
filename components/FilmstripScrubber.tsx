'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SafeImg } from '@/components/SafeMedia';

interface FilmstripScrubberProps {
    videoRef: React.RefObject<HTMLVideoElement | null>;
    onCapture: () => void;
    onCancel: () => void;
}

export default function FilmstripScrubber({ videoRef, onCapture, onCancel }: FilmstripScrubberProps) {
    const [frames, setFrames] = useState<string[]>([]);
    const [loading, setLoading] = useState(true);
    const scrollRef = useRef<HTMLDivElement>(null);

    const [isDragging, setIsDragging] = useState(false);
    const [startX, setStartX] = useState(0);
    const [selectedIndex, setSelectedIndex] = useState(0);
    const selectedIndexRef = useRef(0);
    const frameCountRef = useRef(15);

    useEffect(() => {
        frameCountRef.current = frames.length || 15;
        selectedIndexRef.current = selectedIndex;
    }, [frames.length, selectedIndex]);

    useEffect(() => {
        let isMounted = true;
        const generateFrames = async () => {
            if (!videoRef.current) return;
            const videoSrc = videoRef.current.currentSrc || videoRef.current.src;
            if (!videoSrc) return;

            const video = document.createElement('video');
            video.src = videoSrc;
            video.crossOrigin = 'anonymous';
            video.muted = true;
            video.playsInline = true;

            const timeoutPromise = (ms: number) =>
                new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Timeout')), ms));

            try {
                await Promise.race([
                    new Promise<void>((resolve) => {
                        if (video.readyState >= 2) resolve();
                        else video.addEventListener('loadeddata', () => resolve(), { once: true });
                    }),
                    timeoutPromise(10000),
                ]);

                const duration = video.duration;
                if (!duration || !isFinite(duration)) {
                    if (isMounted) setLoading(false);
                    return;
                }

                const frameCount = 15;
                const newFrames: string[] = [];
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');

                canvas.width = 80;
                canvas.height = Math.max(45, Math.round((video.videoHeight / Math.max(1, video.videoWidth)) * 80));

                for (let i = 0; i < frameCount; i++) {
                    video.currentTime = (duration / frameCount) * i;
                    await Promise.race([
                        new Promise<void>((resolve) => {
                            video.addEventListener('seeked', () => resolve(), { once: true });
                        }),
                        timeoutPromise(5000),
                    ]);
                    if (ctx) {
                        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                        newFrames.push(canvas.toDataURL('image/jpeg', 0.5));
                    }
                }
                if (isMounted) {
                    setFrames(newFrames);
                    setLoading(false);
                }
            } catch (err) {
                console.error('Frame generation failed', err);
                if (isMounted) setLoading(false);
            }
        };

        void generateFrames();
        return () => {
            isMounted = false;
        };
    }, [videoRef]);

    const handleScroll = () => {
        if (!scrollRef.current || !videoRef.current) return;
        const container = scrollRef.current;
        const maxScroll = container.scrollWidth - container.clientWidth;
        if (maxScroll <= 0) return;

        const clampedPct = Math.max(0, Math.min(1, container.scrollLeft / maxScroll));
        const frameCount = frameCountRef.current;
        if (!videoRef.current.duration || frameCount <= 1) return;
        const idx = Math.round(clampedPct * (frameCount - 1));
        setSelectedIndex(idx);
        selectedIndexRef.current = idx;
        videoRef.current.currentTime = (videoRef.current.duration / frameCount) * idx;
    };

    const handleMouseDown = (e: React.MouseEvent) => {
        if (!scrollRef.current) return;
        setIsDragging(true);
        setStartX(e.pageX - scrollRef.current.offsetLeft);
    };

    const handleMouseMove = (e: React.MouseEvent) => {
        if (!isDragging || !scrollRef.current) return;
        e.preventDefault();
        const x = e.pageX - scrollRef.current.offsetLeft;
        const walk = (x - startX) * 1.5;
        scrollRef.current.scrollLeft -= walk;
    };

    const thumbWidth = 84;

    const seekToIndex = useCallback(
        (idx: number) => {
            const scroller = scrollRef.current;
            const video = videoRef.current;
            const frameCount = frameCountRef.current;
            if (!scroller || !video || frameCount <= 0) return;
            if (!video.duration || !isFinite(video.duration)) return;

            const clampedIdx = Math.max(0, Math.min(frameCount - 1, idx));
            setSelectedIndex(clampedIdx);
            selectedIndexRef.current = clampedIdx;

            const maxScroll = scroller.scrollWidth - scroller.clientWidth;
            const pct = frameCount <= 1 ? 0 : clampedIdx / (frameCount - 1);
            if (maxScroll > 0) scroller.scrollLeft = maxScroll * pct;

            video.currentTime = (video.duration / frameCount) * clampedIdx;
        },
        [videoRef]
    );

    const holdTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const holdIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const keyHoldDirRef = useRef<-1 | 1 | null>(null);

    useEffect(() => {
        if (loading || frames.length === 0) return;

        const clearHold = () => {
            if (holdTimeoutRef.current) clearTimeout(holdTimeoutRef.current);
            if (holdIntervalRef.current) clearInterval(holdIntervalRef.current);
            holdTimeoutRef.current = null;
            holdIntervalRef.current = null;
            keyHoldDirRef.current = null;
        };

        const stepByDir = (dir: -1 | 1) => {
            if (frameCountRef.current <= 1) return;
            seekToIndex(selectedIndexRef.current + dir);
        };

        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            const dir: -1 | 1 = e.key === 'ArrowRight' ? 1 : -1;
            if (keyHoldDirRef.current !== dir) {
                keyHoldDirRef.current = dir;
                stepByDir(dir);
            }
            if (holdTimeoutRef.current) clearTimeout(holdTimeoutRef.current);
            if (holdIntervalRef.current) clearInterval(holdIntervalRef.current);
            holdTimeoutRef.current = setTimeout(() => {
                holdIntervalRef.current = setInterval(() => {
                    if (keyHoldDirRef.current === dir) stepByDir(dir);
                }, 90);
            }, 650);
        };

        const onKeyUp = (e: KeyboardEvent) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            const dir: -1 | 1 = e.key === 'ArrowRight' ? 1 : -1;
            if (keyHoldDirRef.current === dir) clearHold();
        };

        window.addEventListener('keydown', onKeyDown, { passive: false });
        window.addEventListener('keyup', onKeyUp);
        return () => {
            clearHold();
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('keyup', onKeyUp);
        };
    }, [loading, frames.length, seekToIndex]);

    return (
        <div
            style={{
                textAlign: 'center',
                padding: '15px',
                backgroundColor: 'var(--bg-card)',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
            }}
        >
            <p style={{ marginBottom: '15px', color: 'var(--text-primary)', fontWeight: '500', fontSize: '0.95rem' }}>
                Sleep de tijdlijn heen en weer om het perfecte frame te selecteren.
            </p>

            {loading ? (
                <div style={{ padding: '30px', color: 'var(--text-secondary)' }}>
                    Omslagfoto&apos;s genereren voor tijdlijn... ⏳
                </div>
            ) : (
                <div
                    style={{
                        position: 'relative',
                        marginBottom: '20px',
                        backgroundColor: '#000',
                        borderRadius: '6px',
                        overflow: 'hidden',
                    }}
                >
                    <div
                        style={{
                            position: 'absolute',
                            left: '50%',
                            top: 0,
                            bottom: 0,
                            width: '2px',
                            backgroundColor: '#fff',
                            zIndex: 10,
                            transform: 'translateX(-50%)',
                            boxShadow: '0 0 4px rgba(0,0,0,0.5)',
                            pointerEvents: 'none',
                        }}
                    />

                    <div
                        ref={scrollRef}
                        onScroll={handleScroll}
                        onMouseDown={handleMouseDown}
                        onMouseLeave={() => setIsDragging(false)}
                        onMouseUp={() => setIsDragging(false)}
                        onMouseMove={handleMouseMove}
                        className="hide-scrollbar"
                        style={{
                            display: 'flex',
                            overflowX: 'auto',
                            scrollSnapType: 'x mandatory',
                            paddingLeft: thumbWidth / 2,
                            paddingRight: thumbWidth / 2,
                            scrollbarWidth: 'none',
                            cursor: isDragging ? 'grabbing' : 'grab',
                            userSelect: 'none',
                        }}
                    >
                        {frames.map((src, i) => (
                            <div
                                key={i}
                                style={{
                                    width: thumbWidth,
                                    height: 60,
                                    flexShrink: 0,
                                    scrollSnapAlign: 'center',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    borderRadius: 6,
                                    border: i === selectedIndex ? '2px solid var(--primary-color)' : '2px solid transparent',
                                    boxSizing: 'border-box',
                                }}
                            >
                                <SafeImg
                                    url={src}
                                    alt={`Frame ${i + 1}`}
                                    draggable={false}
                                    onClick={() => seekToIndex(i)}
                                    style={{
                                        height: '100%',
                                        width: '100%',
                                        objectFit: 'cover',
                                        opacity: i === selectedIndex ? 1 : 0.75,
                                        pointerEvents: 'auto',
                                        cursor: 'pointer',
                                        borderRadius: 4,
                                    }}
                                />
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {!loading && (
                <div style={{ marginTop: 10, marginBottom: 12, color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                    Frame: {selectedIndex + 1} / {frames.length}
                </div>
            )}

            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button type="button" onClick={onCapture} className="btn" style={{ flex: '1 1 auto', minWidth: '120px' }}>
                    Vastleggen als Omslagfoto
                </button>
                <button
                    type="button"
                    onClick={onCancel}
                    className="btn btn-secondary"
                    style={{ flex: '1 1 auto', minWidth: '120px' }}
                >
                    Annuleren
                </button>
            </div>
        </div>
    );
}
