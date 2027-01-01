import type { SessionTranscribeOpts, TranscribeOpts, TranscriptionSettings } from '../types/transcription';
import { DEFAULT_TRANSCRIPTION_SETTINGS, isTranscriptionSettings } from '../types/transcription';
import type { SessionDetails } from '../types/sessions';
import { resolveWhisperPaths } from '../utils/whisper';
import type { TranscriptionCallbacks } from './whisperServer/types';
import type { SessionsService } from './SessionsService';
import { transcribeSessionSources, type SourcePass } from './SessionTranscriptionRunner';
import type { StructuredTranscriptionResult } from './whisperServer/utils';
import { WhisperCppAdapter, type RemoteApiKeyProvider, type TranscriptionAdapter } from './whisperServer/WhisperCppAdapter';
import { formatActivityFailure } from '../utils/errorDetails';
import { getUiPreferenceValue } from '../controllers/uiPreferencesController';

interface TranscriptionServiceOptions {
    settings?: TranscriptionSettings;
    getRemoteApiKey?: RemoteApiKeyProvider;
}

export class TranscriptionService {
    public readonly ready: Promise<void>;

    public get isBusy(): boolean {
        return this.activeOperation !== null;
    }
    private readonly serverRunner: TranscriptionAdapter;
    private readonly callbacks: TranscriptionCallbacks;
    private settings: TranscriptionSettings;
    private activeOperation: AbortController | null = null;
    private sourcePass: SourcePass | null = null;
    private operationFinished: Promise<void> = Promise.resolve();
    private finishOperation: (() => void) | null = null;
    private readonly handleProcessExit = () => {
        this.stop();
    };

    constructor(callbacks: TranscriptionCallbacks, options: TranscriptionServiceOptions = {}) {
        this.callbacks = callbacks;
        const persisted = options.settings ?? getUiPreferenceValue('transcriptionSettings');
        this.settings = isTranscriptionSettings(persisted) ? persisted : DEFAULT_TRANSCRIPTION_SETTINGS;
        this.serverRunner = new WhisperCppAdapter(this.settings, {
            ...callbacks,
            onStdoutChunk: (event) => {
                if (!this.activeOperation || this.activeOperation.signal.aborted) return;
                callbacks.onStdoutChunk?.(this.sourcePass ? {
                    ...event, source: this.sourcePass.source, offsetSec: this.sourcePass.offsetSec,
                } : event);
            },
            onProgressPercent: (event) => {
                if (!this.activeOperation || this.activeOperation.signal.aborted) return;
                const pass = this.sourcePass;
                callbacks.onProgressPercent?.(pass ? {
                    ...event, source: pass.source, value: (pass.index * 100 + event.value) / pass.count,
                } : event);
            },
        }, { getRemoteApiKey: options.getRemoteApiKey });
        process.on('beforeExit', this.handleProcessExit);
        process.on('exit', this.handleProcessExit);
        this.ready = this.settings.mode === 'remote' ? Promise.resolve() : this.init().catch((error: unknown) => {
            this.handleInitializationError(error);
        });
    }

    public async applySettings(settings: TranscriptionSettings): Promise<void> {
        if (!isTranscriptionSettings(settings)) throw new Error('Invalid transcription settings');
        if (this.isBusy) throw new Error('Stop transcription before changing transcription settings');
        const wasRemote = this.settings.mode === 'remote';
        await this.serverRunner.setSettings?.(settings);
        this.settings = settings;
        // Restart the local server on the Remote -> Local switch; other Local edits stay lazy.
        if (wasRemote && settings.mode === 'local') await this.init();
    }

    public async transcribe(audioPath: string, opts: TranscribeOpts): Promise<string> {
        return (await this.transcribeResult(audioPath, opts)).text;
    }

    public async transcribeResult(audioPath: string, opts: TranscribeOpts, prepareAudio?: (signal: AbortSignal) => Promise<string>): Promise<StructuredTranscriptionResult> {
        if (this.activeOperation) throw new Error('Previous transcription is not finished yet');
        this.activeOperation = new AbortController();
        this.operationFinished = new Promise((resolve) => { this.finishOperation = resolve; });
        try {
            const selectedAudio = prepareAudio ? await prepareAudio(this.activeOperation.signal) : audioPath;
            this.activeOperation.signal.throwIfAborted();
            const result = await this.serverRunner.transcribeResult(selectedAudio, prepareAudio ? { ...opts, optimized: false } : opts);
            this.activeOperation.signal.throwIfAborted();
            return result;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);

            this.callbacks.onStderrChunk?.(
                `Failed to process request via whisper-server: ${message}.`,
            );

            throw error;
        } finally {
            this.activeOperation = null;
            this.finishOperation?.();
            this.finishOperation = null;
        }
    }

    public async transcribeSession(
        sessionId: string, opts: SessionTranscribeOpts, sessions: SessionsService,
    ): Promise<SessionDetails> {
        if (this.activeOperation) throw new Error('Previous transcription is not finished yet');
        const operation = new AbortController();
        this.activeOperation = operation;
        this.operationFinished = new Promise((resolve) => { this.finishOperation = resolve; });
        try {
            // Both tracks belong to one run and share a single automatic retry.
            let retried = false;
            const claimRetry = () => {
                if (retried) return false;
                retried = true;
                return true;
            };
            return await transcribeSessionSources(sessionId, opts, sessions, async (audioPath, options, pass) => {
                operation.signal.throwIfAborted();
                this.sourcePass = pass;
                return this.serverRunner.transcribeResult(audioPath, options, claimRetry);
            }, operation.signal, (source, error) => {
                this.callbacks.onStderrChunk?.(`\n${formatActivityFailure(
                    `Source transcription failed · session ${sessionId} · run ${opts.runId} · ${source}`, error,
                )}\n`);
            });
        } finally {
            this.sourcePass = null;
            this.activeOperation = null;
            this.finishOperation?.();
            this.finishOperation = null;
        }
    }

    public async stopAndWait(): Promise<boolean> {
        const finished = this.operationFinished;
        const stopped = this.stop();
        await Promise.all([finished, this.serverRunner.shutdown()]);
        return stopped;
    }

    public stop(): boolean {
        const hadOperation = this.activeOperation !== null;
        this.activeOperation?.abort();
        const stoppedServer = this.serverRunner.stop();

        return stoppedServer || hadOperation;
    }

    public async recheckDevice(): Promise<void> {
        if (process.platform === 'win32' && !this.isBusy && this.settings.mode === 'local') await this.init();
    }

    private async init(): Promise<void> {
        if (this.settings.mode === 'remote') return;
        const local = this.settings.local;
        const customModelPath = local.useCustomModelFile ? local.customModelFilePath ?? undefined : undefined;
        const { serverBinPath, modelPath, vadModelPath } = resolveWhisperPaths(local.model, customModelPath);

        await this.serverRunner.startServer({
            serverBinPath: serverBinPath,
            modelPath: modelPath,
            vadModelPath: vadModelPath,
        });
    }

    private handleInitializationError(error: unknown): void {
        if (error instanceof Error && error.name === 'AbortError') return;
        if (process.platform !== 'win32') {
            this.callbacks.onStderrChunk?.(`Failed to initialize transcription server: ${String(error)}`);
            return;
        }
        console.error('Failed to initialize transcription server', error);
        this.callbacks.onStderrChunk?.('Transcription is unavailable. Try again later.');
    }
}
