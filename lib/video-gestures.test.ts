import { describe, expect, test } from 'bun:test';
import {
    createInitialTapGestureState,
    DOUBLE_TAP_WINDOW_MS,
    getTapZone,
    shouldChainSkipOnPointerDown,
} from './video-gestures';

describe('video tap gesture state machine', () => {
    test('uses generous 40% left/right zones and 20% center zone', () => {
        expect(getTapZone(0.1)).toBe('left');
        expect(getTapZone(0.39)).toBe('left');
        expect(getTapZone(0.45)).toBe('center');
        expect(getTapZone(0.55)).toBe('center');
        expect(getTapZone(0.61)).toBe('right');
        expect(getTapZone(0.9)).toBe('right');
    });

    test('chains double-tap on pointerDown BEFORE finger lifts so play/pause never fires mid-tap', () => {
        const state = createInitialTapGestureState();
        // Tap 1 UP at t=0 on right side -> pending single tap scheduled
        state.lastTapSide = 'right';
        state.lastTapAt = 0;
        state.hasPendingSingleTap = true;

        // Tap 2 DOWN at t=240ms (within 320ms window) -> immediately chains skip & cancels pause timer!
        expect(shouldChainSkipOnPointerDown(state, 'right', 240)).toBe(true);
        // Even if tap 2 lifts at t=340ms (past 320ms), timer was already cancelled on pointerDown!

        // Simulate tap 2 completed (+5s)
        state.hasPendingSingleTap = false;
        state.accumulatedSkip = 5;
        state.lastTapAt = 340;

        // Tap 3 DOWN 500ms later (within 800ms chain window) -> chains to +10s!
        expect(shouldChainSkipOnPointerDown(state, 'right', 840)).toBe(true);

        // Opposite side does not chain into right skip
        expect(shouldChainSkipOnPointerDown(state, 'left', 840)).toBe(false);

        // Center tap does not chain skip
        expect(shouldChainSkipOnPointerDown(state, 'center', 840)).toBe(false);
    });

    test('does not chain if elapsed exceeds double-tap window on first tap', () => {
        const state = createInitialTapGestureState();
        state.lastTapSide = 'left';
        state.lastTapAt = 0;
        state.hasPendingSingleTap = true;

        expect(shouldChainSkipOnPointerDown(state, 'left', DOUBLE_TAP_WINDOW_MS + 50)).toBe(false);
    });
});
