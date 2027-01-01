import type { IpcMain, BrowserWindow } from 'electron';
import { SessionsService } from '../services/SessionsService';
import { TranscriptionService } from '../services/TranscriptionService';
import { RemoteConnectionService } from '../services/RemoteConnectionService';
import { transcriptionResultToTranscript } from '../services/sessionTranscript';
import {
    DEFAULT_TRANSCRIPTION_SETTINGS,
    isRemoteConnectionInput,
    isTranscriptionSettings,
    type SessionTranscribeOpts,
    type TranscribeOpts,
    type TranscriptionSettings,
} from '../types/transcription';
import { getUiPreferenceValue, setUiPreferenceValue } from './uiPreferencesController';

export function registerTranscriptionController(
    ipc: IpcMain,
    getMainWindow: () => BrowserWindow | null,
    sessionsService = new SessionsService(),
    isSpeakerBusy: () => boolean = () => false,
): TranscriptionService {
    const remoteConnections = new RemoteConnectionService();
    const service = new TranscriptionService({
        onStdoutChunk: (chunk) => getMainWindow()?.webContents.send('transcribe:progress', chunk),
        onStderrChunk: (chunk) => getMainWindow()?.webContents.send('transcribe:log', chunk),
        onProgressPercent: (value) => getMainWindow()?.webContents.send('transcribe:progress-percent', value),
    }, { getRemoteApiKey: (baseUrl) => remoteConnections.getApiKey(baseUrl) });

    const currentSettings = (): TranscriptionSettings => {
        const settings = getUiPreferenceValue('transcriptionSettings');
        return isTranscriptionSettings(settings) ? settings : DEFAULT_TRANSCRIPTION_SETTINGS;
    };
    const persistSettings = async (settings: TranscriptionSettings): Promise<TranscriptionSettings> => {
        await service.applySettings(settings);
        setUiPreferenceValue('transcriptionSettings', settings);
        return settings;
    };

    ipc.handle('transcription:save-settings', async (_event, settings: unknown) => {
        if (!isTranscriptionSettings(settings)) throw new Error('Invalid transcription settings');
        if (service.isBusy) throw new Error('Stop transcription before changing transcription settings');
        return persistSettings(settings);
    });
    ipc.handle('transcription:remote-status', () => remoteConnections.getStatus(currentSettings().remote.baseUrl));
    ipc.handle('transcription:remote-save', async (_event, input: unknown) => {
        if (!isRemoteConnectionInput(input)) throw new Error('Invalid remote connection input');
        if (service.isBusy) throw new Error('Stop transcription before changing remote connection settings');
        const current = currentSettings();
        const next = { ...current, remote: { ...current.remote, baseUrl: input.baseUrl } };
        const connectionSnapshot = remoteConnections.snapshot();
        try {
            await remoteConnections.saveRemoteConnection(input);
            await persistSettings(next);
        } catch (error) {
            // A failed save must not leave a new URL/key paired with old settings.
            remoteConnections.restore(connectionSnapshot);
            try {
                await persistSettings(current);
            } catch (rollbackError) {
                console.error('Failed to roll back remote connection settings', rollbackError);
            }
            throw error;
        }
        return remoteConnections.getStatus(next.remote.baseUrl);
    });
    ipc.handle('transcription:remote-test', async (_event, input: unknown, settings: unknown) => {
        if (!isRemoteConnectionInput(input) || !isTranscriptionSettings(settings)) {
            throw new Error('Invalid remote connection test input');
        }
        return remoteConnections.testRemoteConnection(
            { ...settings.remote, baseUrl: input.baseUrl },
            input,
        );
    });

    ipc.handle('transcribeStream', async (_event, audioPath: string, opts: TranscribeOpts) => {
        if (isSpeakerBusy()) throw new Error('Another operation is in progress');
        if (!audioPath || typeof audioPath !== 'string') {
            throw new Error('Invalid audioPath');
        }

        const sessionId = opts?.sessionId;
        const mode = opts.optimized === false ? 'original' : 'optimized';
        const result = await service.transcribeResult(audioPath, opts, sessionId ? async (signal) => {
            const session = await sessionsService.getSession(sessionId);
            signal.throwIfAborted();
            return sessionsService.prepareSourceAudio(session.audioOriginalPath, mode, signal);
        } : undefined);

        if (typeof sessionId === 'string' && sessionId.trim()) {
            const offsetSec = typeof opts.segment?.start === 'number' ? opts.segment.start : 0;
            const transcript = transcriptionResultToTranscript(result, offsetSec);
            const modelLabel = opts.modelPath ? 'custom' : opts.model;

            await sessionsService.saveTranscript(sessionId, transcript, {
                language: opts.language,
                model: modelLabel ? String(modelLabel) : undefined,
                segment: opts.segment ? { start: opts.segment.start, end: opts.segment.end } : undefined,
            });
        }

        return result;
    });

    ipc.handle('transcribe:session', async (_event, sessionId: string, opts: SessionTranscribeOpts) => {
        if (isSpeakerBusy()) throw new Error('Another operation is in progress');
        return service.transcribeSession(sessionId, opts, sessionsService);
    });

    ipc.handle('stop-transcription', () => {
        return service.stopAndWait();
    });
    return service;
}
