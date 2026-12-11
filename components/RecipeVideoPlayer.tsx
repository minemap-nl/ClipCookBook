'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { SafeVideo } from '@/components/SafeMedia';
import { useI18n } from '@/lib/i18n';
import {
    IconForward5,
    IconMaximize,
    IconMinimize,
    IconPause,
    IconPlay,
    IconRewind5,
    IconVolume,
    IconVolumeOff,
} from '@/components/ui-icons';

interface WebkitFullscreenVideo extends HTMLVideoElement {
    webkitEnterFullscreen?: () => void;
}

interface RecipeVideoPlayerProps {
    src: string;
    videoRef?: (el: HTMLVideoElement | null) => void;
    onPlay?: () => void;
    onTimeUpdate?: (time: number) => void;
    getInitialTime?: () => number | undefined;
}

const SPEED_OPTIONS = [1, 1.25, 1.5, 0.75] as const;

function formatClock(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const total = Math.floor(seconds);
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export default function RecipeVideoPlayer({
    src,
    videoRef,
    onPlay,
    onTimeUpdate,
    getInitialTime,
}: RecipeVideoPlayerProps) {
    const { isNL } = useI18n();
    const sliderId = useId();
    const containerRef = useRef<HTMLDivElement | null>(null);
    const innerVideoRef = useRef<HTMLVideoElement | null>(null);

    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [isMuted, setIsMuted] = useState(false);
    const [speedIdx, setSpeedIdx] = useState(0);
    const [isFullscreen, setIsFullscreen] = useState(false);

    const setRefs = useCallback(
        (el: HTMLVideoElement | null) => {
            innerVideoRef.current = el;
            videoRef?.(el);
        },
        [videoRef]
    );

    useEffect(() => {
        const onFsChange = () => {
            setIsFullscreen(Boolean(document.fullscreenElement && document.fullscreenElement === containerRef.current));
        };
        document.addEventListener('fullscreenchange', onFsChange);
        return () => document.removeEventListener('fullscreenchange', onFsChange);
    }, []);

    const togglePlay = useCallback(() => {
        const v = innerVideoRef.current;
        if (!v) return;
        if (v.paused || v.ended) {
            v.play().catch(() => {});
        } else {
            v.pause();
        }
    }, []);

    const skipBy = useCallback((deltaSeconds: number) => {
        const v = innerVideoRef.current;
        if (!v) return;
        const maxDur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
        const next = Math.max(0, Math.min(maxDur || Infinity, v.currentTime + deltaSeconds));
        v.currentTime = next;
        setCurrentTime(next);
        onTimeUpdate?.(next);
    }, [onTimeUpdate]);

    const toggleMute = useCallback(() => {
        const v = innerVideoRef.current;
        if (!v) return;
        v.muted = !v.muted;
        setIsMuted(v.muted);
    }, []);

    const cycleSpeed = useCallback(() => {
        const v = innerVideoRef.current;
        const nextIdx = (speedIdx + 1) % SPEED_OPTIONS.length;
        setSpeedIdx(nextIdx);
        if (v) {
            v.playbackRate = SPEED_OPTIONS[nextIdx];
        }
    }, [speedIdx]);

    const toggleFullscreen = useCallback(() => {
        const container = containerRef.current;
        const v = innerVideoRef.current as WebkitFullscreenVideo | null;

        if (document.fullscreenElement) {
            document.exitFullscreen?.().catch(() => {});
            return;
        }
        if (container?.requestFullscreen) {
            container.requestFullscreen().catch(() => {
                v?.webkitEnterFullscreen?.();
            });
            return;
        }
        v?.webkitEnterFullscreen?.();
    }, []);

    const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
        const v = innerVideoRef.current;
        const next = Number(e.target.value);
        if (!v || !Number.isFinite(next)) return;
        v.currentTime = next;
        setCurrentTime(next);
        onTimeUpdate?.(next);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        // Don't hijack arrow keys when the native range slider itself has focus
        if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
        if (e.key === ' ' || e.key.toLowerCase() === 'k') {
            e.preventDefault();
            togglePlay();
        } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            skipBy(-5);
        } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            skipBy(5);
        } else if (e.key.toLowerCase() === 'm') {
            e.preventDefault();
            toggleMute();
        } else if (e.key.toLowerCase() === 'f') {
            e.preventDefault();
            toggleFullscreen();
        }
    };

    const progressPct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;
    const speedLabel = `${SPEED_OPTIONS[speedIdx]}×`;

    return (
        <div
            ref={containerRef}
            className="ccb-video-player"
            tabIndex={0}
            onKeyDown={handleKeyDown}
            onClick={(e) => e.stopPropagation()}
            aria-label={isNL ? 'Receptvideo speler' : 'Recipe video player'}
        >
            <div className="ccb-video-stage" onClick={togglePlay}>
                <SafeVideo
                    ref={setRefs}
                    url={src}
                    previewHack
                    playsInline
                    preload="metadata"
                    className="ccb-video-element"
                    onLoadedMetadata={(e) => {
                        const v = e.currentTarget;
                        if (Number.isFinite(v.duration) && v.duration > 0) {
                            setDuration(v.duration);
                        }
                        const restoredTime = getInitialTime?.();
                        if (restoredTime && restoredTime > 0) {
                            v.currentTime = restoredTime;
                            setCurrentTime(restoredTime);
                        }
                        v.playbackRate = SPEED_OPTIONS[speedIdx];
                        setIsMuted(v.muted);
                    }}
                    onDurationChange={(e) => {
                        const d = e.currentTarget.duration;
                        if (Number.isFinite(d) && d > 0) setDuration(d);
                    }}
                    onTimeUpdate={(e) => {
                        const t = e.currentTarget.currentTime;
                        setCurrentTime(t);
                        onTimeUpdate?.(t);
                    }}
                    onPlay={() => {
                        setIsPlaying(true);
                        onPlay?.();
                    }}
                    onPause={() => setIsPlaying(false)}
                    onEnded={() => setIsPlaying(false)}
                    onVolumeChange={(e) => setIsMuted(e.currentTarget.muted)}
                />

                {!isPlaying && (
                    <div className="ccb-video-play-overlay" aria-hidden>
                        <span className="ccb-video-play-pill">
                            <IconPlay size={26} />
                        </span>
                    </div>
                )}
            </div>

            <div className="ccb-video-dock">
                <input
                    id={sliderId}
                    type="range"
                    className="ccb-video-range"
                    min={0}
                    max={duration > 0 ? duration : 0}
                    step={0.1}
                    value={Math.min(currentTime, duration || 0)}
                    onChange={handleSeek}
                    disabled={duration <= 0}
                    aria-label={isNL ? 'Videovoortgang' : 'Video progress'}
                    aria-valuetext={`${formatClock(currentTime)} ${isNL ? 'van' : 'of'} ${formatClock(duration)}`}
                    style={{ ['--slider-progress' as string]: `${progressPct.toFixed(2)}%` }}
                />

                <div className="ccb-video-controls-row">
                    <div className="ccb-video-controls-group">
                        <button
                            type="button"
                            className="ccb-video-btn ccb-video-btn-primary"
                            onClick={togglePlay}
                            aria-label={
                                isPlaying
                                    ? isNL
                                        ? 'Pauzeren'
                                        : 'Pause'
                                    : isNL
                                      ? 'Afspelen'
                                      : 'Play'
                            }
                            title={isPlaying ? (isNL ? 'Pauzeren' : 'Pause') : isNL ? 'Afspelen' : 'Play'}
                        >
                            {isPlaying ? <IconPause size={17} /> : <IconPlay size={17} style={{ marginLeft: '2px' }} />}
                        </button>

                        <button
                            type="button"
                            className="ccb-video-btn"
                            onClick={() => skipBy(-5)}
                            aria-label={isNL ? '5 seconden terug' : 'Rewind 5 seconds'}
                            title={isNL ? '5 sec terug' : 'Back 5s'}
                        >
                            <IconRewind5 size={18} />
                        </button>

                        <button
                            type="button"
                            className="ccb-video-btn"
                            onClick={() => skipBy(5)}
                            aria-label={isNL ? '5 seconden vooruit' : 'Forward 5 seconds'}
                            title={isNL ? '5 sec vooruit' : 'Forward 5s'}
                        >
                            <IconForward5 size={18} />
                        </button>

                        <span className="ccb-video-time">
                            {formatClock(currentTime)} / {formatClock(duration)}
                        </span>
                    </div>

                    <div className="ccb-video-controls-group">
                        <button
                            type="button"
                            className="ccb-video-speed-btn"
                            onClick={cycleSpeed}
                            aria-label={
                                isNL
                                    ? `Afspeelsnelheid ${speedLabel}`
                                    : `Playback speed ${speedLabel}`
                            }
                            title={isNL ? 'Afspeelsnelheid wijzigen' : 'Change playback speed'}
                        >
                            {speedLabel}
                        </button>

                        <button
                            type="button"
                            className="ccb-video-btn"
                            onClick={toggleMute}
                            aria-label={
                                isMuted
                                    ? isNL
                                        ? 'Geluid aan'
                                        : 'Unmute'
                                    : isNL
                                      ? 'Dempen'
                                      : 'Mute'
                            }
                            title={isMuted ? (isNL ? 'Geluid aan' : 'Unmute') : isNL ? 'Dempen' : 'Mute'}
                        >
                            {isMuted ? <IconVolumeOff size={18} /> : <IconVolume size={18} />}
                        </button>

                        <button
                            type="button"
                            className="ccb-video-btn"
                            onClick={toggleFullscreen}
                            aria-label={
                                isFullscreen
                                    ? isNL
                                        ? 'Volledig scherm sluiten'
                                        : 'Exit fullscreen'
                                    : isNL
                                      ? 'Volledig scherm'
                                      : 'Fullscreen'
                            }
                            title={isFullscreen ? (isNL ? 'Sluit volledig scherm' : 'Exit fullscreen') : isNL ? 'Volledig scherm' : 'Fullscreen'}
                        >
                            {isFullscreen ? <IconMinimize size={17} /> : <IconMaximize size={17} />}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
