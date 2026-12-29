import { Whisper } from '../services/whisperServer/Whisper';
import type { SessionTranscribeOpts, TranscribeOpts } from '../types/transcription';
import type { SessionDetails } from '../types/sessions';
import { resolveWhisperPaths } from '../utils/whisper';
import type { TranscriptionCallbacks } from './whisperServer/types';
import type { SessionsService } from './SessionsService';
import { transcribeSessionSources, type SourcePass } from './SessionTranscriptionRunner';
import type { StructuredTranscriptionResult } from './whisperServer/utils';
import { formatActivityFailure } from '../utils/errorDetails';

export class TranscriptionService {
    public readonly ready: Promise<void>;

    public get isBusy(): boolean {
        return this.activeOperation !== null;
    }
    private readonly serverRunner: Whisper;
    private readonly callbacks: TranscriptionCallbacks;
    private activeOperation: AbortController | null = null;
    private sourcePass: SourcePass | null = null;
    private operationFinished: Promise<void> = Promise.resolve();
    private finishOperation: (() => void) | null = null;
    private readonly handleProcessExit = () => {
        this.stop();
    };

    constructor(callbacks: TranscriptionCallbacks) {
        this.callbacks = callbacks;
        this.serverRunner = new Whisper({
            ...callbacks,
            onStdoutChunk: (event) => {
                if (this.activeOperation?.signal.aborted) return;
                callbacks.onStdoutChunk?.(this.sourcePass ? {
                    ...event, source: this.sourcePass.source, offsetSec: this.sourcePass.offsetSec,
                } : event);
            },
            onProgressPercent: (event) => {
                if (this.activeOperation?.signal.aborted) return;
                const pass = this.sourcePass;
                callbacks.onProgressPercent?.(pass ? {
                    ...event, source: pass.source, value: (pass.index * 100 + event.value) / pass.count,
                } : event);
            },
        });
        process.on('beforeExit', this.handleProcessExit);
        process.on('exit', this.handleProcessExit);
        this.ready = this.init().catch((error: unknown) => {
            if (error instanceof Error && error.name === 'AbortError') return;
            if (process.platform !== 'win32') {
                callbacks.onStderrChunk?.(`Failed to initialize transcription server: ${String(error)}`);
                return;
            }
            console.error('Failed to initialize transcription server', error);
            callbacks.onStderrChunk?.('Transcription is unavailable. Try again later.');
        });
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
        if (process.platform === 'win32' && !this.isBusy) await this.init();
    }

    private async init() {
        const { serverBinPath, modelPath, vadModelPath } = resolveWhisperPaths();

        await this.serverRunner.startServer({
            serverBinPath: serverBinPath,
            modelPath: modelPath,
            vadModelPath: vadModelPath,
        });
    }
}
