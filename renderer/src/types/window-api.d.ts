import type {
    RecordingLevel,
    RecordingProgress,
    RecordingStartOptions,
    RecordingState,
} from 'electron/src/services/RecordingService';
import type { FinalizeRecordingResult, RecoverableRecording, StartRecordingResult } from 'electron/src/types/recordingArchive';
import type { ObsidianApi } from 'electron/src/types/obsidian';
import type { RecordingDevice } from 'electron/src/services/capture/CaptureAdapter';
import type { ScreenRecordingPermissionStatus } from 'electron/src/services/capture/ScreenCaptureKitAdapter';
import type { SessionDetails, SessionListItem, SessionRawSpan, SessionSpeakerAssignment, SummaryGenerationResult, SummaryProgressEvent } from 'electron/src/types/sessions';
import type { SessionAudioMode, SessionWaveformPeaks } from 'electron/src/types/sessions';
import type { SummaryModelStatus } from 'electron/src/types/summaryModel';
import type { RecordingSummaryOptions } from 'electron/src/types/summaryOptions';
import type { AnalyzeSpeakersOptions, SpeakerAnalysisProgressEvent, SpeakerAssetStatus, TranscribeOpts, SessionTranscribeOpts, TranscriptionTextEvent, TranscriptionProgressEvent, TranscriptionSettings, RemoteConnectionInput, RemoteConnectionStatus, RemoteConnectionTestResult, TranscribeResult } from 'electron/src/types/transcription';
import type { UiPreferenceKey, UiPreferenceValueMap } from 'electron/src/types/uiPreferences';
import type { WhisperModelDownloadProgress, WhisperModelInfo, WhisperModelName } from 'electron/src/types/whisper';

type RuntimePlatform = 'darwin' | 'win32' | 'linux';

declare global {
    interface Window {
        api?: {
            obsidian: ObsidianApi;
            runtime: {
                platform: RuntimePlatform;
            };
            sessions: {
                list: () => Promise<SessionListItem[]>;
                get: (sessionId: string) => Promise<SessionDetails>;
                getWaveformPeaks: (sessionId: string, mode: SessionAudioMode) => Promise<SessionWaveformPeaks>;
                setActive: (sessionId: string | null) => Promise<boolean>;
                delete: (sessionId: string) => Promise<boolean>;
                importAudio: () => Promise<SessionDetails | null>;
                importDroppedAudio: (file: File) => Promise<SessionDetails | null>;
                optimizeAudio: (sessionId: string, mode?: 'original' | 'optimized') => Promise<SessionDetails>;
                setTranscriptDuplicateFilter: (sessionId: string, enabled: boolean) => Promise<SessionDetails>;
                generateSummary: (sessionId: string, options?: RecordingSummaryOptions) => Promise<SummaryGenerationResult>;
                stopSummary: () => Promise<boolean>;
                analyzeSpeakers: (sessionId: string, options: AnalyzeSpeakersOptions) => Promise<SessionDetails>;
                stopSpeakerAnalysis: () => Promise<boolean>;
                getSpeakerAssets: () => Promise<SpeakerAssetStatus>;
                prepareSpeakerAssets: () => Promise<SpeakerAssetStatus>;
                renameSpeaker: (sessionId: string, speakerId: string, name: string) => Promise<SessionDetails>;
                assignSpeaker: (sessionId: string, span: SessionRawSpan | SessionSpeakerAssignment, speakerId: string | null) => Promise<SessionDetails>;
                mergeSpeakers: (sessionId: string, sourceId: string | null, targetId: string | null) => Promise<SessionDetails>;
                revealFolder: (sessionId: string) => Promise<boolean>;
            };
            transcribeStream: (audioPath: string, opts: TranscribeOpts) => Promise<TranscribeResult>;
            saveText: (content: string) => Promise<{ ok: boolean; path?: string; error?: string }>;
            startSystemRecording: (options?: RecordingStartOptions) => Promise<StartRecordingResult>;
            stopSystemRecording: () => Promise<FinalizeRecordingResult>;
            listRecoverableRecordings: () => Promise<RecoverableRecording[]>;
            recoverRecording: (recordingId: string) => Promise<FinalizeRecordingResult>;
            discardRecording: (recordingId: string) => Promise<boolean>;
            getRecordingState: () => Promise<RecordingState>;
            getRecordingPermissionStatus: () => Promise<ScreenRecordingPermissionStatus>;
            openRecordingPreferences: () => Promise<boolean>;
            isRecordingAvailable: () => Promise<boolean>;
            listRecordingDevices: () => Promise<RecordingDevice[]>;
            revealDevAppInFinder: () => Promise<boolean>;
            onTranscribeText: (cb: (event: TranscriptionTextEvent) => void) => () => void;
            onTranscribeProgressValue: (cb: (event: TranscriptionProgressEvent) => void) => () => void;
            onTranscribeLog: (cb: (line: string) => void) => () => void;
            onSpeakerAnalysisProgress: (cb: (event: SpeakerAnalysisProgressEvent) => void) => () => void;
            onSummaryProgress: (cb: (event: SummaryProgressEvent) => void) => () => void;
            getSummaryModelStatus: () => Promise<SummaryModelStatus>;
            downloadSummaryModel: () => Promise<SummaryModelStatus>;
            cancelSummaryModelDownload: () => Promise<SummaryModelStatus>;
            onSummaryModelChanged: (cb: (status: SummaryModelStatus) => void) => () => void;
            onRecordingState: (cb: (state: RecordingState) => void) => () => void;
            onRecordingProgress: (cb: (progress: RecordingProgress) => void) => () => void;
            onRecordingLevel: (cb: (level: RecordingLevel) => void) => () => void;
            onRecordingFinished: (callback: (result: FinalizeRecordingResult) => void) => () => void;
            onRecordingError: (cb: (payload: { message: string }) => void) => () => void;
            transcribeSession: (sessionId: string, options: SessionTranscribeOpts) => Promise<SessionDetails>;
            stopTranscription: () => Promise<boolean>;
            saveTranscriptionSettings: (settings: TranscriptionSettings) => Promise<TranscriptionSettings>;
            getRemoteConnectionStatus: () => Promise<RemoteConnectionStatus>;
            saveRemoteConnection: (input: RemoteConnectionInput) => Promise<RemoteConnectionStatus>;
            testRemoteConnection: (input: RemoteConnectionInput, settings: TranscriptionSettings) => Promise<RemoteConnectionTestResult>;
            getWhisperModels: () => Promise<WhisperModelInfo[]>;
            downloadWhisperModel: (modelName: WhisperModelName) => Promise<void>;
            cancelWhisperModelDownload: (modelName: WhisperModelName) => Promise<void>;
            importWhisperModelFromFile: () => Promise<
                | { ok: true; path: string; fileName: string }
                | { ok: false; error: string }
                | null
            >;
            onWhisperModelDownloadProgress: (cb: (payload: WhisperModelDownloadProgress) => void) => () => void;
            openDevTools: () => Promise<boolean>;
            getUiPreference: <K extends UiPreferenceKey>(key: K) => Promise<UiPreferenceValueMap[K]>;
            setUiPreference: <K extends UiPreferenceKey>(
                key: K,
                value: UiPreferenceValueMap[K],
            ) => Promise<UiPreferenceValueMap[K]>;
        };
    }
}

export {};
