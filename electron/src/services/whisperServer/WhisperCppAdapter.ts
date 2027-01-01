import fs from 'fs/promises';
import path from 'path';
import { AudioPreprocessor } from '../AudioPreprocessor';
import type {
    TranscriptionRemoteSettings,
    TranscriptionSettings,
    TranscribeOpts,
} from '../../types/transcription';
import { Whisper } from './Whisper';
import { WhisperServerApiClient } from './WhisperServerApiClient';
import type { TranscriptionCallbacks } from './types';
import type { StructuredTranscriptionResult } from './utils';

export type RemoteApiKeyProvider = (baseUrl: string) => string | undefined | Promise<string | undefined>;

export interface WhisperCppAdapterOptions {
    getRemoteApiKey?: RemoteApiKeyProvider;
}

export interface StartServerParams {
    serverBinPath: string;
    modelPath: string;
    vadModelPath: string;
    useGpu?: boolean;
}

export interface TranscriptionAdapter {
    transcribe(audioPath: string, opts: TranscribeOpts): Promise<string>;
    transcribeResult(
        audioPath: string,
        opts: TranscribeOpts,
        claimRetry?: () => boolean,
    ): Promise<StructuredTranscriptionResult>;
    startServer(params: StartServerParams): Promise<void>;
    setSettings?(settings: TranscriptionSettings): Promise<void>;
    stop(): boolean;
    shutdown(): Promise<void>;
}

interface RecognitionSettings {
    language: string;
    maxContext: number | null;
    maxLen: number | null;
    splitOnWord: boolean;
    useVad: boolean;
    microphoneGateEnabled: boolean;
}

const withRecognitionDefaults = (opts: TranscribeOpts, recognition: RecognitionSettings): TranscribeOpts => ({
    ...opts,
    language: opts.language || recognition.language,
    maxContext: opts.maxContext ?? recognition.maxContext ?? undefined,
    maxLen: opts.maxLen ?? recognition.maxLen ?? undefined,
    splitOnWord: opts.splitOnWord ?? recognition.splitOnWord,
    useVad: opts.useVad ?? recognition.useVad,
    microphoneGateEnabled: opts.microphoneGateEnabled ?? recognition.microphoneGateEnabled,
});

export class RemoteWhisperCppAdapter implements TranscriptionAdapter {
    private readonly callbacks: TranscriptionCallbacks;
    private readonly audioPreprocessor: AudioPreprocessor;
    private readonly getRemoteApiKey?: RemoteApiKeyProvider;
    private settings: TranscriptionRemoteSettings;
    private client: WhisperServerApiClient;
    private abortController: AbortController | null = null;
    private isTranscribing = false;

    constructor(
        settings: TranscriptionRemoteSettings,
        callbacks: TranscriptionCallbacks,
        options: WhisperCppAdapterOptions = {},
    ) {
        this.settings = settings;
        this.callbacks = callbacks;
        this.audioPreprocessor = new AudioPreprocessor();
        this.getRemoteApiKey = options.getRemoteApiKey;
        this.client = this.createClient(settings.baseUrl);
    }

    public configure(settings: TranscriptionRemoteSettings): void {
        if (settings.baseUrl !== this.settings.baseUrl) this.client = this.createClient(settings.baseUrl);
        this.settings = settings;
    }

    public async startServer(): Promise<void> {
        // Remote owns no process; the server manages its own model.
    }

    public async transcribe(audioPath: string, opts: TranscribeOpts): Promise<string> {
        return (await this.transcribeResult(audioPath, opts)).text;
    }

    public async transcribeResult(
        audioPath: string,
        opts: TranscribeOpts,
        claimRetry: () => boolean = () => true,
    ): Promise<StructuredTranscriptionResult> {
        if (this.isTranscribing) throw new Error('Previous transcription is not finished yet');
        this.isTranscribing = true;
        const operation = new AbortController();
        this.abortController = operation;
        const client = this.client;
        const remoteOpts = this.withSavedDefaults(opts);

        try {
            const { wavPath, cleanup } = await this.audioPreprocessor.prepareAudioFile(
                audioPath,
                remoteOpts.segment,
                remoteOpts.optimized ?
                    { highPass: 80, lowPass: 12000, dynanorm: true, microphoneGate: remoteOpts.microphoneGateEnabled, signal: operation.signal } :
                    { highPass: undefined, dynanorm: false, microphoneGate: remoteOpts.microphoneGateEnabled, signal: operation.signal },
            );

            try {
                operation.signal.throwIfAborted();
                const fileBuffer = await fs.readFile(wavPath);
                operation.signal.throwIfAborted();
                const audioBuffer = new Uint8Array(fileBuffer.byteLength);
                audioBuffer.set(fileBuffer);
                const fileName = path.basename(wavPath);
                let attempt = 0;

                for (;;) {
                    operation.signal.throwIfAborted();
                    this.callbacks.onProgressPercent?.({ runId: opts.runId, value: 0 });
                    let result;
                    try {
                        result = await client.inference({ audioBuffer, fileName, options: remoteOpts }, operation.signal);
                        operation.signal.throwIfAborted();
                    } catch (error) {
                        operation.signal.throwIfAborted();
                        const message = error instanceof Error ? error.message : '';
                        const invalidResponse = /invalid verbose JSON|non-JSON transcript/i.test(message);
                        if (attempt === 0 && !invalidResponse && claimRetry()) {
                            attempt = 1;
                            this.callbacks.onStdoutChunk?.({ runId: opts.runId, chunk: '', reset: true });
                            continue;
                        }
                        throw new Error('Remote transcription failed. Check the server connection and try again.');
                    }

                    if (!result.ok) {
                        const retryable = result.status === 408 || result.status === 429 || result.status >= 500;
                        if (retryable && attempt === 0 && claimRetry()) {
                            attempt = 1;
                            this.callbacks.onStdoutChunk?.({ runId: opts.runId, chunk: '', reset: true });
                            continue;
                        }
                        throw new Error(`Remote transcription failed (HTTP ${result.status}).`);
                    }

                    operation.signal.throwIfAborted();
                    this.callbacks.onProgressPercent?.({ runId: opts.runId, value: 100 });
                    operation.signal.throwIfAborted();
                    // Single POST: the whole response arrives at once, so emit it as one chunk.
                    this.callbacks.onStdoutChunk?.({ runId: opts.runId, chunk: result.text, reset: true });
                    operation.signal.throwIfAborted();
                    return { text: result.text, segments: result.segments };
                }
            } finally {
                await cleanup().catch((error: unknown) => console.warn('Could not remove prepared audio', error));
            }
        } catch (error) {
            if (operation.signal.aborted) throw new Error('Transcription was stopped by the user');
            throw error;
        } finally {
            this.abortController = null;
            this.isTranscribing = false;
        }
    }

    public stop(): boolean {
        if (!this.abortController) return false;
        this.abortController.abort();
        this.abortController = null;
        return true;
    }

    public shutdown(): Promise<void> {
        this.stop();
        return Promise.resolve();
    }

    private createClient(baseUrl: string): WhisperServerApiClient {
        return new WhisperServerApiClient(baseUrl, {
            getApiKey: this.getRemoteApiKey ? () => this.getRemoteApiKey?.(baseUrl) : undefined,
            strictResponse: true,
        });
    }

    private withSavedDefaults(opts: TranscribeOpts): TranscribeOpts {
        return withRecognitionDefaults(opts, this.settings);
    }
}

// The facade keeps process ownership in Local and HTTP ownership in Remote.
export class WhisperCppAdapter implements TranscriptionAdapter {
    private settings: TranscriptionSettings;
    private readonly callbacks: TranscriptionCallbacks;
    private readonly options: WhisperCppAdapterOptions;
    private localRunner: Whisper | null = null;
    private remoteRunner: RemoteWhisperCppAdapter | null = null;

    constructor(settings: TranscriptionSettings, callbacks: TranscriptionCallbacks, options: WhisperCppAdapterOptions = {}) {
        this.settings = settings;
        this.callbacks = callbacks;
        this.options = options;
    }

    public async setSettings(settings: TranscriptionSettings): Promise<void> {
        if (settings.mode !== this.settings.mode) {
            if (this.settings.mode === 'local') {
                this.localRunner?.stop();
                await this.localRunner?.shutdown();
            } else {
                this.remoteRunner?.stop();
                await this.remoteRunner?.shutdown();
            }
        }
        this.settings = settings;
        if (settings.mode === 'remote') this.remoteRunner?.configure(settings.remote);
    }

    public async startServer(params: StartServerParams): Promise<void> {
        if (this.settings.mode !== 'local') return;
        await this.getLocalRunner().startServer(params);
    }

    public async transcribe(audioPath: string, opts: TranscribeOpts): Promise<string> {
        return (await this.transcribeResult(audioPath, opts)).text;
    }

    public transcribeResult(
        audioPath: string,
        opts: TranscribeOpts,
        claimRetry?: () => boolean,
    ): Promise<StructuredTranscriptionResult> {
        if (this.settings.mode === 'remote') {
            return this.getRemoteRunner().transcribeResult(audioPath, opts, claimRetry);
        }
        return this.getLocalRunner().transcribeResult(audioPath, this.withLocalDefaults(opts), claimRetry);
    }

    public stop(): boolean {
        const localStopped = this.localRunner?.stop() ?? false;
        const remoteStopped = this.remoteRunner?.stop() ?? false;
        return localStopped || remoteStopped;
    }

    public async shutdown(): Promise<void> {
        await Promise.all([this.localRunner?.shutdown(), this.remoteRunner?.shutdown()]);
    }

    private getLocalRunner(): Whisper {
        if (!this.localRunner) this.localRunner = new Whisper(this.callbacks);
        return this.localRunner;
    }

    private getRemoteRunner(): RemoteWhisperCppAdapter {
        if (!this.remoteRunner) this.remoteRunner = new RemoteWhisperCppAdapter(this.settings.remote, this.callbacks, this.options);
        return this.remoteRunner;
    }

    private withLocalDefaults(opts: TranscribeOpts): TranscribeOpts {
        const local = this.settings.local;
        return {
            ...withRecognitionDefaults(opts, local),
            model: opts.model ?? local.model,
            modelPath: opts.modelPath ?? (local.useCustomModelFile ? local.customModelFilePath ?? undefined : undefined),
        };
    }
}
