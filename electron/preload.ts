import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { ObsidianApi } from './src/types/obsidian';
import type { RecordingStartOptions } from './src/services/RecordingService';
import type { FinalizeRecordingResult, RecoverableRecording, StartRecordingResult } from './src/types/recordingArchive';
import type {
    TranscribeOpts, SessionTranscribeOpts, TranscriptionTextEvent, TranscriptionProgressEvent, TranscribeResult,
    TranscriptionSettings, RemoteConnectionInput, RemoteConnectionStatus, RemoteConnectionTestResult,
} from './src/types/transcription';
import type { UiPreferenceKey, UiPreferenceValueMap } from './src/types/uiPreferences';
import type { SessionDetails, SessionRawSpan, SessionSpeakerAssignment, SummaryGenerationResult, SummaryProgressEvent } from './src/types/sessions';
import type { SessionAudioMode, SessionWaveformPeaks } from './src/types/sessions';
import type { RecordingSummaryOptions } from './src/types/summaryOptions';
import type { SummaryModelStatus } from './src/types/summaryModel';
import type { AnalyzeSpeakersOptions, SpeakerAnalysisProgressEvent } from './src/types/transcription';

type WhisperModelDownloadProgressPayload = {
    name: string;
    percent: number | null;
    downloadedBytes: number;
    totalBytes: number | null;
};

contextBridge.exposeInMainWorld('api', {
    runtime: {
        platform: process.platform,
    },
    sessions: {
        list: () => ipcRenderer.invoke('sessions:list'),
        get: (sessionId: string) => ipcRenderer.invoke('sessions:get', sessionId),
        getWaveformPeaks: (sessionId: string, mode: SessionAudioMode): Promise<SessionWaveformPeaks> =>
            ipcRenderer.invoke('sessions:get-waveform-peaks', sessionId, mode),
        setActive: (sessionId: string | null) => ipcRenderer.invoke('sessions:set-active', sessionId),
        delete: (sessionId: string) => ipcRenderer.invoke('sessions:delete', sessionId),
        importAudio: () => ipcRenderer.invoke('sessions:import-audio'),
        importDroppedAudio: async (file: File): Promise<SessionDetails | null> => {
            const filePath = webUtils.getPathForFile(file);

            return filePath ? ipcRenderer.invoke('sessions:import-dropped-audio', filePath) as Promise<SessionDetails> : null;
        },
        optimizeAudio: (sessionId: string, mode?: 'original' | 'optimized') => ipcRenderer.invoke('sessions:optimize-audio', sessionId, mode),
        setTranscriptDuplicateFilter: (sessionId: string, enabled: boolean) =>
            ipcRenderer.invoke('sessions:set-transcript-duplicate-filter', sessionId, enabled),
        analyzeSpeakers: (sessionId: string, options: AnalyzeSpeakersOptions) =>
            ipcRenderer.invoke('sessions:analyze-speakers', sessionId, options),
        stopSpeakerAnalysis: () => ipcRenderer.invoke('sessions:stop-speaker-analysis'),
        generateSummary: (sessionId: string, options?: RecordingSummaryOptions): Promise<SummaryGenerationResult> =>
            ipcRenderer.invoke('sessions:generate-summary', sessionId, options),
        stopSummary: (): Promise<boolean> => ipcRenderer.invoke('sessions:stop-summary'),
        getSpeakerAssets: () => ipcRenderer.invoke('sessions:get-speaker-assets'),
        prepareSpeakerAssets: () => ipcRenderer.invoke('sessions:prepare-speaker-assets'),
        renameSpeaker: (sessionId: string, speakerId: string, name: string) =>
            ipcRenderer.invoke('sessions:rename-speaker', sessionId, speakerId, name),
        assignSpeaker: (sessionId: string, span: SessionRawSpan | SessionSpeakerAssignment, speakerId: string | null) =>
            ipcRenderer.invoke('sessions:assign-speaker', sessionId, span, speakerId),
        mergeSpeakers: (sessionId: string, sourceId: string | null, targetId: string | null) =>
            ipcRenderer.invoke('sessions:merge-speakers', sessionId, sourceId, targetId),
        revealFolder: (sessionId: string) => ipcRenderer.invoke('sessions:reveal-folder', sessionId),
    },
    obsidian: {
        getOptions: () => ipcRenderer.invoke('obsidian:get-options'),
        chooseFolder: () => ipcRenderer.invoke('obsidian:choose-folder'),
        saveOptions: (options) => ipcRenderer.invoke('obsidian:save-options', options),
        exportNote: (sessionId, title, markdown, newCopy) => ipcRenderer.invoke('obsidian:export-note', sessionId, title, markdown, newCopy),
        openNote: (sessionId) => ipcRenderer.invoke('obsidian:open-note', sessionId),
    } satisfies ObsidianApi,
    saveText: (content: string) => ipcRenderer.invoke('saveText', content),
    getSummaryModelStatus: (): Promise<SummaryModelStatus> => ipcRenderer.invoke('summary-model:status'),
    downloadSummaryModel: (): Promise<SummaryModelStatus> => ipcRenderer.invoke('summary-model:download'),
    cancelSummaryModelDownload: (): Promise<SummaryModelStatus> => ipcRenderer.invoke('summary-model:cancel-download'),
    onSummaryModelChanged: (cb: (status: SummaryModelStatus) => void) => {
        const handler = (_e: unknown, status: SummaryModelStatus) => cb(status);
        ipcRenderer.on('summary-model:changed', handler);
        return () => ipcRenderer.removeListener('summary-model:changed', handler);
    },
    startSystemRecording: (options?: RecordingStartOptions): Promise<StartRecordingResult> => ipcRenderer.invoke('recording:start', options),
    stopSystemRecording: (): Promise<FinalizeRecordingResult> => ipcRenderer.invoke('recording:stop'),
    listRecoverableRecordings: (): Promise<RecoverableRecording[]> => ipcRenderer.invoke('recording:list-recoverable'),
    recoverRecording: (recordingId: string): Promise<FinalizeRecordingResult> => ipcRenderer.invoke('recording:recover', recordingId),
    discardRecording: (recordingId: string): Promise<boolean> => ipcRenderer.invoke('recording:discard', recordingId),
    getRecordingState: () => ipcRenderer.invoke('recording:get-state'),
    getRecordingPermissionStatus: () => ipcRenderer.invoke('recording:get-permission-status'),
    openRecordingPreferences: () => ipcRenderer.invoke('recording:open-permission-preferences'),
    isRecordingAvailable: () => ipcRenderer.invoke('recording:is-available'),
    listRecordingDevices: () => ipcRenderer.invoke('recording:list-devices'),
    revealDevAppInFinder: () => ipcRenderer.invoke('recording:reveal-dev-app'),
    transcribeStream: (audioPath: string, opts: TranscribeOpts): Promise<TranscribeResult> =>
        ipcRenderer.invoke('transcribeStream', audioPath, opts),
    transcribeSession: (sessionId: string, opts: SessionTranscribeOpts) => ipcRenderer.invoke('transcribe:session', sessionId, opts),
    stopTranscription: () => ipcRenderer.invoke('stop-transcription'),
    saveTranscriptionSettings: (settings: TranscriptionSettings): Promise<TranscriptionSettings> =>
        ipcRenderer.invoke('transcription:save-settings', settings),
    getRemoteConnectionStatus: (): Promise<RemoteConnectionStatus> => ipcRenderer.invoke('transcription:remote-status'),
    saveRemoteConnection: (input: RemoteConnectionInput): Promise<RemoteConnectionStatus> =>
        ipcRenderer.invoke('transcription:remote-save', input),
    testRemoteConnection: (input: RemoteConnectionInput, settings: TranscriptionSettings): Promise<RemoteConnectionTestResult> =>
        ipcRenderer.invoke('transcription:remote-test', input, settings),
    getWhisperModels: () => ipcRenderer.invoke('whisper-models:list'),
    downloadWhisperModel: (modelName: string) => ipcRenderer.invoke('whisper-models:download', modelName),
    cancelWhisperModelDownload: (modelName: string) => ipcRenderer.invoke('whisper-models:cancel-download', modelName),
    importWhisperModelFromFile: () => ipcRenderer.invoke('whisper-models:import-from-file'),
    openDevTools: () => ipcRenderer.invoke('debug:open-devtools'),
    getUiPreference: <K extends UiPreferenceKey>(key: K): Promise<UiPreferenceValueMap[K]> =>
        ipcRenderer.invoke('ui-preferences:get', key),
    setUiPreference: <K extends UiPreferenceKey>(
        key: K,
        value: UiPreferenceValueMap[K],
    ): Promise<UiPreferenceValueMap[K]> =>
        ipcRenderer.invoke('ui-preferences:set', key, value),
    onTranscribeText: (cb: (event: TranscriptionTextEvent) => void) => {
        const handler = (_e: unknown, event: TranscriptionTextEvent) => cb(event);

        ipcRenderer.on('transcribe:progress', handler);

        return () => ipcRenderer.removeListener('transcribe:progress', handler);
    },
    onTranscribeProgressValue: (cb: (event: TranscriptionProgressEvent) => void) => {
        const handler = (_e: unknown, event: TranscriptionProgressEvent) => cb(event);

        ipcRenderer.on('transcribe:progress-percent', handler);

        return () => ipcRenderer.removeListener('transcribe:progress-percent', handler);
    },
    onTranscribeLog: (cb: (line: string) => void) => {
        const handler = (_e: unknown, line: string) => cb(line);

        ipcRenderer.on('transcribe:log', handler);

        return () => ipcRenderer.removeListener('transcribe:log', handler);
    },
    onSpeakerAnalysisProgress: (cb: (event: SpeakerAnalysisProgressEvent) => void) => {
        const handler = (_e: unknown, event: SpeakerAnalysisProgressEvent) => cb(event);

        ipcRenderer.on('sessions:speaker-analysis-progress', handler);

        return () => ipcRenderer.removeListener('sessions:speaker-analysis-progress', handler);
    },
    onSummaryProgress: (cb: (event: SummaryProgressEvent) => void) => {
        const handler = (_e: unknown, event: SummaryProgressEvent) => cb(event);
        ipcRenderer.on('sessions:summary-progress', handler);
        return () => ipcRenderer.removeListener('sessions:summary-progress', handler);
    },
    onRecordingState: (cb: (state: string) => void) => {
        const handler = (_e: unknown, state: string) => cb(state);

        ipcRenderer.on('recording:state', handler);

        return () => ipcRenderer.removeListener('recording:state', handler);
    },
    onRecordingProgress: (cb: (progress: unknown) => void) => {
        const handler = (_e: unknown, progress: unknown) => cb(progress);

        ipcRenderer.on('recording:progress', handler);

        return () => ipcRenderer.removeListener('recording:progress', handler);
    },
    onRecordingLevel: (cb: (level: unknown) => void) => {
        const handler = (_e: unknown, level: unknown) => cb(level);

        ipcRenderer.on('recording:level', handler);

        return () => ipcRenderer.removeListener('recording:level', handler);
    },
    onRecordingFinished: (cb: (result: FinalizeRecordingResult) => void) => {
        const handler = (_e: unknown, result: FinalizeRecordingResult) => cb(result);

        ipcRenderer.on('recording:finished', handler);

        return () => ipcRenderer.removeListener('recording:finished', handler);
    },
    onRecordingError: (cb: (payload: { message: string }) => void) => {
        const handler = (_e: unknown, payload: { message: string }) => cb(payload);

        ipcRenderer.on('recording:error', handler);

        return () => ipcRenderer.removeListener('recording:error', handler);
    },
    onWhisperModelDownloadProgress: (
        cb: (payload: WhisperModelDownloadProgressPayload) => void,
    ) => {
        const handler = (
            _e: unknown,
            payload: WhisperModelDownloadProgressPayload,
        ) => cb(payload);

        ipcRenderer.on('whisper-models:download-progress', handler);

        return () => ipcRenderer.removeListener('whisper-models:download-progress', handler);
    },
});
