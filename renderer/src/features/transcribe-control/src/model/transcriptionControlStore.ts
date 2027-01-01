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
    private languageValue = DEFAULT_TRANSCRIPTION_SETTINGS.local.language;
    private modelValue: WhisperModelName = DEFAULT_TRANSCRIPTION_SETTINGS.local.model;
    private useCustomModelFileValue = DEFAULT_TRANSCRIPTION_SETTINGS.local.useCustomModelFile;
    private customModelFileValue: CustomModelFile | null = null;
    private maxContextValue = DEFAULT_TRANSCRIPTION_SETTINGS.local.maxContext;
    private maxLenValue = DEFAULT_TRANSCRIPTION_SETTINGS.local.maxLen;
    private splitOnWordValue = DEFAULT_TRANSCRIPTION_SETTINGS.local.splitOnWord;
    private useVadValue = DEFAULT_TRANSCRIPTION_SETTINGS.local.useVad;
    private microphoneGateEnabledValue = DEFAULT_TRANSCRIPTION_SETTINGS.local.microphoneGateEnabled;
    private remoteBaseUrlValue = DEFAULT_TRANSCRIPTION_SETTINGS.remote.baseUrl;
    private remoteLanguageValue = DEFAULT_TRANSCRIPTION_SETTINGS.remote.language;
    private remoteMaxContextValue = DEFAULT_TRANSCRIPTION_SETTINGS.remote.maxContext;
    private remoteMaxLenValue = DEFAULT_TRANSCRIPTION_SETTINGS.remote.maxLen;
    private remoteSplitOnWordValue = DEFAULT_TRANSCRIPTION_SETTINGS.remote.splitOnWord;
    private remoteUseVadValue = DEFAULT_TRANSCRIPTION_SETTINGS.remote.useVad;
    private remoteMicrophoneGateEnabledValue = DEFAULT_TRANSCRIPTION_SETTINGS.remote.microphoneGateEnabled;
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

    get language(): string {
        return this.languageValue;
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

    get maxContext(): number | null {
        return this.maxContextValue;
    }

    get maxLen(): number | null {
        return this.maxLenValue;
    }

    get splitOnWord(): boolean {
        return this.splitOnWordValue;
    }

    get useVad(): boolean {
        return this.useVadValue;
    }

    get microphoneGateEnabled(): boolean {
        return this.microphoneGateEnabledValue;
    }

    get remoteBaseUrl(): string {
        return this.remoteBaseUrlValue;
    }

    get remoteLanguage(): string {
        return this.remoteLanguageValue;
    }

    get remoteMaxContext(): number | null {
        return this.remoteMaxContextValue;
    }

    get remoteMaxLen(): number | null {
        return this.remoteMaxLenValue;
    }

    get remoteSplitOnWord(): boolean {
        return this.remoteSplitOnWordValue;
    }

    get remoteUseVad(): boolean {
        return this.remoteUseVadValue;
    }

    get remoteMicrophoneGateEnabled(): boolean {
        return this.remoteMicrophoneGateEnabledValue;
    }

    get remoteConnectionStatus(): Readonly<RemoteConnectionStatus> | null {
        return this.remoteConnectionStatusValue;
    }

    get settingsRevision(): number {
        return this.settingsRevisionValue;
    }

    get activeLanguage(): string {
        return this.modeValue === 'remote' ? this.remoteLanguageValue : this.languageValue;
    }

    get activeMaxContext(): number | null {
        return this.modeValue === 'remote' ? this.remoteMaxContextValue : this.maxContextValue;
    }

    get activeMaxLen(): number | null {
        return this.modeValue === 'remote' ? this.remoteMaxLenValue : this.maxLenValue;
    }

    get activeSplitOnWord(): boolean {
        return this.modeValue === 'remote' ? this.remoteSplitOnWordValue : this.splitOnWordValue;
    }

    get activeUseVad(): boolean {
        return this.modeValue === 'remote' ? this.remoteUseVadValue : this.useVadValue;
    }

    get activeMicrophoneGateEnabled(): boolean {
        return this.modeValue === 'remote' ? this.remoteMicrophoneGateEnabledValue : this.microphoneGateEnabledValue;
    }

    get settings(): TranscriptionSettings {
        return {
            mode: this.modeValue,
            apiType: this.apiTypeValue,
            local: {
                language: this.languageValue,
                model: this.modelValue,
                useCustomModelFile: this.useCustomModelFileValue,
                customModelFilePath: this.customModelFileValue?.path ?? null,
                maxContext: this.maxContextValue,
                maxLen: this.maxLenValue,
                splitOnWord: this.splitOnWordValue,
                useVad: this.useVadValue,
                microphoneGateEnabled: this.microphoneGateEnabledValue,
            },
            remote: {
                baseUrl: this.remoteBaseUrlValue,
                language: this.remoteLanguageValue,
                maxContext: this.remoteMaxContextValue,
                maxLen: this.remoteMaxLenValue,
                splitOnWord: this.remoteSplitOnWordValue,
                useVad: this.remoteUseVadValue,
                microphoneGateEnabled: this.remoteMicrophoneGateEnabledValue,
            },
        };
    }

    applySettings(settings: TranscriptionSettings): void {
        this.modeValue = settings.mode;
        this.apiTypeValue = settings.apiType;
        this.languageValue = settings.local.language;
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
        this.maxContextValue = settings.local.maxContext;
        this.maxLenValue = settings.local.maxLen;
        this.splitOnWordValue = settings.local.splitOnWord;
        this.useVadValue = settings.local.useVad;
        this.microphoneGateEnabledValue = settings.local.microphoneGateEnabled;
        this.remoteBaseUrlValue = settings.remote.baseUrl;
        this.remoteLanguageValue = settings.remote.language;
        this.remoteMaxContextValue = settings.remote.maxContext;
        this.remoteMaxLenValue = settings.remote.maxLen;
        this.remoteSplitOnWordValue = settings.remote.splitOnWord;
        this.remoteUseVadValue = settings.remote.useVad;
        this.remoteMicrophoneGateEnabledValue = settings.remote.microphoneGateEnabled;
    }

    setMode(mode: TranscriptionMode): void {
        this.settingsRevisionValue += 1;
        this.modeValue = mode;
    }

    setApiType(apiType: TranscriptionApiType): void {
        this.settingsRevisionValue += 1;
        this.apiTypeValue = apiType;
    }

    setLanguage(language: string): void {
        this.settingsRevisionValue += 1;
        this.languageValue = language;
    }

    setActiveLanguage(language: string): void {
        this.settingsRevisionValue += 1;
        if (this.modeValue === 'remote') this.remoteLanguageValue = language;
        else this.languageValue = language;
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

    setMaxContext(maxContext: number | null): void {
        this.settingsRevisionValue += 1;
        this.maxContextValue = maxContext;
    }

    setActiveMaxContext(maxContext: number | null): void {
        this.settingsRevisionValue += 1;
        if (this.modeValue === 'remote') this.remoteMaxContextValue = maxContext;
        else this.maxContextValue = maxContext;
    }

    setMaxLen(maxLen: number | null): void {
        this.settingsRevisionValue += 1;
        this.maxLenValue = maxLen;
    }

    setActiveMaxLen(maxLen: number | null): void {
        this.settingsRevisionValue += 1;
        if (this.modeValue === 'remote') this.remoteMaxLenValue = maxLen;
        else this.maxLenValue = maxLen;
    }

    setSplitOnWord(splitOnWord: boolean): void {
        this.settingsRevisionValue += 1;
        this.splitOnWordValue = splitOnWord;
    }

    setActiveSplitOnWord(splitOnWord: boolean): void {
        this.settingsRevisionValue += 1;
        if (this.modeValue === 'remote') this.remoteSplitOnWordValue = splitOnWord;
        else this.splitOnWordValue = splitOnWord;
    }

    setUseVad(useVad: boolean): void {
        this.settingsRevisionValue += 1;
        this.useVadValue = useVad;
    }

    setActiveUseVad(useVad: boolean): void {
        this.settingsRevisionValue += 1;
        if (this.modeValue === 'remote') this.remoteUseVadValue = useVad;
        else this.useVadValue = useVad;
    }

    setMicrophoneGateEnabled(enabled: boolean): void {
        this.settingsRevisionValue += 1;
        this.microphoneGateEnabledValue = enabled;
    }

    setActiveMicrophoneGateEnabled(enabled: boolean): void {
        this.settingsRevisionValue += 1;
        if (this.modeValue === 'remote') this.remoteMicrophoneGateEnabledValue = enabled;
        else this.microphoneGateEnabledValue = enabled;
    }

    setRemoteBaseUrl(baseUrl: string): void {
        this.settingsRevisionValue += 1;
        this.remoteBaseUrlValue = baseUrl;
    }

    setRemoteLanguage(language: string): void {
        this.settingsRevisionValue += 1;
        this.remoteLanguageValue = language;
    }

    setRemoteMaxContext(maxContext: number | null): void {
        this.settingsRevisionValue += 1;
        this.remoteMaxContextValue = maxContext;
    }

    setRemoteMaxLen(maxLen: number | null): void {
        this.settingsRevisionValue += 1;
        this.remoteMaxLenValue = maxLen;
    }

    setRemoteSplitOnWord(splitOnWord: boolean): void {
        this.settingsRevisionValue += 1;
        this.remoteSplitOnWordValue = splitOnWord;
    }

    setRemoteUseVad(useVad: boolean): void {
        this.settingsRevisionValue += 1;
        this.remoteUseVadValue = useVad;
    }

    setRemoteMicrophoneGateEnabled(enabled: boolean): void {
        this.settingsRevisionValue += 1;
        this.remoteMicrophoneGateEnabledValue = enabled;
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
                    language: this.remoteLanguageValue,
                    maxContext: this.remoteMaxContextValue ?? undefined,
                    maxLen: this.remoteMaxLenValue ?? undefined,
                    splitOnWord: this.remoteSplitOnWordValue,
                    useVad: this.remoteUseVadValue,
                    microphoneGateEnabled: this.remoteMicrophoneGateEnabledValue,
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
                language: this.languageValue,
                model,
                modelPath: this.useCustomModelFileValue ? this.customModelFileValue?.path : undefined,
                maxContext: this.maxContextValue ?? undefined,
                maxLen: this.maxLenValue ?? undefined,
                splitOnWord: this.splitOnWordValue,
                useVad: this.useVadValue,
                microphoneGateEnabled: this.microphoneGateEnabledValue,
            },
        };
    }
}
