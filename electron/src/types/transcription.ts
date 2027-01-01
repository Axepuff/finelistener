import type { WhisperModelName } from './whisper';
import type { RecordingSource, SessionTranscriptSegmentV1 } from './sessions';

export type TranscriptionMode = 'local' | 'remote';
export type TranscriptionApiType = 'whisper-cpp';

export interface TranscriptionLocalSettings {
    language: string;
    model: WhisperModelName;
    useCustomModelFile: boolean;
    customModelFilePath: string | null;
    maxContext: number | null;
    maxLen: number | null;
    splitOnWord: boolean;
    useVad: boolean;
    microphoneGateEnabled: boolean;
}

export interface TranscriptionRemoteSettings {
    baseUrl: string;
    language: string;
    maxContext: number | null;
    maxLen: number | null;
    splitOnWord: boolean;
    useVad: boolean;
    microphoneGateEnabled: boolean;
}

export interface TranscriptionSettings {
    mode: TranscriptionMode;
    apiType: TranscriptionApiType;
    local: TranscriptionLocalSettings;
    remote: TranscriptionRemoteSettings;
}

export interface StructuredTranscriptionResult {
    text: string;
    segments?: SessionTranscriptSegmentV1[];
}

export type TranscribeResult = string | StructuredTranscriptionResult;

export const DEFAULT_TRANSCRIPTION_SETTINGS: TranscriptionSettings = {
    mode: 'local',
    apiType: 'whisper-cpp',
    local: {
        language: 'ru',
        model: 'large',
        useCustomModelFile: false,
        customModelFilePath: null,
        maxContext: null,
        maxLen: null,
        splitOnWord: true,
        useVad: true,
        microphoneGateEnabled: true,
    },
    remote: {
        baseUrl: 'http://127.0.0.1:8000',
        language: 'ru',
        maxContext: null,
        maxLen: null,
        splitOnWord: true,
        useVad: true,
        microphoneGateEnabled: true,
    },
};

export interface RemoteConnectionInput {
    baseUrl: string;
    apiKey?: string;
}

export interface RemoteConnectionStatus {
    baseUrl: string;
    hasApiKey: boolean;
    encryptionAvailable: boolean;
}

export interface RemoteConnectionTestResult {
    ok: boolean;
    message: string;
}

const isHttpServerUrl = (value: string): boolean => {
    try {
        const url = new URL(value);
        return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
    } catch {
        return false;
    }
};

export const isRemoteConnectionInput = (value: unknown): value is RemoteConnectionInput => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const input = value as Record<string, unknown>;
    if (typeof input.baseUrl !== 'string' || input.apiKey !== undefined && typeof input.apiKey !== 'string') return false;
    return isHttpServerUrl(input.baseUrl);
};

export type Segment = { start: number; end: number };

export interface TranscribeOpts {
    runId: number;
    language: string;
    mode?: TranscriptionMode;
    model?: WhisperModelName;
    /**
     * Optional persisted session id. If provided, the app will store the resulting transcript into the session folder.
     */
    sessionId?: string;
    /**
     * Absolute path to a custom whisper.cpp model file copied into the app user models directory.
     * If provided, takes precedence over `model`.
     */
    modelPath?: string;
    maxContext?: number;
    maxLen?: number;
    splitOnWord?: boolean;
    useVad?: boolean;
    useGpu?: boolean;
    vadModelPath?: string;
    segment?: Segment;
    optimized?: boolean;
    microphoneGateEnabled?: boolean;
}

export interface TranscriptionTextEvent {
    runId: number;
    chunk: string;
    reset?: boolean;
    source?: RecordingSource;
    offsetSec?: number;
}

export interface TranscriptionProgressEvent {
    runId: number;
    value: number;
    source?: RecordingSource;
}

export interface SessionTranscribeOpts extends TranscribeOpts {
    retryFailed?: boolean;
    optimized?: boolean;
    hideDuplicateSpeech?: boolean;
    labelSpeakers?: boolean;
    speakerCount?: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const isNullableFiniteNumber = (value: unknown): value is number | null =>
    value === null || (typeof value === 'number' && Number.isFinite(value));

const isRecognitionSettings = (value: unknown): boolean => {
    if (!isObject(value)) return false;
    return typeof value.language === 'string' && value.language.length > 0
        && isNullableFiniteNumber(value.maxContext) && isNullableFiniteNumber(value.maxLen)
        && typeof value.splitOnWord === 'boolean' && typeof value.useVad === 'boolean'
        && typeof value.microphoneGateEnabled === 'boolean';
};

export const isTranscriptionSettings = (value: unknown): value is TranscriptionSettings => {
    if (!isObject(value) || value.mode !== 'local' && value.mode !== 'remote' || value.apiType !== 'whisper-cpp'
        || !isObject(value.local) || !isObject(value.remote)) return false;

    const local = value.local;
    const remote = value.remote;
    if (!isRecognitionSettings(local) || !isRecognitionSettings(remote)) return false;
    if (local.model !== 'large' && local.model !== 'base' && local.model !== 'small') return false;
    if (typeof local.useCustomModelFile !== 'boolean'
        || local.customModelFilePath !== null && typeof local.customModelFilePath !== 'string') return false;
    if (typeof remote.baseUrl !== 'string') return false;
    return isHttpServerUrl(remote.baseUrl);
};

// Pre-#119 persisted settings were flat Local settings. Accept them once and
// upgrade to the nested Local/Remote shape, keeping Remote defaults.
export const normalizeTranscriptionSettings = (value: unknown): TranscriptionSettings | null => {
    if (isTranscriptionSettings(value)) return value;
    if (!isObject(value)) return null;
    if (value.local !== undefined || value.remote !== undefined || value.mode !== undefined) return null;
    const legacy = value;
    const customModelFile = legacy.customModelFile;
    let customModelFilePath: string | null = null;
    if (typeof legacy.customModelFilePath === 'string') customModelFilePath = legacy.customModelFilePath;
    else if (typeof customModelFile === 'string') customModelFilePath = customModelFile;
    else if (isObject(customModelFile) && typeof customModelFile.path === 'string') customModelFilePath = customModelFile.path;
    const local: TranscriptionLocalSettings = {
        language: typeof legacy.language === 'string' && legacy.language ? legacy.language : DEFAULT_TRANSCRIPTION_SETTINGS.local.language,
        model: legacy.model === 'large' || legacy.model === 'base' || legacy.model === 'small' ? legacy.model : DEFAULT_TRANSCRIPTION_SETTINGS.local.model,
        useCustomModelFile: typeof legacy.useCustomModelFile === 'boolean' ? legacy.useCustomModelFile : false,
        customModelFilePath,
        maxContext: isNullableFiniteNumber(legacy.maxContext) ? legacy.maxContext : null,
        maxLen: isNullableFiniteNumber(legacy.maxLen) ? legacy.maxLen : null,
        splitOnWord: typeof legacy.splitOnWord === 'boolean' ? legacy.splitOnWord : true,
        useVad: typeof legacy.useVad === 'boolean' ? legacy.useVad : true,
        microphoneGateEnabled: typeof legacy.microphoneGateEnabled === 'boolean' ? legacy.microphoneGateEnabled : true,
    };
    return {
        mode: 'local',
        apiType: 'whisper-cpp',
        local,
        remote: { ...DEFAULT_TRANSCRIPTION_SETTINGS.remote },
    };
};

export interface AnalyzeSpeakersOptions {
    compute?: SpeakerCompute;
    audioMode?: 'original' | 'optimized';
    recognitionRevision?: string;
    range?: Segment;
    speakerCount?: number;
}

export interface SpeakerAnalysisProgressEvent {
    sessionId: string;
    percent?: number;
    phase: 'preparing' | 'downloading' | 'converting' | 'analyzing' | 'saving';
    downloadedBytes?: number;
    totalBytes?: number;
}

export type SpeakerCompute = 'auto' | 'cpu' | 'gpu';
export type SpeakerGpuBackend = 'vulkan' | 'metal';

export interface SpeakerAssetStatus {
    ready: boolean;
    gpuBackend: SpeakerGpuBackend | null;
    gpuAvailable?: boolean;
    downloadBytes?: number;
    runtimeRevision?: string;
}

export const SPEAKER_ERROR_MESSAGES = {
    SPEAKER_ASSETS_UNAVAILABLE: 'Speaker components are unavailable. Prepare or repair the component and try again.',
    SPEAKER_GPU_UNAVAILABLE: 'GPU speaker analysis is unavailable. Select CPU or update your graphics driver.',
    SPEAKER_GPU_FAILED: 'GPU speaker analysis could not finish. Select CPU or check your graphics driver and retry.',
    SPEAKER_ANALYSIS_FAILED: 'Speaker analysis could not finish. Please try again.',
    SPEAKER_COUNT_UNSUPPORTED: 'Nemotron counts speakers automatically. Clear the exact speaker count and try again.',
} as const;

export type SpeakerErrorCode = keyof typeof SPEAKER_ERROR_MESSAGES;
