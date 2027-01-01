import { DEFAULT_TRANSCRIPTION_SETTINGS } from '../../../../../../electron/src/types/transcription';
import type {
    RemoteConnectionStatus,
    TranscriptionApiType,
    TranscriptionMode,
    TranscriptionSettings,
} from 'electron/src/types/transcription';
import type { WhisperModelName } from 'electron/src/types/whisper';
import { makeAutoObservable } from 'mobx';
import type { StartTranscriptionOptions } from 'renderer/src/stores/transcriptionStore';

export interface CustomModelFile {
    path: string;
    fileName: string;
}

export interface RecognitionSettings {
    language: string;
    maxContext: number | null;
    maxLen: number | null;
    splitOnWord: boolean;
    useVad: boolean;
    microphoneGateEnabled: boolean;
}

export type TranscriptionStartPreparation =
    | { readonly status: 'ready'; readonly options: StartTranscriptionOptions }
    | { readonly status: 'failed'; readonly message: string };

export const getRemoteBaseUrlError = (value: string): string | null => {
    const baseUrl = value.trim();
    if (!baseUrl) return 'Enter a remote server URL.';

    let url: URL;
    try {
        url = new URL(baseUrl);
    } catch {
        return 'Enter a valid HTTP or HTTPS server URL.';
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return 'Enter a valid HTTP or HTTPS server URL.';
    }
    if (url.username || url.password) return 'The server URL must not include credentials.';

    return null;
};

export const isNonLocalHttpUrl = (value: string): boolean => {
    try {
        const url = new URL(value);
        if (url.protocol !== 'http:') return false;
        // Node keeps IPv6 brackets in hostname; strip them and a trailing dot.
        const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
        return hostname !== 'localhost' && !hostname.endsWith('.localhost')
            && hostname !== '127.0.0.1' && hostname !== '::1';
    } catch {
        return false;
    }
};

/** Owns independent Local and Remote settings and prepares explicit starts. */
export class TranscriptionControlStore {
    private modeValue: TranscriptionMode = DEFAULT_TRANSCRIPTION_SETTINGS.mode;
    private apiTypeValue: TranscriptionApiType = DEFAULT_TRANSCRIPTION_SETTINGS.apiType;
    private localRecognition: RecognitionSettings = {
        language: DEFAULT_TRANSCRIPTION_SETTINGS.local.language,
        maxContext: DEFAULT_TRANSCRIPTION_SETTINGS.local.maxContext,
        maxLen: DEFAULT_TRANSCRIPTION_SETTINGS.local.maxLen,
        splitOnWord: DEFAULT_TRANSCRIPTION_SETTINGS.local.splitOnWord,
        useVad: DEFAULT_TRANSCRIPTION_SETTINGS.local.useVad,
        microphoneGateEnabled: DEFAULT_TRANSCRIPTION_SETTINGS.local.microphoneGateEnabled,
    };
    private remoteRecognition: RecognitionSettings = {
        language: DEFAULT_TRANSCRIPTION_SETTINGS.remote.language,
        maxContext: DEFAULT_TRANSCRIPTION_SETTINGS.remote.maxContext,
        maxLen: DEFAULT_TRANSCRIPTION_SETTINGS.remote.maxLen,
        splitOnWord: DEFAULT_TRANSCRIPTION_SETTINGS.remote.splitOnWord,
        useVad: DEFAULT_TRANSCRIPTION_SETTINGS.remote.useVad,
        microphoneGateEnabled: DEFAULT_TRANSCRIPTION_SETTINGS.remote.microphoneGateEnabled,
    };
    private modelValue: WhisperModelName = DEFAULT_TRANSCRIPTION_SETTINGS.local.model;
    private useCustomModelFileValue = DEFAULT_TRANSCRIPTION_SETTINGS.local.useCustomModelFile;
    private customModelFileValue: CustomModelFile | null = null;
    private remoteBaseUrlValue = DEFAULT_TRANSCRIPTION_SETTINGS.remote.baseUrl;
    private remoteConnectionStatusValue: RemoteConnectionStatus | null = null;
    private settingsRevisionValue = 0;

    constructor() {
        makeAutoObservable(this, {}, { autoBind: true });
    }

    get mode(): TranscriptionMode {
        return this.modeValue;
    }

    get apiType(): TranscriptionApiType {
        return this.apiTypeValue;
    }

    get model(): WhisperModelName {
        return this.modelValue;
    }

    get useCustomModelFile(): boolean {
        return this.useCustomModelFileValue;
    }

    get customModelFile(): Readonly<CustomModelFile> | null {
        return this.customModelFileValue;
    }

    get remoteBaseUrl(): string {
        return this.remoteBaseUrlValue;
    }

    get remoteConnectionStatus(): Readonly<RemoteConnectionStatus> | null {
        return this.remoteConnectionStatusValue;
    }

    get settingsRevision(): number {
        return this.settingsRevisionValue;
    }

    /** Recognition settings for the current mode; Local and Remote stay independent. */
    get activeRecognition(): Readonly<RecognitionSettings> {
        return this.modeValue === 'remote' ? this.remoteRecognition : this.localRecognition;
    }

    get settings(): TranscriptionSettings {
        return {
            mode: this.modeValue,
            apiType: this.apiTypeValue,
            local: {
                ...this.localRecognition,
                model: this.modelValue,
                useCustomModelFile: this.useCustomModelFileValue,
                customModelFilePath: this.customModelFileValue?.path ?? null,
            },
            remote: {
                baseUrl: this.remoteBaseUrlValue,
                ...this.remoteRecognition,
            },
        };
    }

    applySettings(settings: TranscriptionSettings): void {
        this.modeValue = settings.mode;
        this.apiTypeValue = settings.apiType;
        this.localRecognition = {
            language: settings.local.language,
            maxContext: settings.local.maxContext,
            maxLen: settings.local.maxLen,
            splitOnWord: settings.local.splitOnWord,
            useVad: settings.local.useVad,
            microphoneGateEnabled: settings.local.microphoneGateEnabled,
        };
        this.remoteRecognition = {
            language: settings.remote.language,
            maxContext: settings.remote.maxContext,
            maxLen: settings.remote.maxLen,
            splitOnWord: settings.remote.splitOnWord,
            useVad: settings.remote.useVad,
            microphoneGateEnabled: settings.remote.microphoneGateEnabled,
        };
        this.modelValue = settings.local.model;
        this.useCustomModelFileValue = settings.local.useCustomModelFile;
        const customModelPath = settings.local.customModelFilePath;
        let customModelFileName = customModelPath?.split(/[/\\]/).pop() ?? customModelPath;
        if (customModelPath && this.customModelFileValue?.path === customModelPath) {
            customModelFileName = this.customModelFileValue.fileName;
        }
        this.customModelFileValue = customModelPath ? {
            path: customModelPath,
            fileName: customModelFileName ?? customModelPath,
        } : null;
        this.remoteBaseUrlValue = settings.remote.baseUrl;
    }

    setMode(mode: TranscriptionMode): void {
        this.settingsRevisionValue += 1;
        this.modeValue = mode;
    }

    setApiType(apiType: TranscriptionApiType): void {
        this.settingsRevisionValue += 1;
        this.apiTypeValue = apiType;
    }

    setActiveRecognition(patch: Partial<RecognitionSettings>): void {
        this.settingsRevisionValue += 1;
        Object.assign(this.modeValue === 'remote' ? this.remoteRecognition : this.localRecognition, patch);
    }

    setLanguage(language: string): void {
        this.setActiveRecognition({ language });
    }

    setMaxLen(maxLen: number | null): void {
        this.setActiveRecognition({ maxLen });
    }

    setMicrophoneGateEnabled(enabled: boolean): void {
        this.setActiveRecognition({ microphoneGateEnabled: enabled });
    }

    setModel(model: WhisperModelName): void {
        this.settingsRevisionValue += 1;
        this.modelValue = model;
    }

    setUseCustomModelFile(useCustomModelFile: boolean): void {
        this.settingsRevisionValue += 1;
        this.useCustomModelFileValue = useCustomModelFile;
    }

    setCustomModelFile(customModelFile: CustomModelFile | null): void {
        this.settingsRevisionValue += 1;
        this.customModelFileValue = customModelFile;
    }

    setRemoteBaseUrl(baseUrl: string): void {
        this.settingsRevisionValue += 1;
        this.remoteBaseUrlValue = baseUrl;
    }

    setRemoteConnectionStatus(status: RemoteConnectionStatus | null): void {
        this.remoteConnectionStatusValue = status;
    }

    requestStart(isModelDownloaded: boolean): TranscriptionStartPreparation {
        if (this.modeValue === 'remote') {
            const error = getRemoteBaseUrlError(this.remoteBaseUrlValue);
            if (error) return { status: 'failed', message: error };

            return {
                status: 'ready',
                options: {
                    mode: 'remote',
                    language: this.remoteRecognition.language,
                    maxContext: this.remoteRecognition.maxContext ?? undefined,
                    maxLen: this.remoteRecognition.maxLen ?? undefined,
                    splitOnWord: this.remoteRecognition.splitOnWord,
                    useVad: this.remoteRecognition.useVad,
                    microphoneGateEnabled: this.remoteRecognition.microphoneGateEnabled,
                },
            };
        }

        if (!this.useCustomModelFileValue && !isModelDownloaded) {
            return { status: 'failed', message: 'Download the selected model to transcribe.' };
        }
        return this.prepareStart(this.modelValue);
    }

    private prepareStart(model: WhisperModelName): TranscriptionStartPreparation {
        if (this.useCustomModelFileValue && !this.customModelFileValue) {
            return { status: 'failed', message: 'No custom model file selected.' };
        }

        return {
            status: 'ready',
            options: {
                mode: 'local',
                language: this.localRecognition.language,
                model,
                modelPath: this.useCustomModelFileValue ? this.customModelFileValue?.path : undefined,
                maxContext: this.localRecognition.maxContext ?? undefined,
                maxLen: this.localRecognition.maxLen ?? undefined,
                splitOnWord: this.localRecognition.splitOnWord,
                useVad: this.localRecognition.useVad,
                microphoneGateEnabled: this.localRecognition.microphoneGateEnabled,
            },
        };
    }
}
