import type { RecordingLevel, RecordingProgress, RecordingState } from 'electron/src/services/RecordingService';
import type { FinalizeRecordingResult } from 'electron/src/types/recordingArchive';
import { DEFAULT_TRANSCRIPTION_SETTINGS } from '../../../../electron/src/types/transcription';
import type { TranscriptionTextEvent, TranscriptionProgressEvent, TranscriptionSettings, RemoteConnectionStatus } from 'electron/src/types/transcription';
import type { SpeakerAnalysisProgressEvent } from 'electron/src/types/transcription';
import type { SummaryProgressEvent } from 'electron/src/types/sessions';
import type { SummaryModelStatus } from 'electron/src/types/summaryModel';
import { UI_PREFERENCE_DEFAULTS, type UiPreferenceKey, type UiPreferenceValueMap } from '../../../../electron/src/types/uiPreferences';
import type { WhisperModelDownloadProgress } from 'electron/src/types/whisper';
import type { RendererAdapter } from '../rendererAdapter';

interface AdapterListeners {
    transcribeText: Set<(event: TranscriptionTextEvent) => void>;
    transcribeProgress: Set<(event: TranscriptionProgressEvent) => void>;
    transcribeLog: Set<(line: string) => void>;
    recordingState: Set<(state: RecordingState) => void>;
    recordingProgress: Set<(progress: RecordingProgress) => void>;
    recordingLevel: Set<(level: RecordingLevel) => void>;
    recordingFinished: Set<(result: FinalizeRecordingResult) => void>;
    recordingError: Set<(payload: { message: string }) => void>;
    modelDownloadProgress: Set<(payload: WhisperModelDownloadProgress) => void>;
    speakerAnalysisProgress: Set<(event: SpeakerAnalysisProgressEvent) => void>;
    summaryProgress: Set<(event: SummaryProgressEvent) => void>;
    summaryModel: Set<(event: SummaryModelStatus) => void>;
}

export interface FakeRendererAdapterController {
    adapter: RendererAdapter;
    get activeListenerCount(): number;
    get transcriptionSettings(): TranscriptionSettings;
    get remoteConnectionStatus(): RemoteConnectionStatus;
    emitTranscribeText: (event: TranscriptionTextEvent) => void;
    emitTranscribeProgress: (event: TranscriptionProgressEvent) => void;
    emitTranscribeLog: (line: string) => void;
    emitModelDownloadProgress: (progress: WhisperModelDownloadProgress) => void;
}

const subscribe = <T>(listeners: Set<(payload: T) => void>, callback: (payload: T) => void): (() => void) => {
    listeners.add(callback);

    return () => {
        listeners.delete(callback);
    };
};

export const createFakeRendererAdapter = (
    overrides: Partial<RendererAdapter> = {},
): FakeRendererAdapterController => {
    const listeners: AdapterListeners = {
        transcribeText: new Set(),
        transcribeProgress: new Set(),
        transcribeLog: new Set(),
        recordingState: new Set(),
        recordingProgress: new Set(),
        recordingLevel: new Set(),
        recordingFinished: new Set(),
        recordingError: new Set(),
        modelDownloadProgress: new Set(),
        speakerAnalysisProgress: new Set(),
        summaryProgress: new Set(),
        summaryModel: new Set(),
    };
    const unavailable = (): Promise<never> => Promise.reject(
        new Error('Not configured in fake renderer adapter'),
    );
    let transcriptionSettings: TranscriptionSettings = DEFAULT_TRANSCRIPTION_SETTINGS;
    let remoteConnectionStatus: RemoteConnectionStatus = {
        baseUrl: DEFAULT_TRANSCRIPTION_SETTINGS.remote.baseUrl,
        hasApiKey: false,
        encryptionAvailable: true,
    };
    const adapter: RendererAdapter = {
        obsidian: {
            getOptions: () => Promise.resolve({ folder: null, plain: false, timestamped: true }),
            chooseFolder: () => Promise.resolve(null),
            saveOptions: unavailable,
            exportNote: unavailable,
            openNote: unavailable,
        },
        runtimePlatform: 'linux',
        listSessions: () => Promise.resolve([]),
        getSession: unavailable,
        getPlaybackUrl: (session, mode) => mode === 'optimized' ? session.audioOptimizedWavPath ?? '' : session.audioWavPath,
        getWaveformPeaks: unavailable,
        setActiveSession: () => Promise.resolve(true),
        deleteSession: () => Promise.resolve(true),
        importAudio: () => Promise.resolve(null),
        importDroppedAudio: () => Promise.resolve(null),
        optimizeAudio: unavailable,
        setTranscriptDuplicateFilter: unavailable,
        generateSummary: unavailable,
        getSummaryModelStatus: () => Promise.resolve({ state: 'missing', model: 'Qwen3-4B', totalBytes: 2497281120, downloadedBytes: 0 }),
        downloadSummaryModel: unavailable,
        cancelSummaryModelDownload: unavailable,
        onSummaryModelChanged: (callback) => subscribe(listeners.summaryModel, callback),
        stopSummary: () => Promise.resolve(false),
        analyzeSpeakers: unavailable,
        stopSpeakerAnalysis: () => Promise.resolve(false),
        getSpeakerAssets: () => Promise.resolve({ ready: false, gpuBackend: null }),
        prepareSpeakerAssets: unavailable,
        renameSpeaker: unavailable,
        assignSpeaker: unavailable,
        mergeSpeakers: unavailable,
        revealSessionFolder: () => Promise.resolve(true),
        transcribe: () => Promise.resolve(''),
        transcribeSession: unavailable,
        stopTranscription: () => Promise.resolve(false),
        saveTranscriptionSettings: (settings) => {
            transcriptionSettings = settings;
            return Promise.resolve(settings);
        },
        getRemoteConnectionStatus: () => Promise.resolve(remoteConnectionStatus),
        saveRemoteConnection: (input) => {
            remoteConnectionStatus = {
                ...remoteConnectionStatus,
                baseUrl: input.baseUrl,
                hasApiKey: input.apiKey === undefined ? remoteConnectionStatus.hasApiKey : input.apiKey.length > 0,
            };
            transcriptionSettings = {
                ...transcriptionSettings,
                remote: { ...transcriptionSettings.remote, baseUrl: input.baseUrl },
            };
            return Promise.resolve(remoteConnectionStatus);
        },
        testRemoteConnection: () => Promise.resolve({ ok: true, message: 'Connection test succeeded.' }),
        saveText: () => Promise.resolve({ ok: true }),
        startSystemRecording: unavailable,
        stopSystemRecording: unavailable,
        listRecoverableRecordings: () => Promise.resolve([]),
        recoverRecording: unavailable,
        discardRecording: unavailable,
        getRecordingState: () => Promise.resolve('idle'),
        getRecordingPermissionStatus: () => Promise.resolve('unknown'),
        openRecordingPreferences: () => Promise.resolve(false),
        isRecordingAvailable: () => Promise.resolve(false),
        listRecordingDevices: () => Promise.resolve([]),
        revealDevAppInFinder: () => Promise.resolve(false),
        getWhisperModels: () => Promise.resolve([]),
        downloadWhisperModel: () => Promise.resolve(),
        cancelWhisperModelDownload: () => Promise.resolve(),
        importWhisperModelFromFile: () => Promise.resolve(null),
        openDevTools: () => Promise.resolve(true),
        getUiPreference: <K extends UiPreferenceKey>(key: K) => {
            if (key === 'transcriptionSettings') return Promise.resolve(transcriptionSettings as UiPreferenceValueMap[K]);
            return Promise.resolve((key === 'speakerLabelsEnabled' ? false : UI_PREFERENCE_DEFAULTS[key]) as UiPreferenceValueMap[K]);
        },
        setUiPreference: <K extends UiPreferenceKey>(
            key: K,
            value: UiPreferenceValueMap[K],
        ) => {
            if (key === 'transcriptionSettings') transcriptionSettings = value as TranscriptionSettings;
            return Promise.resolve(value);
        },
        onTranscribeText: (callback) => subscribe(listeners.transcribeText, callback),
        onTranscribeProgress: (callback) => subscribe(listeners.transcribeProgress, callback),
        onTranscribeLog: (callback) => subscribe(listeners.transcribeLog, callback),
        onSpeakerAnalysisProgress: (callback) => subscribe(listeners.speakerAnalysisProgress, callback),
        onSummaryProgress: (callback) => subscribe(listeners.summaryProgress, callback),
        onRecordingState: (callback) => subscribe(listeners.recordingState, callback),
        onRecordingProgress: (callback) => subscribe(listeners.recordingProgress, callback),
        onRecordingLevel: (callback) => subscribe(listeners.recordingLevel, callback),
        onRecordingFinished: (callback) => subscribe(listeners.recordingFinished, callback),
        onRecordingError: (callback) => subscribe(listeners.recordingError, callback),
        onWhisperModelDownloadProgress: (callback) => subscribe(listeners.modelDownloadProgress, callback),
        ...overrides,
    };

    return {
        adapter,
        get transcriptionSettings() {
            return transcriptionSettings;
        },
        get remoteConnectionStatus() {
            return remoteConnectionStatus;
        },
        get activeListenerCount() {
            return listeners.transcribeText.size +
                listeners.transcribeProgress.size +
                listeners.transcribeLog.size +
                listeners.recordingState.size +
                listeners.recordingProgress.size +
                listeners.recordingLevel.size +
                listeners.recordingFinished.size +
                listeners.recordingError.size +
                listeners.modelDownloadProgress.size +
                listeners.speakerAnalysisProgress.size +
                listeners.summaryProgress.size + listeners.summaryModel.size;
        },
        emitTranscribeText: (chunk) => listeners.transcribeText.forEach((callback) => callback(chunk)),
        emitTranscribeProgress: (value) => listeners.transcribeProgress.forEach((callback) => callback(value)),
        emitTranscribeLog: (line) => listeners.transcribeLog.forEach((callback) => callback(line)),
        emitModelDownloadProgress: (progress) => listeners.modelDownloadProgress.forEach((callback) => callback(progress)),
    };
};
