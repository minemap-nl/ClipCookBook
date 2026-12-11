'use client';

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { playAlarmSound, stopAlarmSound, unlockAlarmAudio } from '@/lib/timerAudio';

export function formatTimeRemaining(endTime: number, now: number, isNL: boolean): string {
    const remainingMs = endTime - now;
    if (remainingMs <= 0) return isNL ? 'Klaar!' : 'Done!';

    const totalSeconds = Math.floor(remainingMs / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours > 0) {
        return `${hours}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
    }
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

export function useRecipeTimers() {
    const [activeTimers, setActiveTimers] = useState<Record<string, number>>({});
    const [now, setNow] = useState<number>(() => Date.now());

    const startTimer = (id: string, msDuration: number) => {
        unlockAlarmAudio();
        const current = Date.now();
        setNow(current);
        setActiveTimers((prev) => ({ ...prev, [id]: current + msDuration }));
    };

    const stopTimer = (id: string) => {
        setActiveTimers((prev) => {
            const next = { ...prev };
            delete next[id];
            return next;
        });
    };

    useEffect(() => {
        if (Object.keys(activeTimers).length === 0) {
            stopAlarmSound();
            return;
        }

        const interval = setInterval(() => {
            const current = Date.now();
            setNow(current);

            const isRinging = Object.values(activeTimers).some((endTime) => endTime <= current);
            if (isRinging) {
                playAlarmSound();
            } else {
                stopAlarmSound();
            }
        }, 1000);

        return () => clearInterval(interval);
    }, [activeTimers]);

    useEffect(() => {
        return () => stopAlarmSound();
    }, []);

    return { activeTimers, now, startTimer, stopTimer };
}

interface TimerBarProps {
    activeTimers: Record<string, number>;
    now: number;
    isNL: boolean;
    onStop: (id: string) => void;
}

export default function TimerBar({ activeTimers, now, isNL, onStop }: TimerBarProps) {
    const entries = Object.entries(activeTimers);
    if (entries.length === 0 || typeof document === 'undefined') return null;

    return createPortal(
        <div
            role="status"
            aria-live="polite"
            style={{
                position: 'fixed',
                bottom: '20px',
                left: '50%',
                transform: 'translateX(-50%)',
                backgroundColor: 'var(--bg-card)',
                padding: '12px 20px',
                borderRadius: '30px',
                boxShadow: '0 8px 25px rgba(0,0,0,0.2)',
                border: '2px solid var(--primary-color)',
                display: 'flex',
                gap: '15px',
                zIndex: 9000,
                overflowX: 'auto',
                maxWidth: '90vw',
            }}
        >
            {entries.map(([id, endTime]) => (
                <div
                    key={id}
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        fontWeight: 'bold',
                        color: 'var(--primary-color)',
                        whiteSpace: 'nowrap',
                    }}
                >
                    <span style={{ fontSize: '1.2rem' }} aria-hidden>
                        ⏳
                    </span>
                    {endTime <= now ? (
                        <span
                            style={{
                                fontSize: '1.1rem',
                                fontWeight: 'bold',
                                color: '#B34A4A',
                                minWidth: '50px',
                                textAlign: 'center',
                                display: 'inline-block',
                                animation: 'pulse 1s infinite',
                            }}
                        >
                            {formatTimeRemaining(endTime, now, isNL)}
                        </span>
                    ) : (
                        <span
                            style={{
                                fontSize: '1.1rem',
                                fontVariantNumeric: 'tabular-nums',
                                minWidth: '50px',
                                textAlign: 'center',
                                display: 'inline-block',
                            }}
                        >
                            {formatTimeRemaining(endTime, now, isNL)}
                        </span>
                    )}
                    <button
                        type="button"
                        onClick={() => onStop(id)}
                        aria-label={isNL ? 'Stop timer' : 'Stop timer'}
                        style={{
                            background: 'rgba(255, 90, 95, 0.1)',
                            border: 'none',
                            borderRadius: '50%',
                            width: '24px',
                            height: '24px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'var(--primary-color)',
                            cursor: 'pointer',
                            marginLeft: '4px',
                        }}
                    >
                        ✕
                    </button>
                </div>
            ))}
        </div>,
        document.body
    );
}
