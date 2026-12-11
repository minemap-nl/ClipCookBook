export type TapZone = 'left' | 'center' | 'right';

export const DOUBLE_TAP_WINDOW_MS = 320;
export const MULTI_TAP_CHAIN_MS = 800;

/**
 * Classifies horizontal tap position across the video stage.
 * Uses wide 40% left/right zones and a 20% center zone so rapid double/triple taps
 * near the edges of a portrait video never accidentally drift into center play/pause.
 */
export function getTapZone(ratio: number): TapZone {
    if (ratio < 0.4) return 'left';
    if (ratio > 0.6) return 'right';
    return 'center';
}

export interface TapGestureState {
    lastTapSide: 'left' | 'right' | null;
    lastTapAt: number;
    accumulatedSkip: number;
    hasPendingSingleTap: boolean;
}

export function createInitialTapGestureState(): TapGestureState {
    return {
        lastTapSide: null,
        lastTapAt: 0,
        accumulatedSkip: 0,
        hasPendingSingleTap: false,
    };
}

/**
 * Evaluated on pointerDown so a second tap immediately cancels any pending single-tap
 * play/pause timer before the finger even lifts (prevents skip + accidental pause).
 */
export function shouldChainSkipOnPointerDown(
    state: TapGestureState,
    zone: TapZone,
    nowMs: number
): boolean {
    if (zone === 'center') return false;
    if (state.lastTapSide !== zone) return false;
    const elapsed = nowMs - state.lastTapAt;
    if (state.accumulatedSkip > 0) {
        return elapsed <= MULTI_TAP_CHAIN_MS;
    }
    return state.hasPendingSingleTap && elapsed <= DOUBLE_TAP_WINDOW_MS;
}
