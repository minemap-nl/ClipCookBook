'use client';

import React from 'react';
import { buildTimerRegex, parseTimeToMs } from '@/lib/timerParser';
import { formatScaledAmount } from '@/lib/recipe-helpers';
import { formatTimeRemaining } from '@/components/TimerBar';
import { IconClock } from '@/components/ui-icons';
import type { RecipeIngredient, RecipeStep } from '@/types/recipe';

interface RecipeViewContentProps {
    portions: number;
    targetPortions: number;
    onTargetPortionsChange: (next: number) => void;
    ingredients: RecipeIngredient[];
    steps: RecipeStep[];
    checkedItems: Record<number, boolean>;
    onToggleIngredient: (idx: number) => void;
    checkedSteps: Record<number, boolean>;
    onToggleStep: (idx: number) => void;
    activeTimers: Record<string, number>;
    now: number;
    onStartTimer: (id: string, ms: number) => void;
    onStopTimer: (id: string) => void;
    isNL: boolean;
    ingredientsLabel: string;
}

export default function RecipeViewContent({
    portions,
    targetPortions,
    onTargetPortionsChange,
    ingredients,
    steps,
    checkedItems,
    onToggleIngredient,
    checkedSteps,
    onToggleStep,
    activeTimers,
    now,
    onStartTimer,
    onStopTimer,
    isNL,
    ingredientsLabel,
}: RecipeViewContentProps) {
    const renderStepText = (text: string, stepIdx: number) => {
        const splitRegex = buildTimerRegex();
        if (!text.match(splitRegex)) return text;

        const parts = text.split(splitRegex);
        return (
            <>
                {parts.map((part, i) => {
                    const timerRegex = buildTimerRegex();
                    if (!part.match(timerRegex)) return <span key={i}>{part}</span>;

                    const ms = parseTimeToMs(part);
                    if (ms <= 0) return <span key={i}>{part}</span>;

                    const timerId = `${stepIdx}-${i}-${part}`;
                    const endTime = activeTimers[timerId];

                    if (endTime) {
                        return (
                            <span
                                key={i}
                                style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    backgroundColor: 'rgba(255, 90, 95, 0.12)',
                                    border: '1px solid var(--primary-color)',
                                    color: 'var(--primary-color)',
                                    padding: '2px 8px',
                                    borderRadius: '8px',
                                    margin: '0 4px',
                                    fontSize: '0.95em',
                                    fontWeight: 'bold',
                                    verticalAlign: 'baseline',
                                }}
                            >
                                <IconClock size={14} />{' '}
                                <span
                                    style={{
                                        fontWeight: 'bold',
                                        color: endTime <= now ? '#B34A4A' : 'inherit',
                                        fontVariantNumeric: 'tabular-nums',
                                        minWidth: '40px',
                                        textAlign: 'center',
                                        display: 'inline-block',
                                        animation: endTime <= now ? 'pulse 1s infinite' : undefined,
                                    }}
                                >
                                    {formatTimeRemaining(endTime, now, isNL)}
                                </span>
                                <button
                                    type="button"
                                    aria-label="Stop timer"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onStopTimer(timerId);
                                    }}
                                    style={{
                                        background: 'none',
                                        border: 'none',
                                        marginLeft: '6px',
                                        color: 'var(--primary-color)',
                                        cursor: 'pointer',
                                        fontWeight: 'bold',
                                    }}
                                >
                                    ✕
                                </button>
                            </span>
                        );
                    }

                    return (
                        <button
                            type="button"
                            key={i}
                            onClick={(e) => {
                                e.stopPropagation();
                                onStartTimer(timerId, ms);
                            }}
                            style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                background: 'var(--bg-secondary)',
                                border: '1px solid var(--secondary-color)',
                                color: 'var(--text-primary)',
                                padding: '2px 8px',
                                borderRadius: '8px',
                                cursor: 'pointer',
                                margin: '0 4px',
                                fontSize: '0.95em',
                                fontWeight: '600',
                                transition: 'var(--transition)',
                                verticalAlign: 'baseline',
                            }}
                        >
                            <IconClock size={14} /> {part}
                        </button>
                    );
                })}
            </>
        );
    };

    return (
        <>
            {/* Portie Regelaar */}
            <div
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '15px',
                    padding: '15px',
                    backgroundColor: 'var(--bg-secondary)',
                    borderRadius: 'var(--border-radius-sm)',
                    marginBottom: '30px',
                }}
            >
                <strong>{isNL ? 'Voor hoeveel personen?' : 'How many servings?'}</strong>
                <button
                    type="button"
                    className="btn btn-secondary"
                    aria-label={isNL ? 'Minder porties' : 'Decrease servings'}
                    onClick={() => onTargetPortionsChange(Math.max(1, targetPortions - 1))}
                    style={{ padding: '8px 12px' }}
                >
                    -
                </button>
                <span style={{ fontSize: '1.2rem', fontWeight: '600', minWidth: '30px', textAlign: 'center' }}>
                    {targetPortions}
                </span>
                <button
                    type="button"
                    className="btn btn-secondary"
                    aria-label={isNL ? 'Meer porties' : 'Increase servings'}
                    onClick={() => onTargetPortionsChange(targetPortions + 1)}
                    style={{ padding: '8px 12px' }}
                >
                    +
                </button>
            </div>

            {/* Ingrediënten */}
            <h2 style={{ borderBottom: '2px solid var(--border-color)', paddingBottom: '10px', marginBottom: '15px' }}>
                {ingredientsLabel}
            </h2>
            <ul style={{ listStyle: 'none', marginBottom: '40px' }}>
                {ingredients.map((ing, idx) => {
                    const checked = Boolean(checkedItems[idx]);
                    return (
                        <li
                            key={ing.id ?? idx}
                            onClick={() => onToggleIngredient(idx)}
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '12px',
                                padding: '12px 10px',
                                borderBottom: '1px solid var(--border-color)',
                                cursor: 'pointer',
                                transition: 'var(--transition)',
                                backgroundColor: checked ? 'var(--bg-checked)' : 'transparent',
                                color: checked ? 'var(--text-light)' : 'var(--text-primary)',
                            }}
                        >
                            <div
                                style={{
                                    width: '24px',
                                    height: '24px',
                                    borderRadius: '4px',
                                    border: `2px solid ${checked ? 'var(--primary-color)' : 'var(--border-color)'}`,
                                    backgroundColor: checked ? 'var(--primary-color)' : 'var(--bg-card)',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    flexShrink: 0,
                                }}
                            >
                                {checked && <span style={{ color: 'white', fontSize: '14px' }}>✓</span>}
                            </div>
                            <span style={{ fontSize: '1.05rem', textDecoration: checked ? 'line-through' : 'none' }}>
                                <strong>
                                    {formatScaledAmount(ing.amount, portions || 4, targetPortions, isNL)} {ing.unit}
                                </strong>{' '}
                                {ing.name}
                            </span>
                        </li>
                    );
                })}
            </ul>

            {/* Stappen */}
            <h2 style={{ borderBottom: '2px solid var(--border-color)', paddingBottom: '10px', marginBottom: '15px' }}>
                {isNL ? 'Bereidingswijze' : 'Preparation'}
            </h2>
            <ol style={{ paddingLeft: '20px', fontSize: '1.05rem', marginBottom: '40px', color: 'var(--text-secondary)' }}>
                {steps.map((step, idx) => {
                    const checked = Boolean(checkedSteps[idx]);
                    return (
                        <li
                            key={step.id ?? idx}
                            onClick={() => onToggleStep(idx)}
                            style={{
                                marginBottom: '16px',
                                lineHeight: '1.7',
                                cursor: 'pointer',
                                transition: 'var(--transition)',
                                opacity: checked ? 0.5 : 1,
                                textDecoration: checked ? 'line-through' : 'none',
                            }}
                        >
                            <span style={{ color: checked ? 'var(--text-light)' : 'var(--text-primary)' }}>
                                {renderStepText(step.description, idx)}
                            </span>
                        </li>
                    );
                })}
            </ol>
        </>
    );
}
