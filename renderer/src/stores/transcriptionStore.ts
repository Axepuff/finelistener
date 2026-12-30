import type { RecordingSource, SessionSummary, SessionSummaryDraft, SessionTranscriptSegmentV1, SessionTranscriptV1 } from 'electron/src/types/sessions';
import type { TranscribeOpts, TranscriptionProgressEvent, TranscriptionTextEvent, TranscribeResult, TranscriptionMode } from 'electron/src/types/transcription';
import type { WhisperModelName } from 'electron/src/types/whisper';
import type { ActivityLogStore } from './activityLogStore';
import { ProgressEstimate } from './progressEstimate';
import { makeAutoObservable, observableRef, runInAction } from 'mobx';
import type { TranscriptionRunOutcome } from 'renderer/src/features/transcribe-state/src/model/transcriptionWorkflow';
import type { RendererAdapter } from './rendererAdapter';
import { transcriptToPlainText, parseTranscript, transcriptToHtml, transcriptToText, structuredResultToTranscript } from './transcriptFormat';
import { commandFailure, commandSuccess, type CommandResult, type DeepReadonly, type Segment } from './types';

export interface StartTranscriptionOptions {
    language: string;
    mode?: TranscriptionMode;
    model?: WhisperModelName;
    modelPath?: string;
    maxContext?: number;
    maxLen?: number;
    splitOnWord: boolean;
    useVad: boolean;
    microphoneGateEnabled?: boolean;
}

export interface TranscriptionRunRequest {
    readonly audioPath: string;
    readonly sessionId?: string;
    readonly sourceAware?: boolean;
    readonly retryFailed?: boolean;
    readonly optimized?: boolean;
    readonly hideDuplicateSpeech?: boolean;
    readonly segment?: Readonly<Segment>;
    readonly options: Readonly<StartTranscriptionOptions>;
}

export type TranscriptionRunResult =
    | { readonly status: 'success' | 'incomplete' }
    | { readonly status: 'replaced' }
    | { readonly status: 'failed'; readonly message: string };

/** Owns one transcription run, its streaming listeners, and the visible transcript state. */
export class TranscriptionStore {
    readonly estimate = new ProgressEstimate();
    private savedTranscriptValue: DeepReadonly<SessionTranscriptV1> | null = null;

    previousTranscriptKept = false;

    confirmPreviousTranscript(transcript: SessionTranscriptV1 | undefined): void {
        this.previousTranscriptKept = Boolean(this.runOutcome === 'error' && this.savedTranscriptValue?.segments.length
            && JSON.stringify(transcript) === JSON.stringify(this.savedTranscriptValue));
    }

    private draftSource = '';

    private sourceDrafts: Partial<Record<RecordingSource, { text: string; offset: number }>> = {};

    private sourceSessionId: string | null = null;

    private isRetryRun = false;

    private stopCompletion: Promise<void> | null = null;

    private stoppingRunId: number | null = null;

    private draftOffsetSeconds = 0;

    private runId = 0;

    private activeRunId: number | null = null;

    private runModeValue: TranscriptionMode = 'local';

    private runIsCurrent: (() => boolean) | null = null;

    private lifecycleId = 0;

    private initialized = false;

    private disposed = false;

    private unsubscribeFunctions: Array<() => void> = [];

    private progressValue: number | null = null;

    private runOutcomeValue: TranscriptionRunOutcome = 'none';

    private runErrorMessageValue: string | null = null;

    private duplicateFilterPreferenceValue = true;

    private duplicateFilterPreferenceRequestId = 0;

    constructor(private readonly adapter: RendererAdapter | null, private readonly activityLog: ActivityLogStore | null = null) {
        makeAutoObservable<this, 'adapter' | 'activityLog' | 'savedTranscriptValue' | 'runIsCurrent' | 'unsubscribeFunctions' | 'stopCompletion' | 'stoppingRunId'>(this, {
            adapter: false, activityLog: false,
            // Saved transcripts are replaced as a whole, including speaker and summary edits.
            savedTranscriptValue: observableRef,
            stopCompletion: false,
            stoppingRunId: false,
            runIsCurrent: false,
            unsubscribeFunctions: false,
        }, { autoBind: true });
    }

    get progress(): number {
        return this.progressValue ?? 0;
    }

    get reportedProgress(): number | null {
        return this.progressValue;
    }

    get recognitionStarted(): boolean {
        return this.progressValue !== null || Boolean(this.draftSource || Object.keys(this.sourceDrafts).length);
    }

    get isRunning(): boolean {
        return this.activeRunId !== null;
    }

    get runMode(): TranscriptionMode {
        return this.runModeValue;
    }

    get runOutcome(): TranscriptionRunOutcome {
        return this.runOutcomeValue;
    }

    get runErrorMessage(): string | null {
        return this.runErrorMessageValue;
    }

    get savedTranscript(): DeepReadonly<SessionTranscriptV1> | null {
        return this.savedTranscriptValue;
    }

    get isIncomplete(): boolean {
        return this.savedTranscriptValue?.sourceRun?.status === 'incomplete';
    }

    get hasCompletedSources(): boolean {
        return this.savedTranscriptValue?.sourceRun?.sources.some((source) => source.status === 'completed') ?? false;
    }

    get allSourcesFailed(): boolean {
        const sources = this.savedTranscriptValue?.sourceRun?.sources;

        return this.isIncomplete && Boolean(sources?.length) && sources?.every((source) => source.status === 'failed') === true;
    }

    get draftTranscript(): DeepReadonly<SessionTranscriptV1> | null {
        if (Object.keys(this.sourceDrafts).length > 0) {
            const segments: SessionTranscriptSegmentV1[] = this.isRetryRun ?
                (this.savedTranscriptValue?.segments.map((segment) => ({
                    ...segment,
                    words: segment.words?.map((word) => ({ ...word })),
                    rawSpan: segment.rawSpan ? { ...segment.rawSpan } : undefined,
                })) ?? []) : [];

            for (const source of ['system', 'microphone'] as const) {
                const draft = this.sourceDrafts[source];

                if (draft) segments.push(...parseTranscript(draft.text, draft.offset, true).segments.map((segment) => ({ ...segment, source })));
            }

            segments.sort((left, right) => left.startSec - right.startSec);

            return { version: 1, segments };
        }
        return this.draftSource ?
            parseTranscript(this.draftSource, this.draftOffsetSeconds, true) :
            null;
    }

    get visibleTranscript(): DeepReadonly<SessionTranscriptV1> | null {
        return this.draftTranscript ?? this.savedTranscriptValue;
    }

    get timecodedText(): string {
        return transcriptToText(this.visibleTranscript);
    }

    get plainText(): string {
        return transcriptToPlainText(this.visibleTranscript);
    }

    get renderedHtml(): string {
        return transcriptToHtml(this.visibleTranscript);
    }

    get hasVisibleTranscript(): boolean {
        return Boolean(this.visibleTranscript?.segments.length);
    }

    get preferredDuplicateFilterEnabled(): boolean {
        return this.duplicateFilterPreferenceValue;
    }

    get duplicateFilterEnabled(): boolean {
        return this.savedTranscriptValue?.sourceRun ?
            this.savedTranscriptValue.presentation?.duplicateFilter?.enabled ?? false :
            this.duplicateFilterPreferenceValue;
    }

    get duplicateFilterAvailable(): boolean {
        return this.hasCompletedSources;
    }

    get duplicateFilterFailed(): boolean {
        return this.savedTranscriptValue?.presentation?.duplicateFilter?.status === 'failed';
    }

    initialize(): void {
        if (this.initialized) return;

        this.initialized = true;
        this.disposed = false;
        this.lifecycleId += 1;

        if (!this.adapter) return;

        const lifecycleId = this.lifecycleId;

        const preferenceRequestId = ++this.duplicateFilterPreferenceRequestId;

        void this.adapter.getUiPreference('transcriptDuplicateFilterEnabled').then((enabled) => {
            if (!this.initialized || this.disposed || this.lifecycleId !== lifecycleId
                || this.duplicateFilterPreferenceRequestId !== preferenceRequestId) return;

            runInAction(() => {
                this.duplicateFilterPreferenceValue = enabled;
            });
        }).catch((error: unknown) => {
            console.error('Failed to load transcript duplicate filter preference', error);
        });

        this.unsubscribeFunctions = [
            this.adapter.onTranscribeText((event) => this.handleTranscribeText(event)),
            this.adapter.onTranscribeProgress((event) => this.handleTranscribeProgress(event)),
        ];
    }

    dispose(): void {
        if (!this.initialized) return;

        this.initialized = false;
        this.disposed = true;
        this.lifecycleId += 1;
        this.invalidateRun();
        this.unsubscribeFunctions.forEach((unsubscribe) => unsubscribe());
        this.unsubscribeFunctions = [];
    }

    async start(request: TranscriptionRunRequest, isCurrent: () => boolean): Promise<TranscriptionRunResult> {
        if (!this.adapter) return { status: 'failed', message: 'Transcription is not available.' };
        if (this.disposed) return { status: 'failed', message: 'The transcription run is no longer active.' };
        if (this.activeRunId !== null) {
            return { status: 'failed', message: 'A transcription run is already active.' };
        }
        if (!isCurrent()) return { status: 'replaced' };

        const mode = request.options.mode ?? 'local';
        const runId = this.beginRun(request.segment, isCurrent, mode);
        const lifecycleId = this.lifecycleId;

        this.sourceSessionId = request.sourceAware ? request.sessionId ?? null : null;
        this.isRetryRun = request.retryFailed === true;
        const transcribeOptions: TranscribeOpts = {
            runId,
            language: request.options.language,
            mode,
            model: request.options.model,
            sessionId: request.sessionId,
            optimized: request.optimized,
            modelPath: request.options.modelPath,
            maxContext: request.options.maxContext ?? -1,
            maxLen: request.options.maxLen ?? 0,
            splitOnWord: request.options.splitOnWord,
            useVad: request.options.useVad,
            microphoneGateEnabled: request.options.microphoneGateEnabled,
            segment: request.segment ? { ...request.segment } : undefined,
        };

        try {
            if (request.sourceAware && request.sessionId) {
                const session = await this.adapter.transcribeSession(request.sessionId, {
                    ...transcribeOptions,
                    retryFailed: request.retryFailed,
                    optimized: request.optimized,
                    hideDuplicateSpeech: request.hideDuplicateSpeech,
                    microphoneGateEnabled: request.options.microphoneGateEnabled,
                });

                if (this.stoppingRunId === runId && this.stopCompletion) await this.stopCompletion;
                if (!this.isRunCurrent(runId, lifecycleId, isCurrent)) return { status: 'replaced' };

                runInAction(() => {
                    const progress = this.progressValue;

                    this.replaceSavedTranscript(session.transcript ?? null);
                    this.progressValue = this.isIncomplete ? progress : 100;
                });

                if (this.allSourcesFailed) {
                    return { status: 'failed', message: 'Transcription failed for all recording sources.' };
                }

                return { status: this.isIncomplete ? 'incomplete' : 'success' };
            }

            const transcriptSource = await this.adapter.transcribe(request.audioPath, transcribeOptions);

            if (this.stoppingRunId === runId && this.stopCompletion) await this.stopCompletion;
            if (!this.isRunCurrent(runId, lifecycleId, isCurrent)) return { status: 'replaced' };

            runInAction(() => {
                this.completeRun(runId, transcriptSource);
            });

            return { status: 'success' };
        } catch (error: unknown) {
            if (this.stoppingRunId === runId && this.stopCompletion) await this.stopCompletion;
            if (!this.isRunCurrent(runId, lifecycleId, isCurrent)) return { status: 'replaced' };

            console.error('Whisper transcription failed', error);
            this.activityLog?.appendFailure(`Transcription failed · session ${request.sessionId ?? 'unsaved'} · run ${runId}`, error);
            runInAction(() => {
                this.failRun(runId, 'Transcription failed.');
            });

            return { status: 'failed', message: 'Transcription failed.' };
        }
    }

    async stop(isCurrent: () => boolean): Promise<CommandResult> {
        if (!this.adapter || this.activeRunId === null) return commandFailure('No transcription is running.');
        if (this.stopCompletion && this.stoppingRunId === this.activeRunId) return commandFailure('Transcription is already stopping.');

        const runId = this.activeRunId;
        const lifecycleId = this.lifecycleId;
        let finishStop: () => void = () => undefined;

        // Let cancellation own the final state even if the inference request settles first.
        this.stoppingRunId = runId;
        this.stopCompletion = new Promise<void>((resolve) => { finishStop = resolve; });

        try {
            const stopped = await this.adapter.stopTranscription();

            if (!this.isRunCurrent(runId, lifecycleId, isCurrent)) {
                return commandFailure('The transcription run is no longer active.');
            }

            if (!stopped) {
                this.activityLog?.appendFailure(`Transcription stop failed · run ${runId}`, 'The service did not confirm cancellation.');
                return commandFailure('No transcription is running.');
            }

            const sourceSessionId = this.sourceSessionId;

            if (sourceSessionId) {
                try {
                    const session = await this.adapter.getSession(sourceSessionId);

                    if (!this.isRunCurrent(runId, lifecycleId, isCurrent)) {
                        return commandFailure('The transcription run is no longer active.');
                    }
                    runInAction(() => {
                        this.savedTranscriptValue = session.transcript ?? null;
                        this.sourceDrafts = {};
                    });
                } catch (error: unknown) {
                    console.error('Failed to reload completed recording source transcripts', error);
                    if (this.isRunCurrent(runId, lifecycleId, isCurrent)) this.activityLog?.appendFailure(`Reload completed source transcripts failed · run ${runId}`, error);
                }
            }
            runInAction(() => {
                this.stopRun(runId);
            });

            return commandSuccess(undefined);
        } catch (error: unknown) {
            if (!this.isRunCurrent(runId, lifecycleId, isCurrent)) {
                return commandFailure('The transcription run is no longer active.');
            }

            console.error('Failed to stop Whisper transcription', error);
            this.activityLog?.appendFailure(`Transcription stop failed · run ${runId}`, error);

            return commandFailure('Failed to stop transcription.');
        } finally {
            if (this.stoppingRunId === runId) {
                this.stopCompletion = null;
                this.stoppingRunId = null;
            }
            finishStop();
        }
    }

    setSummary(summary: SessionSummary): void {
        if (this.savedTranscriptValue) this.savedTranscriptValue = { ...this.savedTranscriptValue, summary, summaryDraft: undefined };
    }

    setSummaryDraft(summaryDraft: SessionSummaryDraft): void {
        if (this.savedTranscriptValue) this.savedTranscriptValue = { ...this.savedTranscriptValue, summaryDraft };
    }

    replaceSavedTranscript(transcript: DeepReadonly<SessionTranscriptV1> | null): void {
        this.invalidateRun();
        this.savedTranscriptValue = transcript;
        this.runModeValue = transcript?.sourceRun?.settings.mode ?? 'local';
        this.previousTranscriptKept = false;
        this.draftSource = '';
        this.sourceDrafts = {};
        this.draftOffsetSeconds = 0;
        this.progressValue = null;
        this.runOutcomeValue = this.isIncomplete ? 'error' : transcript ? 'success' : 'none';
        this.runErrorMessageValue = this.allSourcesFailed ? 'Transcription failed for all recording sources.' :
            this.isIncomplete ? 'Transcription is incomplete. Retry the remaining sources.' : null;
    }

    clear(): void {
        this.replaceSavedTranscript(null);
    }

    setDuplicateFilterPreference(enabled: boolean): void {
        this.duplicateFilterPreferenceRequestId += 1;
        this.duplicateFilterPreferenceValue = enabled;
    }

    private beginRun(segment: Segment | undefined, isCurrent: () => boolean, mode: TranscriptionMode): number {
        this.estimate.start();
        this.runId += 1;
        this.activeRunId = this.runId;
        this.runModeValue = mode;
        this.runIsCurrent = isCurrent;
        this.draftSource = '';
        this.sourceDrafts = {};
        this.draftOffsetSeconds = segment?.start ?? 0;
        this.progressValue = null;
        this.runOutcomeValue = 'none';
        this.previousTranscriptKept = false;
        this.runErrorMessageValue = null;

        return this.runId;
    }

    private completeRun(runId: number, transcriptSource: TranscribeResult): void {
        if (this.activeRunId !== runId) return;

        this.savedTranscriptValue = typeof transcriptSource === 'string' ?
            parseTranscript(transcriptSource, this.draftOffsetSeconds) :
            structuredResultToTranscript(transcriptSource, this.draftOffsetSeconds);
        this.draftSource = '';
        this.sourceDrafts = {};
        this.progressValue = 100;
        this.runOutcomeValue = 'success';
        this.runErrorMessageValue = null;
        this.activeRunId = null;
        this.runIsCurrent = null;
    }

    private failRun(runId: number, message: string): void {
        if (this.activeRunId !== runId) return;

        this.progressValue = null;
        this.runOutcomeValue = 'error';
        this.runErrorMessageValue = message;
        this.activeRunId = null;
        this.runIsCurrent = null;
    }

    private stopRun(runId: number): void {
        if (this.activeRunId !== runId) return;

        this.runId += 1;
        this.activeRunId = null;
        this.runIsCurrent = null;
        this.runOutcomeValue = 'stopped';
        this.runErrorMessageValue = null;
    }

    private invalidateRun(): void {
        this.runId += 1;
        this.activeRunId = null;
        this.runIsCurrent = null;
    }

    private isRunCurrent(runId: number, lifecycleId: number, isCurrent: () => boolean): boolean {
        return !this.disposed
            && this.lifecycleId === lifecycleId
            && this.activeRunId === runId
            && this.runId === runId
            && isCurrent();
    }

    private handleTranscribeText(event: TranscriptionTextEvent): void {
        if (!event || typeof event.chunk !== 'string') return;
        if (!this.isEventCurrent(event.runId)) return;

        if (this.runModeValue === 'remote') {
            if (event.reset && !event.chunk) {
                if (event.source) delete this.sourceDrafts[event.source];
                else this.draftSource = '';
            }
            return;
        }

        if (event.source) {
            if (event.reset && !event.chunk) {
                delete this.sourceDrafts[event.source];
                return;
            }
            const previous = event.reset ? undefined : this.sourceDrafts[event.source];

            this.sourceDrafts[event.source] = {
                text: (previous?.text ?? '') + event.chunk,
                offset: event.offsetSec ?? previous?.offset ?? this.draftOffsetSeconds,
            };
        } else {
            this.draftSource = event.reset ? event.chunk : this.draftSource + event.chunk;
        }
    }

    private handleTranscribeProgress(event: TranscriptionProgressEvent): void {
        if (!event || !Number.isFinite(event.value) || !this.isEventCurrent(event.runId)) return;
        if (this.runModeValue === 'remote') return;

        this.progressValue = Math.min(100, Math.max(0, event.value));
        this.estimate.update(this.progressValue / 100);
    }

    private isEventCurrent(runId: number): boolean {
        return this.activeRunId === runId
            && this.runId === runId
            && this.runIsCurrent?.() === true
            && !this.disposed;
    }
}
