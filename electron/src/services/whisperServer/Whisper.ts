import fs from 'fs/promises';
import path from 'path';
import { AudioPreprocessor } from '../../services/AudioPreprocessor';
import type { TranscribeOpts } from '../../types/transcription';
import { createWhisperEnv, getBundledModelsDir, getModelFileName, resolveWhisperPaths } from '../../utils/whisper';
import { createProgressParser } from '../progress';
import { TranscriptStreamParser } from './TranscriptStreamParser';
import { WhisperModelManager } from './WhisperModelManager';
import { WhisperServerApiClient } from './WhisperServerApiClient';
import { WhisperServerProcess } from './WhisperServerProcess';
import type { TranscriptionCallbacks } from './types';
import type { TranscriptionAdapter } from './WhisperCppAdapter';
import { normalizeChunk } from './utils';
import type { StructuredTranscriptionResult } from './utils';
import { failWindowsDevice, selectWindowsDevice, whisperDevices, type WindowsDevice } from '../windowsDevices';
import { isSilentPcmWav } from './pcmSilence';

const SERVER_HOST = '127.0.0.1';
const SERVER_PORT = 17895;

interface WhisperServerParams {
    serverBinPath: string;
    modelPath: string;
    vadModelPath: string;
    useGpu?: boolean;
}

export class Whisper implements TranscriptionAdapter {
    private readonly apiClient: WhisperServerApiClient;
    private readonly modelManager: WhisperModelManager;
    private readonly serverProcess: WhisperServerProcess;
    private readonly streamParser: TranscriptStreamParser;
    private readonly audioPreprocessor: AudioPreprocessor;
    private abortController: AbortController | null = null;
    private startup: Promise<void> | null = null;
    private startupController: AbortController | null = null;
    private device: WindowsDevice | 'default' = 'default';
    private backendLog = '';
    private modelLoadFault = false;
    private isTranscribing = false;
    private readonly callbacks: TranscriptionCallbacks;
    private parseProgress: (value: string) => void = () => undefined;
    private activeRunId: number | null = null;
    private hasRealtimeOutput = false;
    private noSpeechController: AbortController | null = null;
    private stderrLineBuffer = '';
    private readonly handleProcessExit = () => {
        this.stopServer();
    };
    private readonly handleServerExit = (code: number | null) => {
        if (code !== null && (code < 0 || code >= 0x80000000)) this.modelLoadFault = true;
        this.log(`whisper-server has terminated (code: ${code ?? 'unknown'})`);
        this.modelManager.reset();
    };

    constructor(callbacks: TranscriptionCallbacks) {
        this.callbacks = callbacks;
        this.apiClient = new WhisperServerApiClient(this.baseUrl);
        this.audioPreprocessor = new AudioPreprocessor();
        this.serverProcess = new WhisperServerProcess({
            onStdoutData: this.createOutputHandler('stdout'),
            onStderrData: this.createOutputHandler('stderr'),
            onExit: this.handleServerExit,
        });
        this.streamParser = new TranscriptStreamParser();
        this.modelManager = new WhisperModelManager({
            apiClient: this.apiClient,
            isServerRunning: () => this.serverProcess.isRunning(),
            onLog: (message) => this.log(message),
        });

        process.on('beforeExit', this.handleProcessExit);
        process.on('exit', this.handleProcessExit);
    }

    private log(message: string) {
        if (process.platform === 'win32') console.debug(message);
        else this.callbacks.onStderrChunk?.(message);
    }

    public stop(): boolean {
        return this.abortInference();
    }

    public stopServer(): boolean {
        this.startupController?.abort();
        const stopped = this.serverProcess.stop();

        if (stopped) {
            this.modelManager.reset();
        }

        return stopped;
    }

    public async transcribe(audioPath: string, opts: TranscribeOpts): Promise<string> {
        return (await this.transcribeResult(audioPath, opts)).text;
    }

    public async transcribeResult(audioPath: string, opts: TranscribeOpts, claimRetry: () => boolean = () => true): Promise<StructuredTranscriptionResult> {
        if (this.isTranscribing) {
            throw new Error('Previous transcription is not finished yet');
        }

        this.isTranscribing = true;
        const operation = new AbortController();
        this.abortController = operation;
        let nativeRequest = false;

        try {
            const resolved = resolveWhisperPaths(opts.model, opts.modelPath);

            const paths = { ...resolved, useGpu: opts.useGpu };
            nativeRequest = true;
            await this.loadModelIfNeeded(paths, operation.signal);
            nativeRequest = false;
            operation.signal.throwIfAborted();

            const { wavPath, cleanup } = await this.audioPreprocessor.prepareAudioFile(
                audioPath,
                opts.segment,
                opts.optimized ?
                    { highPass: 80, lowPass: 12000, dynanorm: true, microphoneGate: opts.microphoneGateEnabled, signal: operation.signal } :
                    { highPass: undefined, dynanorm: false, microphoneGate: opts.microphoneGateEnabled, signal: operation.signal },
            );

            try {
                operation.signal.throwIfAborted();
                const fileBuffer = await fs.readFile(wavPath);
                operation.signal.throwIfAborted();
                if (isSilentPcmWav(fileBuffer)) {
                    this.callbacks.onProgressPercent?.({ runId: opts.runId, value: 100 });
                    return { text: '', segments: [] };
                }
                const safeBuffer = new Uint8Array(fileBuffer.byteLength);

                safeBuffer.set(fileBuffer);
                nativeRequest = true;
                return await this.infer(safeBuffer, path.basename(wavPath), opts, operation.signal, paths, claimRetry);
            } finally {
                await cleanup().catch((error: unknown) => console.warn('Could not remove prepared audio', error));
            }
        } catch (error) {
            if (operation.signal.aborted) throw new Error('Transcription was stopped by the user');
            if (nativeRequest && process.platform === 'win32') {
                console.error('Whisper request failed', error);
                throw new Error('Transcription failed. Try again later.');
            }
            throw error;
        } finally {
            this.abortController = null;
            this.activeRunId = null;
            this.isTranscribing = false;
        }
    }

    private async infer(audioBuffer: Uint8Array<ArrayBuffer>, fileName: string, opts: TranscribeOpts,
        signal: AbortSignal, paths: WhisperServerParams, claimRetry: () => boolean): Promise<StructuredTranscriptionResult> {
        for (let attempt = 0; ; attempt++) {
            signal.throwIfAborted();
            this.activeRunId = opts.runId;
            this.parseProgress = createProgressParser((value) => {
                this.callbacks.onProgressPercent?.({ runId: opts.runId, value });
            });
            this.hasRealtimeOutput = false;
            this.stderrLineBuffer = '';
            this.streamParser.reset();

            this.callbacks.onProgressPercent?.({ runId: opts.runId, value: 0 });

            this.noSpeechController = new AbortController();
            const request = AbortSignal.any([signal, this.noSpeechController.signal]);
            let inputError = false;
            try {
                const result = await this.apiClient.inference({ audioBuffer, fileName, options: opts }, request);
                request.throwIfAborted();
                if (!result.ok) {
                    inputError = result.status < 500
                        || /(?:invalid|unsupported) (?:input|audio|wav|language|format)|bad request|(?:could not|failed to) (?:read|decode)/iu.test(result.errorText);
                    throw new Error(`whisper-server returned ${result.status}: ${result.errorText || result.statusText}`);
                }
                if (!this.hasRealtimeOutput) this.callbacks.onStdoutChunk?.({ runId: opts.runId, chunk: result.text });
                this.callbacks.onProgressPercent?.({ runId: opts.runId, value: 100 });
                return { text: result.text, segments: result.segments };
            } catch (error) {
                signal.throwIfAborted();
                this.activeRunId = null;
                // The socket may fail before the child closes. Wait for the port before restarting.
                this.stopServer();
                await this.serverProcess.waitForExit();
                signal.throwIfAborted();
                if (this.noSpeechController.signal.aborted) {
                    this.callbacks.onStderrChunk?.('Whisper detected no speech in this source. Saved an empty transcript.');
                    this.callbacks.onProgressPercent?.({ runId: opts.runId, value: 100 });
                    return { text: '', segments: [] };
                }
                if (inputError || this.device === 'default' || this.device === 'cpu') throw error;
                await failWindowsDevice('whisper', this.device, error);
                signal.throwIfAborted();
                await this.loadModelIfNeeded(paths, signal);
                if (attempt > 0 || !claimRetry()) throw error;
                this.callbacks.onStdoutChunk?.({ runId: opts.runId, chunk: '', reset: true });
            } finally {
                this.noSpeechController = null;
            }
        }
    }

    private get baseUrl(): string {
        return `http://${SERVER_HOST}:${SERVER_PORT}`;
    }

    private abortInference(): boolean {
        if (!this.abortController) return false;

        this.stopServer();

        this.activeRunId = null;
        this.abortController.abort();
        this.abortController = null;

        return true;
    }

    private handleStdoutChunk(text: string) {
        const runId = this.activeRunId;

        if (runId === null) return;

        const lines = this.streamParser.pushChunk(text);

        if (lines.length > 0) {
            this.hasRealtimeOutput = true;
        }

        for (const line of lines) {
            this.callbacks.onStdoutChunk?.({ runId, chunk: line });
        }
    }

    private createOutputHandler(source: 'stdout' | 'stderr') {
        return (chunk: unknown) => {
            const text = normalizeChunk(chunk);

            if (!text) return;

            if (source === 'stdout') {
                this.handleStdoutChunk(text);
            } else if (this.startupController) {
                this.backendLog = (this.backendLog + text).slice(-16_384);
            } else if (this.activeRunId !== null && this.noSpeechController) {
                this.stderrLineBuffer += text;
                const lines = this.stderrLineBuffer.split('\n');
                this.stderrLineBuffer = lines.pop() ?? '';
                for (const line of lines) {
                    const match = line.match(/^whisper_vad_segments_from_probs: Final speech segments after filtering: (\d+)\s*$/);
                    // This native result is definitive; avoid its subsequent empty-audio crash or hang.
                    if (match && Number(match[1]) === 0) this.noSpeechController.abort();
                }
            }
            if (source === 'stderr' && /out of (?:device )?memory|CUDA error|VK_ERROR_|failed to allocate (?:CUDA|Vulkan)/iu.test(text)) {
                this.modelLoadFault = true;
            }
            if (source === 'stderr' || process.platform !== 'win32') this.log(`[server:${source}] ${text}`);
            if (this.activeRunId !== null) {
                this.parseProgress(text);
            }
        };
    }

    public startServer(params: WhisperServerParams): Promise<void> {
        // A transcription can arrive while the initial device check is still running.
        if (this.startup) return this.startup;
        this.startupController = new AbortController();
        this.startup = this.initialize(params, this.startupController.signal).finally(() => {
            this.startup = null;
            this.startupController = null;
        });
        return this.startup;
    }

    public async shutdown(): Promise<void> {
        this.stopServer();
        await Promise.allSettled([this.startup, this.serverProcess.waitForExit()]);
    }

    private async initialize(request: WhisperServerParams, signal: AbortSignal): Promise<void> {
        // Always diagnose with the bundled model, independently of user model files.
        const params = process.platform === 'win32' && request.useGpu !== false ?
            { ...request, modelPath: path.join(getBundledModelsDir(), getModelFileName('base')) } : request;
        const env = createWhisperEnv(params.serverBinPath);
        this.serverProcess.stop();
        await this.serverProcess.waitForExit();
        signal.throwIfAborted();
        const launch = async (device: WindowsDevice | 'default', check: AbortSignal, probe = false) => {
            check.throwIfAborted();
            const stop = () => this.serverProcess.stop();
            check.addEventListener('abort', stop, { once: true });
            try {
                this.backendLog = '';
                await this.startDevice(params, device, env);
                check.throwIfAborted();
                // ggml can silently select a different backend if the cached device disappeared.
                if (device !== 'default' && device !== 'cpu') {
                    const backend = device === 'cuda' ? 'CUDA0' : device;
                    if (!this.backendLog.includes(`whisper_backend_init_gpu: using ${backend} backend`)
                        || this.backendLog.includes('whisper_backend_init_gpu: failed to initialize')) {
                        throw new Error('Whisper did not activate ' + backend);
                    }
                }
                if (probe) await this.apiClient.checkDevice(check);
                check.throwIfAborted();
                this.device = device;
                console.info('Whisper device ready', device);
            } catch (error) {
                stop();
                this.modelManager.reset();
                await this.serverProcess.waitForExit();
                throw error;
            } finally {
                check.removeEventListener('abort', stop);
            }
        };
        if (process.platform !== 'win32' || params.useGpu === false) {
            return launch(params.useGpu === false ? 'cpu' : 'default', signal);
        }

        const select = () => selectWindowsDevice({
            engine: 'whisper', binary: params.serverBinPath,
            devices: (check) => whisperDevices(params.serverBinPath, env, check),
            probe: (device, check) => launch(device, check, true),
        }, signal);
        const device = await select();
        signal.throwIfAborted();
        if (this.serverProcess.isRunning()) return;
        try {
            await launch(device, signal);
        } catch (error) {
            signal.throwIfAborted();
            if (device === 'cpu') throw error;
            await failWindowsDevice('whisper', device, error);
            await select();
            signal.throwIfAborted();
            if (!this.serverProcess.isRunning()) throw error;
        }
    }

    private async startDevice(params: WhisperServerParams, device: WindowsDevice | 'default', env: NodeJS.ProcessEnv) {
        const args = [
            '-m',
            params.modelPath,
            '--host',
            SERVER_HOST,
            '--port',
            String(SERVER_PORT),
            '--inference-path',
            '/inference',
            '--print-realtime',
            '--print-progress',
            '--vad',
            '--vad-model',
            params.vadModelPath,
        ];

        if (device === 'cpu') {
            args.push('--no-gpu');
        } else if (device === 'cuda') {
            args.push('--device', '0');
        } else if (device !== 'default') {
            // Whisper indexes all GPU backends together. Hide CUDA to use the Vulkan-local index.
            args.push('--device', device.slice('Vulkan'.length));
        }

        this.log(`\nWhisper-server is running: ${args.join(' ')}`);

        this.serverProcess.start(
            params.serverBinPath,
            args,
            process.platform !== 'win32' ? env : {
                ...env,
                ...(device === 'cuda' ? {} : { CUDA_VISIBLE_DEVICES: '-1' }),
                ...(device.startsWith('Vulkan') ? {} : { VK_DRIVER_FILES: 'NUL', VK_ICD_FILENAMES: 'NUL' }),
            },
        );

        await this.modelManager.onServerStarted(params.modelPath);
    }

    private async loadModelIfNeeded(paths: WhisperServerParams, signal: AbortSignal) {
        await this.startup;
        signal.throwIfAborted();
        if (!this.serverProcess.isRunning() || (paths.useGpu === false && this.device !== 'cpu')) {
            await this.startServer(paths);
            signal.throwIfAborted();
        }
        const failed = new Set<WindowsDevice>();
        for (;;) {
            this.modelLoadFault = false;
            try {
                await this.modelManager.loadModelIfNeeded(paths.modelPath);
                signal.throwIfAborted();
                return;
            } catch (error) {
                signal.throwIfAborted();
                if (process.platform !== 'win32') throw error;
                this.stopServer();
                await this.serverProcess.waitForExit();
                signal.throwIfAborted();
                // A bad model also exits with code 1. Require evidence of a device fault for unbundled files.
                if (this.device === 'cpu' || this.device === 'default' || failed.has(this.device)
                    || (error instanceof DOMException && error.name === 'NotFoundError')
                    || (!this.modelLoadFault && path.dirname(paths.modelPath) !== getBundledModelsDir())) throw error;
                failed.add(this.device);
                await failWindowsDevice('whisper', this.device, error);
                signal.throwIfAborted();
                await this.startServer(paths);
                signal.throwIfAborted();
            }
        }
    }
}
