import { defaultRecordingSummaryOptions, recordingSummaryGenerationVersion } from '../../../electron/src/types/summaryOptions';
import type { RecordingState } from 'electron/src/services/RecordingService';
import type { SessionDetails, SessionTranscriptV1, SessionSummaryDraft, SummaryProgressEvent, SummaryGenerationResult } from 'electron/src/types/sessions';
import type { TranscribeOpts } from 'electron/src/types/transcription';
import { describe, expect, it, vi } from 'vitest';
import { AppStore } from './appStore';
import type { RendererAdapter } from './rendererAdapter';
import { createFakeRendererAdapter } from './testing/fakeRendererAdapter';

const createSession = (overrides: Partial<SessionDetails> = {}): SessionDetails => ({
    id: 'session-1',
    title: 'Session 1',
    createdAt: 1,
    updatedAt: 1,
    sourceKind: 'imported',
    hasTranscript: false,
    audioMode: 'original',
    audioOriginalPath: 'C:\\audio\\source.mp3',
    audioWavPath: 'C:\\audio\\source.wav',
    ...overrides,
});

const transcriptionOptions = {
    language: 'en',
    model: 'base' as const,
    splitOnWord: true,
    useVad: true,
};

const createDeferred = <T>() => {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
    return { promise, resolve };
};

const finalizeResult = (session: SessionDetails) => ({
    recordingId: 'recording-1', sessionId: session.id, sourceWarnings: [],
});

const sourceTranscript: SessionTranscriptV1 = {
    version: 1,
    segments: [{ source: 'system', startSec: 0, endSec: 2, text: 'Saved source transcript' }],
    sourceRun: {
        status: 'completed',
        settings: { language: 'en' },
        sources: [
            {
                source: 'system',
                status: 'completed',
                segments: [{ source: 'system', startSec: 0, endSec: 2, text: 'Saved source transcript' }],
            },
            { source: 'microphone', status: 'completed', segments: [] },
        ],
    },
};

describe('AppStore', () => {
    it('does not export a different session when switching while Obsidian options load', async () => {
        const options = createDeferred<Awaited<ReturnType<RendererAdapter['obsidian']['getOptions']>>>();
        const { adapter } = createFakeRendererAdapter({
            getSession: (id) => Promise.resolve(createSession({ id, transcript: sourceTranscript })),
        });
        vi.spyOn(adapter.obsidian, 'getOptions').mockReturnValue(options.promise);
        const write = vi.spyOn(adapter.obsidian, 'exportNote');
        const store = new AppStore(adapter);
        await store.openSession('first');
        const exporting = store.obsidian.start();
        await store.openSession('second');
        options.resolve({ folder: { id: 'notes', label: 'Meetings' }, plain: true, timestamped: false });
        await exporting;
        expect(write).not.toHaveBeenCalled();
        expect(store.obsidian.stage).toBe('idle');
        expect(store.obsidian.busy).toBe(false);
    });

    it('blocks conflicting public commands through recording and saving while retaining the workspace', async () => {
        const oldSession = createSession({ transcript: sourceTranscript });
        const recorded = createSession({ id: 'recorded', sourceKind: 'recorded' });
        const saving = createDeferred<ReturnType<typeof finalizeResult>>();
        let recordingState: (state: RecordingState) => void = () => undefined;
        const fake = createFakeRendererAdapter({
            getSession: vi.fn((id) => Promise.resolve(id === recorded.id ? recorded : oldSession)),
            importAudio: vi.fn(() => Promise.resolve(oldSession)),
            importDroppedAudio: vi.fn(() => Promise.resolve(oldSession)),
            saveText: vi.fn(() => Promise.resolve({ ok: true })),
            transcribe: vi.fn(() => Promise.resolve('')),
            onRecordingState: (callback) => { recordingState = callback; return () => { recordingState = () => undefined; }; },
            isRecordingAvailable: () => Promise.resolve(true),
            startSystemRecording: vi.fn(() => {
                recordingState('recording');
                return Promise.resolve({ recordingId: 'recording-1', startedAt: 1 });
            }),
            stopSystemRecording: () => saving.promise,
        });
        const { adapter } = fake;
        const store = new AppStore(adapter);
        store.initialize();
        try {
            expect((await store.openSession(oldSession.id)).ok).toBe(true);
            expect((await store.recording.startRecording()).ok).toBe(true);
            expect((await store.recording.startRecording()).ok).toBe(false);
            expect((await store.requestTranscriptionStart()).ok).toBe(false);
            expect((await store.startTranscription(transcriptionOptions)).ok).toBe(false);
            expect((await store.importAudio()).ok).toBe(false);
            expect((await store.importAudio(new File([], 'audio.wav'))).ok).toBe(false);
            expect((await store.openSession('other')).ok).toBe(false);
            expect((await store.saveText('Stored text')).ok).toBe(false);
            expect(store.clearWorkspace().ok).toBe(false);
            expect((await store.revealSessionFolder(oldSession.id)).ok).toBe(true);
            expect(adapter.startSystemRecording).toHaveBeenCalledOnce();
            expect(adapter.getSession).toHaveBeenCalledOnce();
            expect(adapter.importAudio).not.toHaveBeenCalled();
            expect(adapter.importDroppedAudio).not.toHaveBeenCalled();
            expect(adapter.saveText).not.toHaveBeenCalled();
            expect(adapter.transcribe).not.toHaveBeenCalled();
            expect(store.transcription.savedTranscript?.segments[0]?.text).toBe('Saved source transcript');

            store.transcriptionControl.setLanguage('fr');
            await store.speakers.setEnabled(true);
            const stop = store.recording.stopRecording();
            recordingState('idle');
            expect((await store.importAudio()).ok).toBe(false);
            saving.resolve(finalizeResult(recorded));
            expect((await stop).ok).toBe(true);
            expect(store.workspace.activeSessionId).toBe(recorded.id);
            expect(store.transcriptionControl.activeRecognition.language).toBe('fr');
            expect(store.speakers.enabled).toBe(true);
            expect((await store.importAudio(new File([], 'audio.wav'))).ok).toBe(true);
            expect(adapter.importDroppedAudio).toHaveBeenCalledOnce();
            expect(store.clearWorkspace().ok).toBe(true);
        } finally {
            store.dispose();
        }
    });

    it.each(['success', 'failure'] as const)('freezes the transcription input and restores editing after %s', async (outcome) => {
        const session = createSession();
        const recognition = createDeferred<string>();
        const transcribe = vi.fn<RendererAdapter['transcribe']>(() => recognition.promise);
        const fake = createFakeRendererAdapter({
            getSession: () => Promise.resolve(session),
            transcribe,
            optimizeAudio: vi.fn(() => Promise.resolve(session)),
            startSystemRecording: vi.fn(),
            saveText: vi.fn(() => Promise.resolve({ ok: true })),
        });
        const store = new AppStore(fake.adapter);
        store.initialize();
        try {
            await store.openSession(session.id);
            store.workspace.setSegmentStart(1);
            store.workspace.setSegmentEnd(4);
            const run = store.startTranscription(transcriptionOptions);
            const { runId } = transcribe.mock.calls[0][1];
            expect(store.transcription.recognitionStarted).toBe(false);
            fake.emitTranscribeProgress({ runId, value: 0 });
            expect(store.transcription.recognitionStarted).toBe(true);
            fake.emitTranscribeText({ runId, chunk: '[00:00:00.000 --> 00:00:01.000] Live text\n' });

            store.transcriptionControl.setLanguage('fr');
            expect(store.activeTranscriptionSettings?.request.options.language).toBe('en');
            store.workspace.setSegmentStart(2);
            store.workspace.setSegmentEnd(3);
            store.workspace.clearSegment();
            expect(store.workspace.selectedSegment).toEqual({ start: 1, end: 4 });
            expect(transcribe.mock.calls[0][1].segment).toEqual({ start: 1, end: 4 });
            store.workspace.requestPlaybackTime(2);
            expect(store.workspace.playbackRequest?.time).toBe(2);
            expect(store.transcription.visibleTranscript?.segments[0]?.text).toBe('Live text');
            expect((await store.recording.startRecording()).ok).toBe(false);
            expect((await store.setAudioMode('optimized')).ok).toBe(false);
            expect((await store.saveText('Live text')).ok).toBe(false);
            expect(fake.adapter.saveText).not.toHaveBeenCalled();

            recognition.resolve(outcome === 'success' ?
                '[00:00:00.000 --> 00:00:01.000] Saved text\n' : Promise.reject(new Error('Recognition failed')));
            expect((await run).ok).toBe(outcome === 'success');
            expect(store.activeTranscriptionSettings).toBeNull();
            store.workspace.clearSegment();
            expect(store.workspace.segmentSelection).toBeNull();
            expect((await store.saveText('Exportable text')).ok).toBe(true);
            expect((await store.openSession(session.id)).ok).toBe(true);
        } finally {
            store.dispose();
        }
    });

    it.each(['recording', 'idle'] as const)(
        'restores recording ownership after reinitialization when capture is %s',
        async (restoredState) => {
            let emitRecordingState: (state: RecordingState) => void = () => undefined;
            let resolveRecordingState: (state: RecordingState) => void = () => undefined;
            const getRecordingState = vi.fn<() => Promise<RecordingState>>()
                .mockResolvedValueOnce('recording')
                .mockImplementationOnce(() => new Promise((resolve) => {
                    resolveRecordingState = resolve;
                }));
            const recordedSession = createSession({ sourceKind: 'recorded' });
            const stopSystemRecording = vi.fn(() => {
                emitRecordingState('idle');

                return Promise.resolve({
                    ...finalizeResult(recordedSession),
                });
            });
            const fake = createFakeRendererAdapter({
                getRecordingState,
                onRecordingState: (callback) => {
                    emitRecordingState = callback;

                    return () => { emitRecordingState = () => undefined; };
                },
                stopSystemRecording,
                getSession: () => Promise.resolve(recordedSession),
            });
            const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

            store.initialize();
            try {
                await Promise.resolve();
                const previousOperationId = store.operations.active?.id;

                expect(store.operations.kind).toBe('recording');
                store.dispose();
                store.initialize();

                expect(store.operations.kind).toBe('recording');
                expect(store.operations.active?.id).not.toBe(previousOperationId);
                expect((await store.importAudio()).ok).toBe(false);

                resolveRecordingState(restoredState);
                await Promise.resolve();

                if (restoredState === 'recording') {
                    expect((await store.recording.stopRecording()).ok).toBe(true);
                    expect(stopSystemRecording).toHaveBeenCalledOnce();
                    expect(store.workspace.activeSessionId).toBe(recordedSession.id);
                } else {
                    expect(stopSystemRecording).not.toHaveBeenCalled();
                }

                expect(store.recording.session.recordingState).toBe('idle');
                expect(store.operations.isBusy).toBe(false);
                expect((await store.importAudio()).ok).toBe(true);
            } finally {
                store.dispose();
            }
        },
    );

    it('releases the workspace after a stopped recording fails to import', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        let emitRecordingState: (state: RecordingState) => void = () => undefined;
        let rejectFinalization: (error: Error) => void = () => undefined;
        const fake = createFakeRendererAdapter({
            getRecordingState: () => Promise.resolve('recording'),
            onRecordingState: (callback) => {
                emitRecordingState = callback;

                return () => { emitRecordingState = () => undefined; };
            },
            stopSystemRecording: () => {
                emitRecordingState('idle');
                return new Promise((_resolve, reject) => { rejectFinalization = reject; });
            },
            getSession: () => Promise.resolve(createSession()),
        });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

        store.initialize();
        try {
            await Promise.resolve();
            const stopPromise = store.recording.stopRecording();

            await Promise.resolve();
            expect(store.recording.session.recordingState).toBe('idle');
            expect(store.operations.kind).toBe('processing-recording');
            expect((await store.openSession('session-1')).ok).toBe(false);

            rejectFinalization(new Error('Session finalization failed'));
            expect((await stopPromise).ok).toBe(false);
            expect(store.recording.session.isProcessingRecording).toBe(false);
            expect(store.operations.isBusy).toBe(false);
            expect((await store.openSession('session-1')).ok).toBe(true);
        } finally {
            store.dispose();
        }
    });

    it('keeps the workspace locked when stopping capture fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const stopSystemRecording = vi.fn(() => Promise.reject(new Error('Capture is still active')));
        const fake = createFakeRendererAdapter({
            getRecordingState: () => Promise.resolve('recording'),
            stopSystemRecording,
        });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

        store.initialize();
        try {
            await Promise.resolve();
            expect((await store.recording.stopRecording()).ok).toBe(false);
            expect(store.operations.kind).toBe('recording');
            expect(store.recording.session.isProcessingRecording).toBe(false);
            expect((await store.importAudio()).ok).toBe(false);

            await store.recording.stopRecording();
            expect(stopSystemRecording).toHaveBeenCalledTimes(2);
        } finally {
            store.dispose();
        }
    });

    it('provides one idempotent lifecycle for renderer listeners', () => {
        const fake = createFakeRendererAdapter();
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

        store.initialize();
        store.initialize();

        expect(fake.activeListenerCount).toBe(11);

        store.dispose();
        store.dispose();

        expect(fake.activeListenerCount).toBe(0);

        store.initialize();
        expect(fake.activeListenerCount).toBe(11);

        store.dispose();
    });

    it('ignores a stale transcription completion after the run is stopped', async () => {
        let resolveTranscription: (value: string) => void = () => undefined;
        const transcribe = vi.fn<RendererAdapter['transcribe']>(() => new Promise<string>((resolve) => {
            resolveTranscription = resolve;
        }));
        const fake = createFakeRendererAdapter({
            getSession: () => Promise.resolve(createSession()),
            transcribe,
            stopTranscription: () => Promise.resolve(true),
        });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

        store.initialize();
        await store.openSession('session-1');
        const runPromise = store.startTranscription(transcriptionOptions);
        const runId = transcribe.mock.calls[0][1].runId;

        fake.emitTranscribeText({ runId, chunk: '[00:00:00.000 --> 00:00:01.000] Partial text\n' });
        await store.stopTranscription();
        resolveTranscription('[00:00:00.000 --> 00:00:01.000] Stale final text\n');
        expect(await runPromise).toEqual({ ok: false, message: 'The transcription run is no longer active.' });

        expect(store.transcription.runOutcome).toBe('stopped');
        expect(store.transcriptionWorkflow.outcome).toBe('stopped');
        expect(store.transcription.savedTranscript).toBeNull();
        expect(store.transcription.draftTranscript?.segments[0]?.text).toBe('Partial text');

        store.dispose();
    });

    it('holds transcription ownership until a pending stop is acknowledged', async () => {
        let resolveTranscription: (value: string) => void = () => undefined;
        let resolveStop: (value: boolean) => void = () => undefined;
        const transcribe = vi.fn<RendererAdapter['transcribe']>(() => new Promise<string>((resolve) => {
            resolveTranscription = resolve;
        }));
        const fake = createFakeRendererAdapter({
            getSession: () => Promise.resolve(createSession()),
            transcribe,
            stopTranscription: () => new Promise<boolean>((resolve) => {
                resolveStop = resolve;
            }),
        });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

        store.initialize();
        try {
            await store.openSession('session-1');
            const firstRun = store.startTranscription(transcriptionOptions);
            const stopPromise = store.stopTranscription();

            resolveTranscription('[00:00:00.000 --> 00:00:01.000] First result\n');
            await Promise.resolve();
            expect((await store.openSession('different-session')).ok).toBe(false);
            expect((await store.startTranscription(transcriptionOptions)).ok).toBe(false);
            expect(transcribe).toHaveBeenCalledOnce();

            resolveStop(true);
            expect((await stopPromise).ok).toBe(true);
            await firstRun;
            expect(store.transcription.runOutcome).toBe('stopped');
            const secondRun = store.startTranscription(transcriptionOptions);
            resolveTranscription('[00:00:00.000 --> 00:00:01.000] Second result\n');
            expect((await secondRun).ok).toBe(true);
            expect(store.transcription.savedTranscript?.segments[0]?.text).toBe('Second result');
            expect(store.transcription.runOutcome).toBe('success');
            expect(store.operations.isBusy).toBe(false);
        } finally {
            store.dispose();
        }
    });

    it('does not let a stopped run release the next foreground operation', async () => {
        const resolvers: Array<(value: string) => void> = [];
        const transcribe = vi.fn<RendererAdapter['transcribe']>(
            () => new Promise<string>((resolve) => {
                resolvers.push(resolve);
            }),
        );
        const fake = createFakeRendererAdapter({
            transcribe, stopTranscription: () => Promise.resolve(true),
            getSession: () => Promise.resolve(createSession()),
        });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

        store.workspace.replaceWorkspace(createSession());
        const firstRun = store.startTranscription(transcriptionOptions);
        await store.stopTranscription();

        const secondRun = store.startTranscription(transcriptionOptions);
        const secondOperation = store.operations.active;
        resolvers[0]('[00:00:00.000 --> 00:00:01.000] Old result\n');

        expect(await firstRun).toEqual({ ok: false, message: 'The transcription run is no longer active.' });
        expect(store.operations.active).toEqual(secondOperation);

        resolvers[1]('[00:00:00.000 --> 00:00:01.000] New result\n');
        expect((await secondRun).ok).toBe(true);
        expect(store.operations.isBusy).toBe(false);
    });

    it('refreshes the session list only after the current transcription succeeds', async () => {
        const listSessions = vi.fn(() => Promise.resolve([]));
        const fake = createFakeRendererAdapter({
            listSessions,
            transcribe: () => Promise.resolve('[00:00:00.000 --> 00:00:01.000] Final text\n'),
            getSession: () => Promise.resolve(createSession()),
        });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

        store.workspace.replaceWorkspace(createSession());
        const result = await store.startTranscription(transcriptionOptions);

        expect(result.ok).toBe(true);
        expect(store.transcription.savedTranscript?.segments[0]?.text).toBe('Final text');
        expect(listSessions).toHaveBeenCalledOnce();
    });

    it('rejects a conflicting foreground operation', async () => {
        let resolveImport: (session: SessionDetails | null) => void = () => undefined;
        const fake = createFakeRendererAdapter({
            importAudio: () => new Promise((resolve) => {
                resolveImport = resolve;
            }),
            getSession: () => Promise.resolve(createSession()),
        });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);
        const importPromise = store.importAudio();

        const openResult = await store.openSession('session-1');

        expect(openResult).toEqual({
            ok: false,
            message: 'Another workspace operation is already running.',
        });

        resolveImport(null);
        await importPromise;
    });

    it('blocks deletion while the transcript duplicate filter is being updated', async () => {
        const filterUpdate = createDeferred<SessionDetails>();
        const deleteSession = vi.fn(() => Promise.resolve(true));
        const activeSession = createSession({ transcript: sourceTranscript, hasTranscript: true });
        const fake = createFakeRendererAdapter({
            setTranscriptDuplicateFilter: () => filterUpdate.promise,
            deleteSession,
        });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

        store.workspace.replaceWorkspace(activeSession);
        store.transcription.replaceSavedTranscript(sourceTranscript);
        const update = store.setTranscriptDuplicateFilterEnabled(true);

        expect(store.operations.kind).toBe('filtering-transcript');
        expect((await store.deleteSession(activeSession.id)).ok).toBe(false);
        expect(deleteSession).not.toHaveBeenCalled();

        filterUpdate.resolve(activeSession);
        expect((await update).ok).toBe(true);
        expect(store.operations.isBusy).toBe(false);
    });

    it('waits for optimized audio instead of playing the original under the optimized URL', () => {
        const getPlaybackUrl = vi.fn(() => 'unexpected');
        const store = new AppStore(createFakeRendererAdapter({ getPlaybackUrl }).adapter);
        store.workspace.replaceWorkspace(createSession({ audioMode: 'optimized', audioOptimizedWavPath: undefined }));

        expect(store.getPlaybackSource()).toBeNull();
        expect(getPlaybackUrl).not.toHaveBeenCalled();
    });

    it('blocks duplicate filtering while the active session is being deleted', async () => {
        const deletion = createDeferred<boolean>();
        const setTranscriptDuplicateFilter = vi.fn(() => Promise.resolve(createSession({
            transcript: sourceTranscript,
            hasTranscript: true,
        })));
        const activeSession = createSession({ transcript: sourceTranscript, hasTranscript: true });
        const fake = createFakeRendererAdapter({
            deleteSession: () => {
                expect(store.getPlaybackSource()).toBeNull();
                return deletion.promise;
            },
            getWaveformPeaks: () => Promise.resolve({ peaks: new Float32Array(1), duration: 1 }),
            setTranscriptDuplicateFilter,
        });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

        store.workspace.replaceWorkspace(activeSession);
        store.transcription.replaceSavedTranscript(sourceTranscript);
        expect(store.getPlaybackSource()).not.toBeNull();
        const deletePromise = store.deleteSession(activeSession.id);

        expect(store.operations.kind).toBe('deleting-session');
        expect((await store.setTranscriptDuplicateFilterEnabled(true)).ok).toBe(false);
        expect(setTranscriptDuplicateFilter).not.toHaveBeenCalled();

        deletion.resolve(true);
        expect((await deletePromise).ok).toBe(true);
        expect(store.operations.isBusy).toBe(false);
    });

    it('blocks optimization and repeated filter updates while duplicate filtering is pending', async () => {
        const filterUpdate = createDeferred<SessionDetails>();
        const setTranscriptDuplicateFilter = vi.fn(() => filterUpdate.promise);
        const optimizeAudio = vi.fn(() => Promise.resolve(createSession({
            audioOptimizedWavPath: 'C:\\audio\\optimized.wav',
        })));
        const activeSession = createSession({ transcript: sourceTranscript, hasTranscript: true });
        const fake = createFakeRendererAdapter({ setTranscriptDuplicateFilter, optimizeAudio });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

        store.workspace.replaceWorkspace(activeSession);
        store.transcription.replaceSavedTranscript(sourceTranscript);
        const update = store.setTranscriptDuplicateFilterEnabled(true);

        expect((await store.setAudioMode('optimized')).ok).toBe(false);
        expect(optimizeAudio).not.toHaveBeenCalled();
        expect((await store.setTranscriptDuplicateFilterEnabled(false)).ok).toBe(false);
        expect(setTranscriptDuplicateFilter).toHaveBeenCalledOnce();

        filterUpdate.resolve(activeSession);
        expect((await update).ok).toBe(true);
        expect(store.operations.isBusy).toBe(false);
    });

    it('releases duplicate-filter operation ownership after an error', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const deleteSession = vi.fn(() => Promise.resolve(true));
        const activeSession = createSession({ transcript: sourceTranscript, hasTranscript: true });
        const fake = createFakeRendererAdapter({
            setTranscriptDuplicateFilter: () => Promise.reject(new Error('Write failed')),
            deleteSession,
        });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

        store.workspace.replaceWorkspace(activeSession);
        store.transcription.replaceSavedTranscript(sourceTranscript);
        const update = store.setTranscriptDuplicateFilterEnabled(true);

        expect(store.operations.kind).toBe('filtering-transcript');
        expect((await update).ok).toBe(false);
        expect(store.operations.isBusy).toBe(false);
        expect((await store.deleteSession(activeSession.id)).ok).toBe(true);
        expect(deleteSession).toHaveBeenCalledOnce();
    });

    it('does not apply a delayed duplicate-filter result after disposal and reinitialization', async () => {
        const filterUpdate = createDeferred<SessionDetails>();
        const importUpdate = createDeferred<SessionDetails | null>();
        const activeSession = createSession({ transcript: sourceTranscript, hasTranscript: true });
        const staleTranscript: SessionTranscriptV1 = {
            ...sourceTranscript,
            segments: [{ source: 'system', startSec: 0, endSec: 1, text: 'Stale filtered result' }],
        };
        const fake = createFakeRendererAdapter({
            setTranscriptDuplicateFilter: () => filterUpdate.promise,
            importAudio: () => importUpdate.promise,
        });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

        store.workspace.replaceWorkspace(activeSession);
        store.transcription.replaceSavedTranscript(sourceTranscript);
        store.initialize();
        const filterPromise = store.setTranscriptDuplicateFilterEnabled(true);
        expect(store.operations.kind).toBe('filtering-transcript');

        store.dispose();
        store.initialize();
        const importPromise = store.importAudio();
        expect(store.operations.kind).toBe('importing');

        filterUpdate.resolve({ ...activeSession, transcript: staleTranscript });
        expect((await filterPromise).ok).toBe(false);
        expect(store.transcription.plainText).toBe('Saved source transcript');
        expect(store.operations.kind).toBe('importing');

        importUpdate.resolve(null);
        await importPromise;
        store.dispose();
    });

    it('normalizes segment boundaries and transcribes one active audio source', async () => {
        const transcribe = vi.fn((_audioPath: string, _options: TranscribeOpts) => Promise.resolve(
            '[00:00:00.000 --> 00:00:01.000] Text\n',
        ));
        const fake = createFakeRendererAdapter({
            getSession: () => Promise.resolve(createSession()),
            transcribe,
        });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);

        await store.openSession('session-1');
        store.workspace.setSegmentStart(-5);
        store.workspace.setSegmentEnd(4);
        await store.startTranscription(transcriptionOptions);

        expect(store.workspace.selectedSegment).toEqual({ start: 0, end: 4 });
        expect(transcribe).toHaveBeenCalledTimes(1);
        expect(transcribe).toHaveBeenCalledWith(
            'C:\\audio\\source.wav',
            expect.objectContaining({ segment: { start: 0, end: 4 } }),
        );
    });

    it('ignores a recovery result that completes after disposal', async () => {
        const recovery = createDeferred<ReturnType<typeof finalizeResult>>();
        const recoveredSession = createSession({ id: 'recovered-session' });
        const fake = createFakeRendererAdapter({
            listRecoverableRecordings: () => Promise.resolve([{
                recordingId: 'recording-1',
                createdAt: 1,
                ageMs: 1,
                sizeBytes: 1,
                state: 'recoverable',
                sources: ['system'],
                sourceWarnings: [],
                canRecover: true,
            }]),
            recoverRecording: () => recovery.promise,
            getSession: () => Promise.resolve(recoveredSession),
        });
        const store = new AppStore(fake.adapter);
        void store.speakers.setEnabled(false);
        store.initialize();
        await vi.waitFor(() => expect(store.recordingRecovery.hasItems).toBe(true));

        const recoveryPromise = store.recordingRecovery.recover('recording-1');
        store.dispose();
        recovery.resolve(finalizeResult(recoveredSession));
        await recoveryPromise;

        expect(store.workspace.activeSessionId).toBeNull();
    });
});

it('reports an unsuccessful file-manager launch as a safe command failure', async () => {
    const fake = createFakeRendererAdapter({ revealSessionFolder: () => Promise.resolve(false) });
    const store = new AppStore(fake.adapter);
    expect(await store.revealSessionFolder('session-1')).toEqual({ ok: false, message: 'Failed to open the session folder.' });
    store.dispose();
});

it.each(['none', 'session', 'transcript', 'dispose'])('keeps Summary drafts separate and ignores stale delivery after %s', async (invalidate) => {
    const previous = { brief: 'Previous brief.', detailed: 'Previous detailed.', inputHash: 'hash', model: 'model' };
    const transcript: SessionTranscriptV1 = { version: 1, segments: [{ startSec: 0, endSec: 1, text: 'Speech.' }], summary: previous };
    const draft: SessionSummaryDraft = { inputHash: 'hash', sourceRevision: 'exact', model: 'model',
        generationVersion: recordingSummaryGenerationVersion, options: { ...defaultRecordingSummaryOptions }, detailed: 'Reviewed.',
        reviewedChunks: [{ startSec: 0, endSec: 1, text: 'Reviewed.' }],
        progress: { version: 1, phase: 'brief', cursors: [{ groupIndex: 0, startChar: 0, endChar: 7 }] } };
    const result = createDeferred<SummaryGenerationResult>();
    let emit!: (event: SummaryProgressEvent) => void;
    const fake = createFakeRendererAdapter({
        getSession: () => Promise.resolve(createSession({ hasTranscript: true, transcript })),
        getSummaryModelStatus: () => Promise.resolve({ state: 'ready', model: 'model', totalBytes: 1, downloadedBytes: 1 }),
        onSummaryProgress: (callback) => { emit = callback; return () => {}; },
        generateSummary: () => result.promise,
    });
    const store = new AppStore(fake.adapter);
    store.initialize();
    await store.summary.refreshModelStatus();
    await store.openSession('session-1');
    const running = store.generateSummary();
    emit({ sessionId: 'other', message: 'Wrong session', draft });
    expect(store.transcription.savedTranscript?.summaryDraft).toBeUndefined();
    emit({ sessionId: 'session-1', message: 'Saved', draft });
    expect(store.transcription.savedTranscript?.summary).toEqual(previous);
    expect(store.transcription.savedTranscript?.summaryDraft).toEqual(draft);
    if (invalidate === 'session') store.workspace.replaceWorkspace(createSession({ id: 'other' }));
    if (invalidate === 'transcript') store.transcription.replaceSavedTranscript({ ...transcript, summary: undefined });
    if (invalidate === 'dispose') store.dispose();
    const current = store.transcription.savedTranscript;
    emit({ sessionId: 'session-1', message: 'Late', draft: { ...draft, detailed: 'Late' } });
    const completed = { ...previous, brief: 'New brief.', detailed: 'New detailed.' };
    result.resolve({ ok: true, summary: completed });
    await running;
    if (invalidate === 'none') {
        expect(store.transcription.savedTranscript?.summary).toEqual(completed);
        expect(store.transcription.savedTranscript?.summaryDraft).toBeUndefined();
    } else expect(store.transcription.savedTranscript).toBe(current);
    store.dispose();
});

it('keeps a Summary rejection scoped to the current request and clears it on session change', async () => {
    const oldReply = createDeferred<SummaryGenerationResult>();
    const currentReply = createDeferred<SummaryGenerationResult>();
    const { adapter } = createFakeRendererAdapter({
        getSession: (id) => Promise.resolve(createSession({ id, hasTranscript: true, transcript: sourceTranscript })),
        getSummaryModelStatus: () => Promise.resolve({ state: 'ready', model: 'model', totalBytes: 1, downloadedBytes: 1 }),
        generateSummary: (id) => (id === 'session-1' ? oldReply.promise : currentReply.promise),
    });
    const store = new AppStore(adapter);
    store.initialize();
    await store.summary.refreshModelStatus();
    await store.openSession('session-1');
    const oldRequest = store.generateSummary({ ...defaultRecordingSummaryOptions, prompt: 'First prompt.' });
    store.dispose();

    store.initialize();
    await store.summary.refreshModelStatus();
    await store.openSession('session-2');
    const currentRequest = store.generateSummary({ ...defaultRecordingSummaryOptions, prompt: 'Second prompt.' });
    currentReply.resolve({ ok: false, reason: 'prompt-too-long' });
    await currentRequest;
    oldReply.resolve({ ok: false, reason: 'prompt-too-long' });
    await oldRequest;

    expect(store.summary.generationFailure).toEqual({
        sessionId: 'session-2', prompt: 'Second prompt.', reason: 'prompt-too-long',
    });
    await store.openSession('session-1');
    expect(store.summary.generationFailure).toBeNull();
    store.dispose();
});


describe('failed transcription recovery evidence', () => {
    it.each(['same', 'different', 'unavailable', 'empty'] as const)(
        'claims previous-kept only after confirming persistence: %s', async (persisted) => {
            vi.spyOn(console, 'error').mockImplementation(() => undefined);
            const previous: SessionTranscriptV1 = { version: 1, segments: [{ startSec: 0, endSec: 1, text: 'Previous saved result' }] };
            const session = createSession({ transcript: previous, hasTranscript: true });
            const fake = createFakeRendererAdapter({
                transcribe: () => Promise.reject(new Error('Synthetic failure')),
                getSession: () => persisted === 'unavailable' ? Promise.reject(new Error('Synthetic read failure')) :
                    Promise.resolve({ ...session, transcript: persisted === 'same' ? previous : persisted === 'empty' ? undefined :
                        { version: 1, segments: [{ startSec: 0, endSec: 1, text: 'Different persisted result' }] } }),
            });
            const store = new AppStore(fake.adapter);
            store.workspace.replaceWorkspace(session);
            store.transcription.replaceSavedTranscript(previous);
            try {
                expect((await store.startTranscription(transcriptionOptions)).ok).toBe(false);
                expect(store.transcription.previousTranscriptKept).toBe(persisted === 'same');
                expect(store.transcription.savedTranscript).toEqual(previous);
                expect(store.operations.isBusy).toBe(false);
                store.transcription.clear();
                expect(store.transcription.previousTranscriptKept).toBe(false);
            } finally { store.dispose(); }
        },
    );

    it('saves a remote connection with one adapter call and restores on failure', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const fake = createFakeRendererAdapter();
        const store = new AppStore(fake.adapter);
        store.initialize();
        try {
            const before = fake.transcriptionSettings.remote.baseUrl;
            expect(await store.saveRemoteConnection('http://127.0.0.1:9000', 'key')).toMatchObject({ ok: true });
            expect(fake.transcriptionSettings.remote.baseUrl).toBe('http://127.0.0.1:9000');
            expect(fake.remoteConnectionStatus.hasApiKey).toBe(true);

            const failing = createFakeRendererAdapter({
                saveRemoteConnection: () => Promise.reject(new Error('save failed')),
            });
            const failingStore = new AppStore(failing.adapter);
            failingStore.initialize();
            try {
                expect(await failingStore.saveRemoteConnection('http://127.0.0.1:9001')).toMatchObject({ ok: false });
                expect(failing.transcriptionSettings.remote.baseUrl).toBe(before);
            } finally { failingStore.dispose(); }
        } finally { store.dispose(); }
    });

    it('does not persist a draft remote connection during test', async () => {
        const fake = createFakeRendererAdapter();
        const store = new AppStore(fake.adapter);
        store.initialize();
        try {
            expect(await store.testRemoteConnection('http://127.0.0.1:9000', 'draft')).toMatchObject({ ok: true });
            expect(fake.transcriptionSettings.remote.baseUrl).toBe('http://127.0.0.1:8000');
            expect(fake.remoteConnectionStatus.hasApiKey).toBe(false);
            expect(fake.remoteConnectionStatus.baseUrl).toBe('http://127.0.0.1:8000');
        } finally { store.dispose(); }
    });

    it('ignores confirmation that arrives after the workspace was replaced', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const confirmation = createDeferred<SessionDetails>();
        const previous: SessionTranscriptV1 = { version: 1, segments: [{ startSec: 0, endSec: 1, text: 'Old result' }] };
        const session = createSession({ transcript: previous });
        const fake = createFakeRendererAdapter({ transcribe: () => Promise.reject(new Error('Synthetic failure')), getSession: () => confirmation.promise });
        const store = new AppStore(fake.adapter);
        store.workspace.replaceWorkspace(session);
        store.transcription.replaceSavedTranscript(previous);
        try {
            const run = store.startTranscription(transcriptionOptions);
            await Promise.resolve();
            await Promise.resolve();
            store.dispose();
            store.workspace.replaceWorkspace(createSession({ id: 'replacement' }));
            store.transcription.clear();
            confirmation.resolve(session);
            await run;
            expect(store.workspace.activeSessionId).toBe('replacement');
            expect(store.transcription.previousTranscriptKept).toBe(false);
            expect(store.transcription.savedTranscript).toBeNull();
        } finally { store.dispose(); }
    });
});
