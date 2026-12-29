import type { SessionAudioMode } from './sessions';

export const playbackUrl = (sessionId: string, mode: SessionAudioMode): string =>
    `local-file://playback/${encodeURIComponent(sessionId)}/${mode}`;
