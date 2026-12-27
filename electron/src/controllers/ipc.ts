import { ipcMain } from 'electron';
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
    const speakerWorkflow = registerSpeakerController(ipcMain, getMainWindow, sessionsService, () => shuttingDown || transcriptionService.isBusy || summaryBusy());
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

    const stopBackgroundWork = async () => {
        shuttingDown = true;
        const stopped = await Promise.allSettled([speakerWorkflow.stopAndWait(), transcriptionService.stopAndWait(),
            summaryWorkflow.stopAndWait(), summaryModel.stopAndWait(), sessionsService.stopWaveformsAndWait(),
            recording.stopIfActive()]);
        const failures = stopped.filter((result) => result.status === 'rejected').map((result): unknown => result.reason);
        if (failures.length > 0) throw new AggregateError(failures, 'Failed to stop background processing');
    };

    return { stopBackgroundWork, stopRecording: () => recording.stopIfActive() };
}
