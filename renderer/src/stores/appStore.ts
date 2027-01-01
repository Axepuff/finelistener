import type { SessionDetails, SessionRawSpan, SessionSpeakerAssignment } from 'electron/src/types/sessions';
import { defaultRecordingSummaryOptions, isRecordingSummaryOptions, sameRecordingSummaryOptions, type RecordingSummaryOptions } from '../../../electron/src/types/summaryOptions';
import { supportsSummaryDraft } from '../../../electron/src/types/summaryModel';
import { DEFAULT_TRANSCRIPTION_SETTINGS, normalizeTranscriptionSettings } from '../../../electron/src/types/transcription';
import type { AnalyzeSpeakersOptions, RemoteConnectionTestResult, TranscriptionMode } from 'electron/src/types/transcription';
import type { UiPreferenceKey, UiPreferenceValueMap } from 'electron/src/types/uiPreferences';
import type { WhisperModelName } from 'electron/src/types/whisper';
import { configure, makeAutoObservable, runInAction } from 'mobx';
import { getRemoteBaseUrlError, TranscriptionControlStore } from 'renderer/src/features/transcribe-control';
import { SystemAudioRecorderStore } from 'renderer/src/features/recorder/src/ui/SystemAudioRecorder/core/recordingStore';
import {
    evaluateTranscriptionWorkflow,
    type TranscriptionLifecycleState,
    type TranscriptionWorkflowSnapshot,
} from 'renderer/src/features/transcribe-state/src/model/transcriptionWorkflow';
import { ActivityLogStore } from './activityLogStore';
import { ForegroundOperationStore } from './foregroundOperationStore';
import { ObsidianExportStore } from './obsidianExportStore';
import type { RendererAdapter } from './rendererAdapter';
import { SessionsStore } from './sessionsStore';
import { SummaryStore } from './summaryStore';
import { SpeakerAnalysisStore, speakerErrorMessage } from './speakerAnalysisStore';
import { TranscriptionStore, type StartTranscriptionOptions, type TranscriptionRunRequest } from './transcriptionStore';
import {
    commandFailure,
    commandSuccess,
    type AudioMode,
    type CommandResult,
    type ForegroundOperation,
} from './types';
import { WhisperModelStore } from './whisperModelStore';
import { WorkspaceStore } from './workspaceStore';
import { RecordingRecoveryStore } from './recordingRecoveryStore';

configure({ enforceActions: 'always' });

interface ActiveTranscriptionSettings {
    operationId: number;
    request: TranscriptionRunRequest;
    identifySpeakers: boolean;
    speakerCompute: SpeakerAnalysisStore['compute'];
}

export class AppStore {
    readonly activityLog = new ActivityLogStore();

    readonly operations = new ForegroundOperationStore();

    readonly workspace = new WorkspaceStore(this.operations);

    readonly sessions: SessionsStore;

    readonly transcription: TranscriptionStore;

    readonly obsidian: ObsidianExportStore;

    readonly speakers: SpeakerAnalysisStore;

    readonly summary: SummaryStore;

    readonly transcriptionControl = new TranscriptionControlStore();

    readonly whisperModels: WhisperModelStore;

    readonly recording: SystemAudioRecorderStore;

    readonly recordingRecovery: RecordingRecoveryStore;

    private unsubscribeFunctions: Array<() => void> = [];

    private initialized = false;

    private disposed = false;

    private transcriptionRequestId = 0;

    private transcriptionSettings: ActiveTranscriptionSettings | null = null;

    private settingsActionPendingValue = false;

    private speakerStopCompletion: Promise<void> | null = null;

    private speakerStoppingOperationId: number | null = null;

    private speakerAnalysisRequestStartedOperationId: number | null = null;
    private deletingSessionId: string | null = null;

    constructor(private readonly adapter: RendererAdapter | null) {
        this.sessions = new SessionsStore(adapter);
        this.transcription = new TranscriptionStore(adapter, this.activityLog);
        this.obsidian = new ObsidianExportStore(adapter?.obsidian, () => {
            const session = this.workspace.activeSession;
            const transcript = this.transcription.savedTranscript;
            return this.canExportObsidian && session && transcript ? { id: session.id, title: session.title, transcript } : null;
        });
        this.speakers = new SpeakerAnalysisStore(adapter);
        this.summary = new SummaryStore(adapter, this.operations, this.activityLog, (sessionId, prompt) => {
            const options = { ...defaultRecordingSummaryOptions, prompt };
            const failure = this.summary.generationFailure;
            if (sessionId === this.workspace.activeSessionId && !this.operations.isBusy && isRecordingSummaryOptions(options)
                && !(failure?.reason === 'prompt-too-long' && failure.sessionId === sessionId && failure.prompt === prompt)) {
                const continuation = this.summaryContinuation;
                if (continuation?.options.prompt === prompt) continuation.onContinue();
                else void this.generateSummary(options);
            }
        });
        this.whisperModels = new WhisperModelStore(adapter, this.activityLog);
        this.recording = new SystemAudioRecorderStore({
            adapter,
            activityLog: this.activityLog,
            operations: this.operations,
            onSessionImported: (session, transcribe) => {
                this.acceptSession(session);
                if (transcribe) void this.requestTranscriptionStart().then((result) => {
                    if (!result.ok) this.activityLog.appendEvent(result.message);
                });
            },
            onRecoveryChanged: () => { void this.recordingRecovery.refresh(); },
        });
        this.recordingRecovery = new RecordingRecoveryStore(adapter, this.operations, (session) => this.acceptSession(session), this.activityLog);
        makeAutoObservable<this, 'adapter' | 'unsubscribeFunctions' | 'transcriptionRequestId' | 'speakerStopCompletion' | 'speakerStoppingOperationId' | 'speakerAnalysisRequestStartedOperationId'>(this, {
            adapter: false,
            activityLog: false,
            operations: false,
            workspace: false,
            sessions: false,
            transcription: false,
            obsidian: false,
            speakers: false,
            summary: false,
            transcriptionControl: false,
            transcriptionRequestId: false,
            speakerStopCompletion: false,
            speakerStoppingOperationId: false,
            speakerAnalysisRequestStartedOperationId: false,
            whisperModels: false,
            recording: false,
            recordingRecovery: false,
            unsubscribeFunctions: false,
        }, { autoBind: true });
    }

    get isElectron(): boolean {
        return this.adapter !== null;
    }

    get isPlaybackSuspended(): boolean {
        return this.operations.kind === 'deleting-session' && this.deletingSessionId === this.workspace.activeSessionId;
    }

    getPlaybackSource() {
        const { activeSession, audioMode, audioSourcePath } = this.workspace;
        if (!this.adapter || !activeSession || !audioSourcePath || this.isPlaybackSuspended) return null;

        return {
            url: this.adapter.getPlaybackUrl(activeSession, audioMode),
            waveform: this.adapter.getWaveformPeaks(activeSession.id, audioMode),
        };
    }

    get runtimePlatform(): RendererAdapter['runtimePlatform'] | null {
        return this.adapter?.runtimePlatform ?? null;
    }

    get recordingInProgress(): boolean {
        return this.operations.kind === 'recording' || this.operations.kind === 'processing-recording';
    }

    get activeTranscriptionSettings(): Readonly<ActiveTranscriptionSettings> | null {
        const settings = this.transcriptionSettings;
        return settings && settings.operationId === this.operations.active?.id ? settings : null;
    }

    get operationBlockReason(): string | undefined {
        if (this.operations.kind === 'processing-recording') return 'Wait for the recording to finish saving.';
        if (this.recordingInProgress) return 'Stop recording to use this action.';
        if (this.operations.kind === 'transcribing') return 'Wait for transcription to finish, or stop it.';
        if (this.operations.kind === 'analyzing-speakers') return 'Wait for speaker analysis to finish, or skip it.';
        if (this.operations.isBusy) return 'Wait for the current operation to finish.';
    }

    get settingsActionPending(): boolean {
        return this.settingsActionPendingValue;
    }

    get transcriptionSettingsBlockReason(): string | undefined {
        if (this.settingsActionPendingValue) return 'Wait for the current settings save to finish.';
        if (this.operations.kind === 'processing-recording') return this.operationBlockReason;
        if (this.operations.isBusy && !this.recordingInProgress) return this.operationBlockReason;
    }

    get connectionSettingsBlockReason(): string | undefined {
        if (this.recordingInProgress) return this.operationBlockReason;
        return this.transcriptionSettingsBlockReason;
    }

    get exportBlockReason(): string | undefined {
        if (this.recordingInProgress || this.operations.kind === 'transcribing' || this.operations.kind === 'analyzing-speakers') {
            return this.operationBlockReason;
        }
    }

    get canExportObsidian(): boolean {
        return Boolean(this.adapter && this.workspace.activeSessionId && !this.exportBlockReason
            && this.transcription.savedTranscript?.segments.some((segment) => segment.text.trim()));
    }

    get lifecycleState(): TranscriptionLifecycleState {
        if (this.operations.kind === 'importing' || this.operations.kind === 'opening-session') return 'importing';
        if (this.operations.kind === 'transcribing') return 'transcribing';

        return this.workspace.hasAudioSource ? 'ready' : 'initial';
    }

    get transcriptionWorkflow(): TranscriptionWorkflowSnapshot {
        return evaluateTranscriptionWorkflow({
            lifecycleState: this.lifecycleState,
            hasAudioSource: this.workspace.hasAudioSource,
            hasRenderedOutput: this.transcription.hasVisibleTranscript,
            runOutcome: this.transcription.runOutcome,
        });
    }

    initialize(): void {
        if (this.initialized) return;

        this.initialized = true;
        this.disposed = false;
        this.sessions.initialize();
        this.transcription.initialize();
        this.speakers.initialize();
        this.summary.initialize();
        this.whisperModels.initialize();

        if (this.adapter) {
            this.unsubscribeFunctions = [
                this.adapter.onTranscribeLog((line) => this.activityLog.appendProcessOutput(line)),
                this.adapter.onSpeakerAnalysisProgress((progress) => {
                    if (this.operations.kind === 'preparing-speaker-assets'
                        || (this.operations.kind === 'analyzing-speakers'
                            && this.workspace.activeSessionId === progress.sessionId)) this.speakers.updateProgress(progress);
                }),
            ];
        }

        this.recording.initialize();
        this.recordingRecovery.initialize();
        void this.hydrateTranscriptionSettings();
    }

    dispose(): void {
        if (!this.initialized) return;

        this.initialized = false;
        this.disposed = true;
        this.transcriptionRequestId += 1;
        this.unsubscribeFunctions.forEach((unsubscribe) => unsubscribe());
        this.unsubscribeFunctions = [];
        this.transcription.dispose();
        this.obsidian.dismiss();
        this.speakers.dispose();
        this.summary.dispose();
        this.whisperModels.dispose();
        this.recording.dispose();
        this.recordingRecovery.dispose();
        this.sessions.dispose();
        this.operations.cancelActive();
    }

    async importAudio(file?: File): Promise<CommandResult<SessionDetails | null>> {
        if (!this.adapter) return commandFailure('Audio import is not available.');

        const operation = this.operations.begin('importing');

        if (!operation) return commandFailure('Another workspace operation is already running.');

        try {
            const session = file ? await this.adapter.importDroppedAudio(file) : await this.adapter.importAudio();

            if (!this.operations.owns(operation) || this.disposed) {
                return commandFailure('Audio import was cancelled.');
            }

            if (file && !session) return commandFailure('Could not access the dropped file. Choose an audio file instead.');

            if (session) {
                runInAction(() => {
                    this.acceptSession(session);
                });
            }

            return commandSuccess(session);
        } catch (error: unknown) {
            console.error('Failed to import audio into a session', error);

            return commandFailure('Failed to import the audio file.');
        } finally {
            runInAction(() => {
                this.operations.finish(operation);
            });
        }
    }

    async openSession(sessionId: string): Promise<CommandResult<SessionDetails>> {
        if (!this.adapter) return commandFailure('Sessions are not available.');

        const operation = this.operations.begin('opening-session');

        if (!operation) return commandFailure('Another workspace operation is already running.');

        try {
            const session = await this.adapter.getSession(sessionId);

            if (!this.operations.owns(operation) || this.disposed) {
                return commandFailure('The session was replaced before it finished loading.');
            }

            runInAction(() => {
                this.acceptSession(session);
            });

            return commandSuccess(session);
        } catch (error: unknown) {
            console.error('Failed to open session', error);

            return commandFailure('Failed to open the session.');
        } finally {
            runInAction(() => {
                this.operations.finish(operation);
            });
        }
    }

    async deleteSession(sessionId: string): Promise<CommandResult> {
        if (!this.adapter) return commandFailure('Sessions are not available.');
        const operation = this.operations.begin('deleting-session');

        if (!operation) return commandFailure('Another workspace operation is already running.');

        try {
            this.deletingSessionId = sessionId;
            // Let the playback reaction detach the media after this MobX action.
            await Promise.resolve();
            if (!this.operations.owns(operation) || this.disposed) {
                return commandFailure('Session deletion is no longer active.');
            }
            await this.adapter.deleteSession(sessionId);

            if (!this.operations.owns(operation) || this.disposed) {
                return commandFailure('Session deletion is no longer active.');
            }

            if (this.workspace.activeSessionId === sessionId) {
                await this.adapter.setActiveSession(null);

                if (!this.operations.owns(operation) || this.disposed) {
                    return commandFailure('Session deletion is no longer active.');
                }
            }

            runInAction(() => {
                this.sessions.remove(sessionId);

                if (this.workspace.activeSessionId === sessionId) {
                    this.workspace.clearWorkspace();
                    this.obsidian.dismiss();
                    this.summary.leaveSession();
                    this.transcription.clear();
                }
            });
            void this.sessions.refresh();

            return commandSuccess(undefined);
        } catch (error: unknown) {
            console.error('Failed to delete session', error);

            return commandFailure('Failed to delete the session.');
        } finally {
            runInAction(() => {
                if (this.operations.owns(operation)) this.deletingSessionId = null;
                this.operations.finish(operation);
            });
        }
    }

    async setAudioMode(mode: AudioMode): Promise<CommandResult> {
        if (this.operations.isBusy) return commandFailure('Another workspace operation is already running.');

        const session = this.workspace.activeSession;
        if (!session || !this.adapter) return commandFailure('No session is open.');
        const operation = this.operations.begin('optimizing-audio');

        if (!operation) return commandFailure('Another workspace operation is already running.');

        try {
            const updatedSession = await this.adapter.optimizeAudio(session.id, mode);

            if (!this.operations.owns(operation) || this.workspace.activeSessionId !== session.id || this.disposed) {
                return commandFailure('Audio optimization was replaced before it finished.');
            }

            if (mode === 'optimized' && !updatedSession.audioOptimizedWavPath) {
                console.error('Optimization completed but no optimized path was returned');

                return commandFailure('The optimized audio could not be loaded.');
            }

            runInAction(() => {
                this.workspace.replaceWorkspace(updatedSession);
            });

            return commandSuccess(undefined);
        } catch (error: unknown) {
            console.error('Failed to optimize audio', error);

            return commandFailure('Failed to optimize the audio.');
        } finally {
            runInAction(() => {
                this.operations.finish(operation);
            });
        }
    }

    async requestTranscriptionStart(replaceSpeakerLabels = false): Promise<CommandResult> {
        if (this.disposed) return commandFailure('Transcription is not available.');
        if (this.operations.isBusy) return commandFailure('Another workspace operation is already running.');
        if (this.transcription.savedTranscript?.speakers && !replaceSpeakerLabels) {
            return commandFailure('Confirm replacing the existing speaker labels before transcribing again.');
        }

        const control = this.transcriptionControl;
        const preparation = control.requestStart(this.whisperModels.isDownloaded(control.model));

        if (preparation.status === 'failed') return commandFailure(preparation.message);
        return this.startPreparedTranscription(preparation.options, false, replaceSpeakerLabels);
    }

    async downloadWhisperModel(model: WhisperModelName): Promise<CommandResult> {
        if (this.disposed) return commandFailure('Model download is not available.');

        return this.whisperModels.download(model);
    }

    private async startPreparedTranscription(options: StartTranscriptionOptions, retryFailed = false, replaceSpeakerLabels = false): Promise<CommandResult> {
        const requestId = ++this.transcriptionRequestId;
        const result = await this.startTranscription(options, retryFailed, replaceSpeakerLabels);

        // An intentional stop or reset supersedes the original button request's result.
        return requestId === this.transcriptionRequestId && !this.disposed ? result : commandSuccess(undefined);
    }

    async retryIncompleteTranscription(replaceSpeakerLabels = false): Promise<CommandResult> {
        if (this.operationBlockReason) return commandFailure(this.operationBlockReason);
        const run = this.transcription.savedTranscript?.sourceRun;

        if (!run || run.status !== 'incomplete') return commandFailure('No incomplete transcription is available.');
        if (this.transcription.savedTranscript?.speakers && !replaceSpeakerLabels) {
            return commandFailure('Confirm replacing the existing speaker labels before retrying transcription.');
        }

        return this.startPreparedTranscription({
            mode: run.settings.mode ?? 'local',
            language: run.settings.language,
            model: run.settings.model ?? 'base',
            modelPath: run.settings.modelPath,
            maxContext: run.settings.maxContext,
            maxLen: run.settings.maxLen,
            splitOnWord: run.settings.splitOnWord ?? false,
            useVad: run.settings.useVad ?? false,
            microphoneGateEnabled: run.settings.microphoneGateEnabled ?? false,
        }, true, replaceSpeakerLabels);
    }

    async useLocalFallback(replaceSpeakerLabels = false): Promise<CommandResult> {
        if (this.operationBlockReason) return commandFailure(this.operationBlockReason);

        const control = this.transcriptionControl;
        const isModelDownloaded = control.useCustomModelFile ?
            Boolean(control.customModelFile?.path) : this.whisperModels.isDownloaded(control.model);
        if (!isModelDownloaded) return commandFailure('Download or select a local model before using Local fallback.');

        const incompleteRun = this.transcription.savedTranscript?.sourceRun;
        if (incompleteRun?.status === 'incomplete' && this.transcription.savedTranscript?.speakers && !replaceSpeakerLabels) {
            return commandFailure('Confirm replacing the existing speaker labels before retrying transcription.');
        }

        const switched = await this.setTranscriptionMode('local');
        if (!switched.ok) return switched;

        if (incompleteRun?.status === 'incomplete') {
            const preparation = control.requestStart(isModelDownloaded);
            if (preparation.status === 'failed') return commandFailure(preparation.message);
            return this.startPreparedTranscription(preparation.options, true, replaceSpeakerLabels);
        }

        return this.requestTranscriptionStart(replaceSpeakerLabels);
    }

    async startTranscription(options: StartTranscriptionOptions, retryFailed = false, replaceSpeakerLabels = false): Promise<CommandResult> {
        const audioPath = this.workspace.audioSourcePath;

        if (!this.adapter) return commandFailure('Transcription is not available.');
        if (!audioPath) return commandFailure('Choose an audio source before transcribing.');
        if (this.transcription.savedTranscript?.speakers && !replaceSpeakerLabels) {
            return commandFailure('Confirm replacing the existing speaker labels before transcribing again.');
        }
        if (!retryFailed && this.workspace.hasIncompleteSegment) {
            return commandFailure('Set both the start and end of the segment, with the end after the start.');
        }

        const operation = this.operations.begin('transcribing');

        if (!operation) return commandFailure('Another workspace operation is already running.');
        this.speakers.reset();

        const selectedSegment = retryFailed ?
            this.transcription.savedTranscript?.sourceRun?.settings.segment :
            this.workspace.selectedSegment ?? undefined;
        const sessionId = this.workspace.activeSessionId ?? undefined;
        const labelSpeakersRequested = this.speakers.enabled;
        const speakerComputeRequested = this.speakers.compute;
        const fileName = audioPath.split(/[/\\]/).pop() || audioPath;

        if (selectedSegment) {
            this.activityLog.appendEvent(
                `Transcribing segment ${selectedSegment.start.toFixed(2)} s — ${selectedSegment.end.toFixed(2)} s of ${fileName}`,
            );
        } else {
            this.activityLog.appendEvent(`Starting Whisper transcription for ${fileName}`);
        }

        const request: TranscriptionRunRequest = {
            audioPath,
            sessionId,
            segment: selectedSegment ? { ...selectedSegment } : undefined,
            options: { ...options },
            sourceAware: Boolean(this.workspace.activeSession?.tracks?.length),
            retryFailed,
            optimized: retryFailed ? (this.transcription.savedTranscript?.sourceRun?.settings.optimized ?? true) : this.workspace.audioMode === 'optimized',
            hideDuplicateSpeech: this.transcription.preferredDuplicateFilterEnabled,
        };
        this.transcriptionSettings = { operationId: operation.id, request, identifySpeakers: labelSpeakersRequested, speakerCompute: speakerComputeRequested };
        const startedAt = performance.now();
        const isCurrent = (): boolean => this.operations.owns(operation) && !this.disposed;

        try {
            const result = await this.transcription.start(request, isCurrent);

            if (result.status === 'replaced' || !isCurrent()) {
                return commandFailure('The transcription run is no longer active.');
            }
            if (result.status === 'failed') {
                if (sessionId) {
                    try {
                        const saved = await this.adapter.getSession(sessionId);
                        if (!isCurrent() || this.workspace.activeSessionId !== sessionId) return commandSuccess(undefined);
                        this.transcription.confirmPreviousTranscript(saved.transcript);
                    } catch (error: unknown) {
                        console.error('Failed to confirm the saved transcript after recognition failure', error);
                    }
                }
                if (!isCurrent()) return commandSuccess(undefined);
                this.activityLog.appendEvent(`Whisper transcription failed for ${fileName}`);
                void this.sessions.refresh();

                return commandFailure(result.message);
            }

            const durationSeconds = Math.max(0, performance.now() - startedAt) / 1000;

            this.activityLog.appendEvent(result.status === 'incomplete' ?
                `Whisper transcription is incomplete for ${fileName}` :
                `Whisper transcription finished for ${fileName}`);
            this.activityLog.appendEvent(`Processed ${fileName}: ${durationSeconds.toFixed(1)} s.`);
            void this.sessions.refresh();

            if (sessionId) {
                try {
                    const savedSession = await this.adapter.getSession(sessionId);
                    if (isCurrent() && this.workspace.activeSessionId === sessionId) {
                        runInAction(() => {
                            this.workspace.updateSessionMetadata(savedSession);
                            if (!request.sourceAware && result.status === 'success'
                                && savedSession.transcript?.recognitionRevision
                                && savedSession.transcript.recognitionRevision !== this.transcription.savedTranscript?.recognitionRevision) {
                                this.transcription.replaceSavedTranscript(savedSession.transcript);
                            }
                        });
                    }
                } catch (error: unknown) {
                    console.error('Failed to reload saved session after recognition', error);
                }
            }

            if (sessionId && result.status === 'success' && this.transcription.savedTranscript?.segments.some((segment) => segment.text.trim()) && labelSpeakersRequested && isCurrent()) {
                this.operations.transition(operation, 'analyzing-speakers');
                return await this.runSpeakerAnalysis(sessionId, { compute: speakerComputeRequested, audioMode: request.optimized ? 'optimized' : 'original', range: request.segment, recognitionRevision: this.transcription.savedTranscript?.recognitionRevision }, operation);
            }

            return commandSuccess(undefined);
        } finally {
            runInAction(() => {
                if (this.transcriptionSettings?.operationId === operation.id) this.transcriptionSettings = null;
                this.operations.finish(operation);
            });
        }
    }

    async stopTranscription(): Promise<CommandResult> {
        if (!this.adapter || this.operations.kind !== 'transcribing') {
            return commandFailure('No transcription is running.');
        }

        const operation = this.operations.active;

        if (!operation) return commandFailure('No transcription is running.');

        this.transcriptionRequestId += 1;
        const isCurrent = (): boolean => this.operations.owns(operation) && !this.disposed;
        const result = await this.transcription.stop(isCurrent);

        if (!isCurrent()) {
            return commandFailure('The transcription run is no longer active.');
        }
        if (!result.ok) return result;

        runInAction(() => {
            this.operations.finish(operation);
        });
        this.activityLog.appendEvent('Transcription stopped.');

        return commandSuccess(undefined);
    }

    async analyzeSpeakers(replaceExisting = false): Promise<CommandResult> {
        const sessionId = this.workspace.activeSessionId;

        if (!this.adapter || !sessionId || !this.transcription.savedTranscript?.segments.length) {
            return commandFailure('A saved transcript is required for speaker analysis.');
        }
        if (this.transcription.savedTranscript.speakers && !replaceExisting) {
            return commandFailure('Confirm replacing the existing speaker labels before analyzing again.');
        }

        const operation = this.operations.begin('analyzing-speakers');
        if (!operation) return commandFailure('Another workspace operation is already running.');

        try {
            return await this.runSpeakerAnalysis(sessionId, { compute: this.speakers.compute, audioMode: this.workspace.audioMode, recognitionRevision: this.transcription.savedTranscript?.recognitionRevision }, operation);
        } finally {
            runInAction(() => this.operations.finish(operation));
        }
    }

    private async runSpeakerAnalysis(
        sessionId: string,
        options: AnalyzeSpeakersOptions,
        operation: ForegroundOperation,
    ): Promise<CommandResult> {
        if (!this.adapter) return commandFailure('Speaker analysis is not available.');

        this.speakers.begin(options.compute);

        try {
            const active = await this.adapter.setActiveSession(sessionId);
            await this.awaitSpeakerStop(operation);
            if (!this.operations.owns(operation) || this.disposed || this.workspace.activeSessionId !== sessionId) {
                return commandSuccess(undefined);
            }
            if (!active) throw new Error('Could not activate session for speaker analysis');

            this.speakerAnalysisRequestStartedOperationId = operation.id;
            const session = await this.adapter.analyzeSpeakers(sessionId, options);
            await this.awaitSpeakerStop(operation);
            if (!this.operations.owns(operation) || this.disposed || this.workspace.activeSessionId !== sessionId) {
                return commandSuccess(undefined);
            }

            if (!session.transcript?.speakers) throw new Error('Speaker analysis returned no speaker metadata');

            runInAction(() => {
                this.transcription.replaceSavedTranscript(session.transcript ?? null);
                this.speakers.succeed();
            });
            void this.sessions.refresh();
            void this.speakers.refreshAssets();

            return commandSuccess(undefined);
        } catch (error: unknown) {
            await this.awaitSpeakerStop(operation);
            if (!this.operations.owns(operation) || this.disposed) return commandSuccess(undefined);
            console.error('Speaker analysis failed', error);
            this.activityLog.appendFailure(`Speaker analysis failed · session ${sessionId}`, error);
            const message = speakerErrorMessage(error) ?? 'Speaker analysis failed. The saved transcript is unchanged.';
            await this.speakers.refreshAssets();
            if (!this.operations.owns(operation) || this.disposed || this.workspace.activeSessionId !== sessionId) return commandSuccess(undefined);
            this.speakers.fail(message);

            return commandFailure(message);
        } finally {
            if (this.speakerAnalysisRequestStartedOperationId === operation.id) {
                this.speakerAnalysisRequestStartedOperationId = null;
            }
        }
    }

    async stopSpeakerAnalysis(): Promise<CommandResult> {
        if (!this.adapter || (this.operations.kind !== 'analyzing-speakers'
            && this.operations.kind !== 'preparing-speaker-assets')) {
            return commandFailure('No speaker analysis is running.');
        }

        const operation = this.operations.active;
        if (!operation) return commandFailure('No speaker analysis is running.');
        if (this.speakerStoppingOperationId === operation.id) return commandFailure('Speaker analysis is already stopping.');
        if (operation.kind === 'analyzing-speakers' && this.speakerAnalysisRequestStartedOperationId !== operation.id) {
            runInAction(() => {
                this.speakers.cancel();
                this.operations.finish(operation);
            });
            return commandSuccess(undefined);
        }

        let finishStop: () => void = () => undefined;
        this.speakerStoppingOperationId = operation.id;
        this.speakerStopCompletion = new Promise<void>((resolve) => { finishStop = resolve; });

        try {
            const stopped = await this.adapter.stopSpeakerAnalysis();
            if (!this.operations.owns(operation)) return commandSuccess(undefined);
            if (!stopped) {
                this.activityLog.appendFailure(`Speaker stop failed · operation ${operation.id}`, 'The service did not confirm cancellation.');
                return commandFailure('Speaker analysis could not be stopped.');
            }

            runInAction(() => {
                this.speakers.cancel();
                this.operations.finish(operation);
            });

            return commandSuccess(undefined);
        } catch (error: unknown) {
            console.error('Failed to stop speaker analysis', error);
            if (this.operations.owns(operation) && !this.disposed) this.activityLog.appendFailure(`Speaker stop failed · operation ${operation.id}`, error);
            return commandFailure('Speaker analysis could not be stopped.');
        } finally {
            this.speakerStopCompletion = null;
            this.speakerStoppingOperationId = null;
            finishStop();
        }
    }

    private async awaitSpeakerStop(operation: ForegroundOperation): Promise<void> {
        if (this.speakerStoppingOperationId === operation.id && this.speakerStopCompletion) {
            await this.speakerStopCompletion;
        }
    }

    async prepareSpeakerAssets(): Promise<CommandResult> {
        if (!this.adapter) return commandFailure('Speaker analysis assets are not available.');
        const operation = this.operations.begin('preparing-speaker-assets');
        if (!operation) return commandFailure('Another workspace operation is already running.');

        this.speakers.begin();
        this.speakers.updateProgress({ sessionId: this.workspace.activeSessionId ?? '', phase: 'downloading' });

        try {
            const assets = await this.adapter.prepareSpeakerAssets();
            await this.awaitSpeakerStop(operation);
            if (!this.operations.owns(operation) || this.disposed) return commandSuccess(undefined);
            runInAction(() => {
                this.speakers.setAssets(assets);
                this.speakers.succeed();
            });

            return commandSuccess(undefined);
        } catch (error: unknown) {
            await this.awaitSpeakerStop(operation);
            if (!this.operations.owns(operation) || this.disposed) return commandSuccess(undefined);
            console.error('Failed to prepare speaker analysis assets', error);
            this.activityLog.appendFailure('Speaker component preparation failed', error);
            const message = speakerErrorMessage(error) ?? 'Speaker analysis assets could not be prepared.';
            this.speakers.fail(message);
            return commandFailure(message);
        } finally {
            runInAction(() => this.operations.finish(operation));
        }
    }

    private async editSpeaker(call: (sessionId: string) => Promise<SessionDetails>): Promise<CommandResult> {
        const sessionId = this.workspace.activeSessionId;
        if (!this.adapter || !sessionId || !this.transcription.savedTranscript?.speakers) {
            return commandFailure('Speaker labels are not available for this session.');
        }
        const operation = this.operations.begin('editing-speakers');
        if (!operation) return commandFailure('Another workspace operation is already running.');
        const isCurrent = () => this.operations.owns(operation) && !this.disposed && this.workspace.activeSessionId === sessionId;

        try {
            const session = await call(sessionId);
            if (!isCurrent()) {
                return commandFailure('The session changed before the speaker edit finished.');
            }
            if (!session.transcript?.speakers) throw new Error('Speaker edit returned no speaker metadata');
            runInAction(() => {
                this.transcription.replaceSavedTranscript(session.transcript ?? null);
                this.workspace.updateSessionMetadata(session);
            });
            await this.sessions.refresh();
            if (!isCurrent()) return commandFailure('The session changed before the speaker edit finished.');

            return commandSuccess(undefined);
        } catch (error: unknown) {
            console.error('Failed to update speaker labels', error);
            return commandFailure('Speaker labels could not be updated.');
        } finally {
            runInAction(() => this.operations.finish(operation));
        }
    }

    renameSpeaker(speakerId: string, name: string): Promise<CommandResult> {
        const trimmed = name.trim();
        if (!trimmed) return Promise.resolve(commandFailure('Enter a speaker name.'));

        return this.editSpeaker((sessionId) => this.adapter!.renameSpeaker(sessionId, speakerId, trimmed));
    }

    assignSpeaker(span: SessionRawSpan | SessionSpeakerAssignment, speakerId: string | null): Promise<CommandResult> {
        return this.editSpeaker((sessionId) => this.adapter!.assignSpeaker(sessionId, span, speakerId));
    }

    mergeSpeakers(sourceId: string | null, targetId: string | null): Promise<CommandResult> {
        if (sourceId === targetId) return Promise.resolve(commandFailure('Choose a different speaker to merge.'));

        return this.editSpeaker((sessionId) => this.adapter!.mergeSpeakers(sessionId, sourceId, targetId));
    }

    clearWorkspace(): CommandResult {
        if (this.operations.isBusy) return commandFailure('Another workspace operation is already running.');

        this.transcriptionRequestId += 1;
        this.speakers.reset();
        void this.adapter?.setActiveSession(null).catch((error: unknown) => {
            console.error('Failed to clear the active session', error);
        });
        this.workspace.clearWorkspace();
        this.obsidian.dismiss();
        this.summary.leaveSession();
        this.transcription.clear();

        return commandSuccess(undefined);
    }

    get summaryContinuation(): { options: Readonly<RecordingSummaryOptions>; onContinue: () => void } | undefined {
        const sessionId = this.workspace.activeSessionId;
        const transcript = this.transcription.savedTranscript;
        const draft = transcript?.summaryDraft;
        // The main-process reader validates exact source hashes, cursor coverage and provenance.
        if (this.disposed || !this.canSummarize || !draft || !supportsSummaryDraft(draft)) return undefined;
        const options = Object.freeze({ ...draft.options });
        const operationRevision = this.operations.revision;
        return { options, onContinue: () => {
            if (this.disposed || this.workspace.activeSessionId !== sessionId || this.transcription.savedTranscript !== transcript
                || this.operations.revision !== operationRevision || this.operations.isBusy
                || this.summary.modelStatus?.state !== 'ready' || this.summary.modelError
                || !sameRecordingSummaryOptions(draft.options, options)) return;
            void this.generateSummary(options);
        } };
    }

    get canSummarize(): boolean {
        return Boolean(this.adapter && this.workspace.activeSessionId && !this.transcription.isIncomplete
            && !this.transcription.draftTranscript && this.transcription.savedTranscript?.segments.some((segment) => segment.text.trim()));
    }

    async generateSummary(options?: RecordingSummaryOptions): Promise<void> {
        const sessionId = this.workspace.activeSessionId;
        let transcript = this.transcription.savedTranscript;
        if (this.disposed || !sessionId || !transcript || !this.canSummarize || this.summary.modelStatus?.state !== 'ready') return;
        await this.summary.generate(sessionId, options, (summary) => {
            if (!this.disposed && this.workspace.activeSessionId === sessionId && this.transcription.savedTranscript === transcript) {
                this.transcription.setSummary(summary);
                transcript = this.transcription.savedTranscript;
            }
        }, (draft) => {
            if (!this.disposed && this.workspace.activeSessionId === sessionId && this.transcription.savedTranscript === transcript) {
                this.transcription.setSummaryDraft(draft);
                transcript = this.transcription.savedTranscript;
            }
        });
    }

    async revealSessionFolder(sessionId: string): Promise<CommandResult> {
        if (!this.adapter) return commandFailure('Sessions are not available.');

        try {
            const opened = await this.adapter.revealSessionFolder(sessionId);
            if (!opened) return commandFailure('Failed to open the session folder.');

            return commandSuccess(undefined);
        } catch (error: unknown) {
            console.error('Failed to reveal session folder', error);

            return commandFailure('Failed to open the session folder.');
        }
    }

    async saveText(content: string): Promise<CommandResult> {
        if (this.exportBlockReason) return commandFailure(this.exportBlockReason);
        if (!this.adapter) return commandFailure('Saving text is not available.');

        try {
            const result = await this.adapter.saveText(content);

            return result.ok ? commandSuccess(undefined) : commandFailure('Failed to save the transcript.');
        } catch (error: unknown) {
            console.error('Failed to save transcript text', error);

            return commandFailure('Failed to save the transcript.');
        }
    }

    async setTranscriptDuplicateFilterEnabled(enabled: boolean): Promise<CommandResult> {
        const sessionId = this.workspace.activeSessionId;

        if (!this.adapter || !sessionId || !this.transcription.duplicateFilterAvailable) {
            return commandFailure('Duplicate filtering is not available for this transcript.');
        }
        const operation = this.operations.begin('filtering-transcript');

        if (!operation) return commandFailure('Another workspace operation is already running.');

        try {
            const session = await this.adapter.setTranscriptDuplicateFilter(sessionId, enabled);

            if (!this.operations.owns(operation) || this.disposed || this.workspace.activeSessionId !== sessionId) {
                return commandFailure('The session was replaced before duplicate filtering finished.');
            }

            runInAction(() => {
                this.transcription.replaceSavedTranscript(session.transcript ?? null);
                this.transcription.setDuplicateFilterPreference(enabled);
            });
            void this.adapter.setUiPreference('transcriptDuplicateFilterEnabled', enabled).catch((error: unknown) => {
                console.error('Failed to save transcript duplicate filter preference', error);
                this.activityLog.appendEvent('The duplicate filter preference could not be saved.');
            });
            void this.sessions.refresh();

            return commandSuccess(undefined);
        } catch (error: unknown) {
            console.error('Failed to update transcript duplicate filtering', error);

            return commandFailure('Duplicate filtering could not be updated.');
        } finally {
            runInAction(() => {
                this.operations.finish(operation);
            });
        }
    }

    async openDevTools(): Promise<void> {
        try {
            await this.adapter?.openDevTools();
        } catch (error: unknown) {
            console.error('Failed to open devtools', error);
        }
    }

    getUiPreference<K extends UiPreferenceKey>(key: K): Promise<UiPreferenceValueMap[K] | null> {
        return this.adapter?.getUiPreference(key) ?? Promise.resolve(null);
    }

    updateTranscriptionSettingsDraft(update: (control: TranscriptionControlStore) => void): CommandResult {
        const blockReason = this.transcriptionSettingsBlockReason;
        if (blockReason) return commandFailure(blockReason);

        runInAction(() => update(this.transcriptionControl));
        return commandSuccess(undefined);
    }

    async updateTranscriptionSettings(update: (control: TranscriptionControlStore) => void): Promise<CommandResult> {
        const previous = this.transcriptionControl.settings;
        const draft = this.updateTranscriptionSettingsDraft(update);
        if (!draft.ok) return draft;

        return this.runSettingsAction(async () => {
            try {
                const saved = await this.adapter!.saveTranscriptionSettings(this.transcriptionControl.settings);
                if (!this.disposed) runInAction(() => this.transcriptionControl.applySettings(saved));
            } catch (error: unknown) {
                if (!this.disposed) runInAction(() => this.transcriptionControl.applySettings(previous));
                try {
                    await this.adapter!.saveTranscriptionSettings(previous);
                } catch (rollbackError: unknown) {
                    console.error('Failed to roll back transcription settings', rollbackError);
                }
                throw error;
            }
        }, 'Could not save transcription settings.');
    }

    async setTranscriptionMode(mode: TranscriptionMode): Promise<CommandResult> {
        const blockReason = this.connectionSettingsBlockReason;
        if (blockReason) return commandFailure(blockReason);

        return this.updateTranscriptionSettings((control) => control.setMode(mode));
    }

    async saveRemoteConnection(baseUrl: string, apiKey?: string): Promise<CommandResult> {
        const blockReason = this.connectionSettingsBlockReason;
        if (blockReason) return commandFailure(blockReason);
        const urlError = getRemoteBaseUrlError(baseUrl);
        if (urlError) return commandFailure(urlError);

        const previous = this.transcriptionControl.settings;
        const previousStatus = this.transcriptionControl.remoteConnectionStatus;
        return this.runSettingsAction(async () => {
            runInAction(() => this.transcriptionControl.setRemoteBaseUrl(baseUrl));
            try {
                // One main-process transaction persists the URL/key and settings,
                // rolling both back if either write fails.
                const status = await this.adapter!.saveRemoteConnection({
                    baseUrl,
                    ...(apiKey === undefined ? {} : { apiKey }),
                });
                if (!this.disposed) runInAction(() => this.transcriptionControl.setRemoteConnectionStatus(status));
            } catch (error: unknown) {
                if (!this.disposed) runInAction(() => {
                    this.transcriptionControl.applySettings(previous);
                    this.transcriptionControl.setRemoteConnectionStatus(previousStatus);
                });
                throw error;
            }
        }, 'Could not save the remote connection.');
    }

    async testRemoteConnection(baseUrl: string, apiKey?: string): Promise<CommandResult<RemoteConnectionTestResult>> {
        const blockReason = this.connectionSettingsBlockReason;
        if (blockReason) return commandFailure(blockReason);
        const urlError = getRemoteBaseUrlError(baseUrl);
        if (urlError) return commandFailure(urlError);

        const settings = {
            ...this.transcriptionControl.settings,
            remote: { ...this.transcriptionControl.settings.remote, baseUrl },
        };
        return this.runSettingsAction(
            () => this.adapter!.testRemoteConnection({
                baseUrl,
                ...(apiKey === undefined ? {} : { apiKey }),
            }, settings),
            'Could not test the remote connection.',
        );
    }

    async setUiPreference<K extends UiPreferenceKey>(key: K, value: UiPreferenceValueMap[K]): Promise<void> {
        await this.adapter?.setUiPreference(key, value);
    }

    private async hydrateTranscriptionSettings(): Promise<void> {
        if (!this.adapter) return;
        const settingsRevision = this.transcriptionControl.settingsRevision;
        const operationRevision = this.operations.revision;

        try {
            const rawSettings = await this.adapter.getUiPreference('transcriptionSettings');
            if (this.disposed || !this.initialized || this.transcriptionControl.settingsRevision !== settingsRevision
                || this.operations.revision !== operationRevision) return;

            // Flat legacy settings must be upgraded before applySettings reads nested fields.
            runInAction(() => this.transcriptionControl.applySettings(
                normalizeTranscriptionSettings(rawSettings) ?? DEFAULT_TRANSCRIPTION_SETTINGS));
            const status = await this.adapter.getRemoteConnectionStatus();
            if (this.disposed || !this.initialized || this.transcriptionControl.settingsRevision !== settingsRevision
                || this.operations.revision !== operationRevision) return;
            runInAction(() => this.transcriptionControl.setRemoteConnectionStatus(status));
        } catch (error: unknown) {
            console.error('Failed to load transcription settings', error);
        }
    }

    private async runSettingsAction<T>(action: () => Promise<T>, failureMessage: string): Promise<CommandResult<T>> {
        if (!this.adapter) return commandFailure('Transcription settings are not available.');
        if (this.settingsActionPendingValue) return commandFailure('Wait for the current settings save to finish.');

        runInAction(() => { this.settingsActionPendingValue = true; });
        try {
            return commandSuccess(await action());
        } catch (error: unknown) {
            console.error(failureMessage, error);
            return commandFailure(failureMessage);
        } finally {
            runInAction(() => { this.settingsActionPendingValue = false; });
        }
    }

    private acceptSession(session: SessionDetails): void {
        if (this.workspace.activeSessionId !== session.id) this.obsidian.dismiss();
        if (this.workspace.activeSessionId !== session.id) this.summary.leaveSession();
        else this.summary.clearError();
        void this.adapter?.setActiveSession(session.id).catch((error: unknown) => {
            console.error('Failed to update the active session', error);
        });
        if (this.workspace.activeSessionId !== session.id) this.speakers.reset();
        for (const source of session.transcript?.sourceRun?.sources ?? []) {
            if (source.status !== 'completed') this.activityLog.appendEvent(`Saved transcription result · session ${session.id}: source=${source.source}; status=${source.status}; error=${source.error ?? 'not available'}`);
        }
        for (const track of session.tracks ?? []) {
            if (track.failure) this.activityLog.appendFailure(`Recording source stopped early · session ${session.id} · ${track.source}`, track.failure);
        }
        this.workspace.replaceWorkspace(session);
        this.transcription.replaceSavedTranscript(session.transcript ?? null);
        void this.sessions.refresh();
    }

}
