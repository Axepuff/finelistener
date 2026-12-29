import { ipcMain } from 'electron';
import { diagnoseLocalSummary } from '../services/localSummary';
import { recheckIfDue } from '../services/windowsDevices';
import type { BrowserWindow } from 'electron';
import { registerDebugController } from './debugController';
import { registerFileController } from './fileController';
import { registerObsidianController } from './obsidianController';
import { registerRecordingController } from './recordingController';
import { registerSessionsController } from './sessionsController';
import { registerTranscriptionController } from './transcriptionController';
import { registerUiPreferencesController } from './uiPreferencesController';
import { registerWhisperModelController } from './whisperModelController';
import { registerSpeakerController } from './speakerController';
import { registerSummaryController } from './summaryController';
import { registerSummaryModelController } from './summaryModelController';
import { SessionsService } from '../services/SessionsService';
import type { PlaybackFiles } from '../services/PlaybackFiles';
import { RecordingArchive } from '../services/RecordingArchive';
import { getUiPreferenceValue } from './uiPreferencesController';

export function registerIpcHandlers(
    getMainWindow: () => BrowserWindow | null,
    playbackFiles: PlaybackFiles,
    isClosing: () => boolean,
) {
    const sessionsService = new SessionsService(getUiPreferenceValue('recordingDerivedCacheBudgetBytes'), playbackFiles);
    const recordingArchive = new RecordingArchive({
        sessionsService,
        recoveryQuotaBytes: getUiPreferenceValue('recordingRecoveryQuotaBytes'),
    });
    registerFileController(ipcMain, getMainWindow);
    registerObsidianController(ipcMain, getMainWindow);
    let shuttingDown = false;
    let speakerBusy = () => false;
    let summaryBusy = () => false;
    const transcriptionService = registerTranscriptionController(ipcMain, getMainWindow, sessionsService, () => shuttingDown || speakerBusy() || summaryBusy());
    const speakerWorkflow = registerSpeakerController(ipcMain, getMainWindow, sessionsService,
        () => shuttingDown || transcriptionService.isBusy || summaryBusy(),
        process.platform === 'win32' ? transcriptionService.ready : undefined);
    const summaryModel = registerSummaryModelController(ipcMain, getMainWindow);
    const summaryWorkflow = registerSummaryController(ipcMain, getMainWindow, sessionsService,
        () => shuttingDown || transcriptionService.isBusy || speakerBusy(), (signal) => summaryModel.requireInstalled(signal));
    speakerBusy = () => speakerWorkflow.isBusy;
    summaryBusy = () => summaryWorkflow.isBusy;
    const recording = registerRecordingController(ipcMain, getMainWindow, recordingArchive, () => shuttingDown || isClosing());
    registerSessionsController(ipcMain, getMainWindow, sessionsService);
    registerDebugController(ipcMain, getMainWindow);
    registerWhisperModelController(ipcMain, getMainWindow);
    registerUiPreferencesController(ipcMain, getMainWindow);

    const diagnostics = new AbortController();
    const checks = {
        whisper: () => transcriptionService.recheckDevice(),
        nemotron: () => speakerWorkflow.getAssetStatus(),
        summary: () => diagnoseLocalSummary(summaryModel, diagnostics.signal),
    };
    const initial = new Set(['nemotron', 'summary']);
    const checkDevices = async () => {
        await transcriptionService.ready;
        for (const engine of ['whisper', 'nemotron', 'summary'] as const) {
            if (shuttingDown || isClosing() || transcriptionService.isBusy || speakerBusy() || summaryBusy()
                || recording.getState() !== 'idle') return;
            try {
                if (initial.delete(engine)) await checks[engine]();
                else await recheckIfDue(engine, checks[engine]);
            } catch (error) {
                if (!shuttingDown) console.warn('Background device check failed', engine, error);
            }
        }
    };
    let timer: NodeJS.Timeout | undefined;
    let checking: Promise<void> | undefined;
    const schedule = () => {
        if (shuttingDown) return;
        checking = checkDevices().catch((error: unknown) => console.warn('Device checks unavailable', error))
            .finally(() => {
                if (!shuttingDown) timer = setTimeout(schedule, 60_000);
            });
    };
    if (process.platform === 'win32') timer = setTimeout(schedule, 1000);

    const stopBackgroundWork = async () => {
        shuttingDown = true;
        clearTimeout(timer);
        diagnostics.abort();
        const stopped = await Promise.allSettled([checking, speakerWorkflow.stopAndWait(), transcriptionService.stopAndWait(),
            summaryWorkflow.stopAndWait(), summaryModel.stopAndWait(), sessionsService.stopWaveformsAndWait(),
            recording.stopIfActive()]);
        const failures = stopped.filter((result) => result.status === 'rejected').map((result): unknown => result.reason);
        if (failures.length > 0) throw new AggregateError(failures, 'Failed to stop background processing');
    };

    return { stopBackgroundWork, stopRecording: () => recording.stopIfActive() };
}
