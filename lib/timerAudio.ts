let globalAlarmAudio: HTMLAudioElement | null = null;

function getAlarmAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined') return null;
    if (!globalAlarmAudio) {
        globalAlarmAudio = new Audio('/wekker_geluid.mp3');
        globalAlarmAudio.loop = true;
    }
    return globalAlarmAudio;
}

/** Unlocks audio playback on user gesture (required for iOS Safari). */
export function unlockAlarmAudio(): void {
    const audio = getAlarmAudio();
    if (!audio) return;
    audio
        .play()
        .then(() => {
            audio.pause();
            audio.currentTime = 0;
        })
        .catch(() => {});
}

export function playAlarmSound(): void {
    const audio = getAlarmAudio();
    if (audio && audio.paused) {
        audio.play().catch((e) => console.error('Audio play error', e));
    }
}

export function stopAlarmSound(): void {
    const audio = getAlarmAudio();
    if (audio && !audio.paused) {
        audio.pause();
        audio.currentTime = 0;
    }
}
