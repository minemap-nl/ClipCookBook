'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { SafeVideo } from '@/components/SafeMedia';
import { useI18n } from '@/lib/i18n';
import {
    createInitialTapGestureState,
    DOUBLE_TAP_WINDOW_MS,
    getTapZone,
    shouldChainSkipOnPointerDown,
    type TapZone,
} from '@/lib/video-gestures';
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
const HOLD_FOR_2X_MS = 380;
const MOVE_CANCEL_PX = 12;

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
    const stageRef = useRef<HTMLDivElement | null>(null);
    const innerVideoRef = useRef<HTMLVideoElement | null>(null);

    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [isMuted, setIsMuted] = useState(false);
    const [speedIdx, setSpeedIdx] = useState(0);
    const [isFullscreen, setIsFullscreen] = useState(false);

    // Gesture feedback UI state
    const [seekOverlay, setSeekOverlay] = useState<{ side: 'left' | 'right'; seconds: number; key: number } | null>(
        null
    );
    const [isHolding2x, setIsHolding2x] = useState(false);

    // Gesture tracking refs (never read during render)
    const singleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const seekOverlayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const gestureStateRef = useRef(createInitialTapGestureState());
    const pointerDownRef = useRef<{
        x: number;
        y: number;
        moved: boolean;
        zone: TapZone;
        isChainedSkip: boolean;
    } | null>(null);
    const holdActiveRef = useRef(false);
    const preHoldRateRef = useRef<number>(1);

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
        return () => {
            document.removeEventListener('fullscreenchange', onFsChange);
            if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current);
            if (seekOverlayTimerRef.current) clearTimeout(seekOverlayTimerRef.current);
            if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
        };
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

    const skipBy = useCallback(
        (deltaSeconds: number) => {
            const v = innerVideoRef.current;
            if (!v) return;
            const maxDur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
            const next = Math.max(0, Math.min(maxDur || Infinity, v.currentTime + deltaSeconds));
            v.currentTime = next;
            setCurrentTime(next);
            onTimeUpdate?.(next);
        },
        [onTimeUpdate]
    );

    const showSeekFeedback = useCallback((side: 'left' | 'right', totalSeconds: number) => {
        setSeekOverlay({ side, seconds: totalSeconds, key: Date.now() });
        if (seekOverlayTimerRef.current) clearTimeout(seekOverlayTimerRef.current);
        seekOverlayTimerRef.current = setTimeout(() => {
            setSeekOverlay(null);
            gestureStateRef.current.accumulatedSkip = 0;
            gestureStateRef.current.lastTapSide = null;
        }, 850);
    }, []);

    const endHold2x = useCallback(() => {
        if (holdTimerRef.current) {
            clearTimeout(holdTimerRef.current);
            holdTimerRef.current = null;
        }
        if (holdActiveRef.current) {
            holdActiveRef.current = false;
            setIsHolding2x(false);
            const v = innerVideoRef.current;
            if (v) {
                v.playbackRate = preHoldRateRef.current;
            }
        }
    }, []);

    const computeZone = (clientX: number): TapZone => {
        const stage = stageRef.current;
        if (!stage) return 'center';
        const rect = stage.getBoundingClientRect();
        const ratio = rect.width > 0 ? (clientX - rect.left) / rect.width : 0.5;
        return getTapZone(ratio);
    };

    const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const zone = computeZone(e.clientX);
        const now = Date.now();
        const isChainedSkip = shouldChainSkipOnPointerDown(gestureStateRef.current, zone, now);

        if (isChainedSkip) {
            // Cancel pending single-tap play/pause IMMEDIATELY on pointerDown so it can never fire mid-tap!
            if (singleTapTimerRef.current) {
                clearTimeout(singleTapTimerRef.current);
                singleTapTimerRef.current = null;
            }
            gestureStateRef.current.hasPendingSingleTap = false;
        }

        pointerDownRef.current = { x: e.clientX, y: e.clientY, moved: false, zone, isChainedSkip };

        if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
        if (!isChainedSkip) {
            holdTimerRef.current = setTimeout(() => {
                const v = innerVideoRef.current;
                if (!v || v.paused || v.ended) return;
                if (pointerDownRef.current?.moved) return;
                if (singleTapTimerRef.current) {
                    clearTimeout(singleTapTimerRef.current);
                    singleTapTimerRef.current = null;
                    gestureStateRef.current.hasPendingSingleTap = false;
                }
                preHoldRateRef.current = v.playbackRate;
                v.playbackRate = 2;
                holdActiveRef.current = true;
                setIsHolding2x(true);
            }, HOLD_FOR_2X_MS);
        }
    };

    const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const down = pointerDownRef.current;
        if (!down) return;
        if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > MOVE_CANCEL_PX) {
            down.moved = true;
            if (holdTimerRef.current) {
                clearTimeout(holdTimerRef.current);
                holdTimerRef.current = null;
            }
        }
    };

    const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const down = pointerDownRef.current;
        pointerDownRef.current = null;

        if (holdActiveRef.current) {
            endHold2x();
            return;
        }
        if (holdTimerRef.current) {
            clearTimeout(holdTimerRef.current);
            holdTimerRef.current = null;
        }
        if (down?.moved) return;

        const zone = down?.zone ?? computeZone(e.clientX);
        const now = Date.now();

        if (down?.isChainedSkip && (zone === 'left' || zone === 'right')) {
            gestureStateRef.current.accumulatedSkip += 5;
            gestureStateRef.current.lastTapSide = zone;
            gestureStateRef.current.lastTapAt = now;
            gestureStateRef.current.hasPendingSingleTap = false;
            skipBy(zone === 'left' ? -5 : 5);
            showSeekFeedback(zone, gestureStateRef.current.accumulatedSkip);
            return;
        }

        if (zone === 'center') {
            if (singleTapTimerRef.current) {
                clearTimeout(singleTapTimerRef.current);
                singleTapTimerRef.current = null;
            }
            gestureStateRef.current.lastTapSide = null;
            gestureStateRef.current.accumulatedSkip = 0;
            gestureStateRef.current.hasPendingSingleTap = false;
            togglePlay();
            return;
        }

        // First tap on left/right side: wait DOUBLE_TAP_WINDOW_MS to distinguish from double-tap seek
        gestureStateRef.current.lastTapSide = zone;
        gestureStateRef.current.lastTapAt = now;
        gestureStateRef.current.accumulatedSkip = 0;
        gestureStateRef.current.hasPendingSingleTap = true;
        if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = setTimeout(() => {
            singleTapTimerRef.current = null;
            gestureStateRef.current.hasPendingSingleTap = false;
            if (gestureStateRef.current.accumulatedSkip === 0) {
                togglePlay();
            }
        }, DOUBLE_TAP_WINDOW_MS);
    };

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
        if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
        if (e.key === ' ' || e.key.toLowerCase() === 'k') {
            e.preventDefault();
            togglePlay();
        } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            skipBy(-5);
            showSeekFeedback('left', 5);
        } else if (e.key === 'ArrowRight') {
            e.preventDefault();
            skipBy(5);
            showSeekFeedback('right', 5);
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
            <div
                ref={stageRef}
                className="ccb-video-stage"
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={handleStagePointerUp}
                onPointerCancel={endHold2x}
                onPointerLeave={endHold2x}
                onContextMenu={(e) => {
                    if (holdActiveRef.current) e.preventDefault();
                }}
            >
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
                    onPause={() => {
                        setIsPlaying(false);
                        endHold2x();
                    }}
                    onEnded={() => {
                        setIsPlaying(false);
                        endHold2x();
                    }}
                    onVolumeChange={(e) => setIsMuted(e.currentTarget.muted)}
                />

                {!isPlaying && !seekOverlay && (
                    <div className="ccb-video-play-overlay" aria-hidden>
                        <span className="ccb-video-play-pill">
                            <IconPlay size={26} />
                        </span>
                    </div>
                )}

                {isHolding2x && (
                    <div className="ccb-video-hold-badge" aria-live="polite">
                        2× ▸▸
                    </div>
                )}

                {seekOverlay && (
                    <div
                        key={seekOverlay.key}
                        className={`ccb-video-seek-badge ${
                            seekOverlay.side === 'left' ? 'ccb-video-seek-badge-left' : 'ccb-video-seek-badge-right'
                        }`}
                        aria-live="polite"
                    >
                        {seekOverlay.side === 'left' ? `« −${seekOverlay.seconds}s` : `+${seekOverlay.seconds}s »`}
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
                            className="ccb-video-btn ccb-video-btn-primary ccb-video-desktop-only"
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
                            className="ccb-video-btn ccb-video-desktop-only"
                            onClick={() => {
                                skipBy(-5);
                                showSeekFeedback('left', 5);
                            }}
                            aria-label={isNL ? '5 seconden terug' : 'Rewind 5 seconds'}
                            title={isNL ? '5 sec terug (of 2× links tikken)' : 'Back 5s (or double-tap left)'}
                        >
                            <IconRewind5 size={18} />
                        </button>

                        <button
                            type="button"
                            className="ccb-video-btn ccb-video-desktop-only"
                            onClick={() => {
                                skipBy(5);
                                showSeekFeedback('right', 5);
                            }}
                            aria-label={isNL ? '5 seconden vooruit' : 'Forward 5 seconds'}
                            title={isNL ? '5 sec vooruit (of 2× rechts tikken)' : 'Forward 5s (or double-tap right)'}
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
                            title={isNL ? 'Afspeelsnelheid wijzigen (of houd video ingedrukt voor 2×)' : 'Change playback speed (or press & hold video for 2×)'}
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
