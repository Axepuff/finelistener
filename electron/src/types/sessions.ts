import type { TranscribeOpts } from './transcription';
import type { RecordingSummaryOptions } from './summaryOptions';

export type SessionSourceKind = 'imported' | 'recorded';
export type RecordingSource = 'system' | 'microphone';

export interface SessionSourceTrack {
    source: RecordingSource;
    filePath: string;
    startOffsetMs: number;
    durationMs?: number;
    failure?: string;
}

export interface SessionSourceResult {
    source: RecordingSource;
    status: 'pending' | 'completed' | 'failed';
    segments: SessionTranscriptSegmentV1[];
    error?: string;
}

export interface SessionSourceRun {
    status: 'incomplete' | 'completed';
    settings: Omit<TranscribeOpts, 'runId' | 'sessionId'> & { optimized?: boolean };
    sources: SessionSourceResult[];
}

export interface SessionTranscriptSegmentV1 {
    id?: string;
    startSec: number;
    endSec: number | null;
    text: string;
    source?: RecordingSource;
    words?: SessionRecognitionWord[];
    rawSpan?: SessionRawSpan;
    speakerId?: string | null;
}

export interface SessionRecognitionWord {
    startSec: number;
    endSec: number;
    text: string;
    startChar: number;
    endChar: number;
}

export interface SessionRawSpan {
    segmentId: string;
    startChar: number;
    endChar: number;
}

export type SessionAudioMode = 'original' | 'optimized';

export interface SessionWaveformPeaks {
    duration: number;
    peaks: Float32Array;
}

export interface SessionSpeakerAssignment {
    recognitionRevision: string;
    generation: string;
    spans: SessionRawSpan[];
}

interface SpeakerProvenanceBase {
    version: 1;
    modelRevision: string;
    runtimeRevision: string;
    audioMode: SessionAudioMode;
    range?: { start: number; end: number };
    speakerCount?: number;
}

// Retained only to read saved sessions; new analysis always uses Nemotron.
interface LegacySpeakerProvenance extends SpeakerProvenanceBase {
    engine: 'pyannote-community-1';
    backend: 'cpu' | 'cuda';
    regularIntervals: SessionSpeakerInterval[];
    exclusiveIntervals: SessionSpeakerInterval[];
}

export interface NemotronSpeakerProvenance extends SpeakerProvenanceBase {
    engine: 'nemotron-3';
    backend: 'cpu' | 'vulkan' | 'metal';
    device: 'cpu' | `vulkan:${number}` | 'metal';
    preset: 'v3-offline';
    modelSha256: string;
    runtimeSha256: string;
    assignmentPolicy: 'conservative-overlap-v1' | 'exclusive-majority-v2';
    acousticIntervals: SessionSpeakerInterval[];
}

export type SessionSpeakerProvenance = LegacySpeakerProvenance | NemotronSpeakerProvenance;

export interface SessionSpeakerInterval {
    startSec: number;
    endSec: number;
    speakerId: string;
}

export interface SessionSpeakerIdentity {
    id: string;
    name: string;
}

export interface SessionSpeakerCorrection extends SessionRawSpan {
    speakerId: string | null;
}

export interface SessionSpeakerMetadataV1 {
    version: 1;
    recognitionRevision: string;
    generation: string;
    settings: { speakerCount?: number; range?: { start: number; end: number } };
    provenance?: SessionSpeakerProvenance;
    intervals: SessionSpeakerInterval[];
    speakers: SessionSpeakerIdentity[];
    corrections: SessionSpeakerCorrection[];
    merges?: Array<{ fromId: string; toId: string | null }>;
    status: 'completed' | 'failed';
}

export interface TranscriptDuplicateFilterV1 {
    enabled: boolean;
    status: 'applied' | 'disabled' | 'failed';
    algorithm: 'cross-source-word-edit-v1';
    similarityThreshold: number;
    minimumMatchingWords: number;
    timeToleranceSec: number;
}

export interface SessionTranscriptPresentationV1 {
    duplicateFilter?: TranscriptDuplicateFilterV1;
}

export interface SummarySourceRow {
    startSec: number;
    endSec: number;
    text: string;
    speaker?: string;
    sourceRef?: SummarySourceRef;
    speakerSnapshot?: SummarySpeakerSnapshot;
    // Transient normalization boundaries, never persisted in a summary or sent to the model.
    sourceOffsets?: Array<{ offset: number; sourceOffset: number }>;
}

export interface SummarySourceRef {
    // Index into transcript.segments in the exact SessionSummary.sourceRevision (not time order).
    segmentIndex: number;
    segmentId?: string;
    source?: RecordingSource;
    // Half-open UTF-16 offsets into that segment's original text, before whitespace normalization.
    startChar: number;
    endChar: number;
}

export interface SummarySpeakerSnapshot {
    id: string | null;
    // Null means no saved label was available. Do not infer a label from the id.
    name: string | null;
}

export interface ReviewedSummaryChunk {
    startSec: number;
    endSec: number;
    text: string;
    title?: string;
    sourceRefs?: SummarySourceRef[];
    speakers?: SummarySpeakerSnapshot[];
}

export interface SessionSummary {
    brief: string;
    detailed: string;
    model: string;
    inputHash: string;
    generationVersion?: number;
    options?: RecordingSummaryOptions;
    reviewedChunks?: ReviewedSummaryChunk[];
    // Exact source fingerprint required to resolve sourceRefs; independent of legacy inputHash.
    sourceRevision?: string;
    // Unix milliseconds when the completed brief/detailed result was created, including a brief retry.
    generatedAt?: number;
}

export interface SummaryProgressEvent {
    sessionId: string;
    message: string;
    saved?: SessionSummary;
    draft?: SessionSummaryDraft;
}

export interface SummaryChunkCursor {
    groupIndex: number;
    // Half-open UTF-16 offsets in the concatenated normalized text of this source group.
    startChar: number;
    endChar: number;
}

export const summaryDraftProgressVersion = 1;

export interface SummaryDraftProgress {
    version: typeof summaryDraftProgressVersion;
    phase: 'chunks' | 'brief';
    // One source cursor per accepted chunk; the final endChar is the next unread position.
    cursors: SummaryChunkCursor[];
}

export interface SessionSummaryDraft extends Omit<SessionSummary, 'brief' | 'generatedAt'> {
    sourceRevision: string;
    generationVersion: number;
    options: RecordingSummaryOptions;
    reviewedChunks: ReviewedSummaryChunk[];
    progress: SummaryDraftProgress;
}

export type SummaryGenerationFailure = 'busy' | 'cancelled' | 'model-missing' | 'runtime-unavailable' | 'transcript-changed' | 'no-transcript' | 'prompt-too-long' | 'draft-incompatible' | 'failed';
export type SummaryGenerationResult = { ok: true; summary: SessionSummary } | { ok: false; reason: SummaryGenerationFailure };

export interface SessionTranscriptV1 {
    version: 1;
    segments: SessionTranscriptSegmentV1[];
    summary?: SessionSummary;
    summaryDraft?: SessionSummaryDraft;
    recognitionRevision?: string;
    recognitionSegments?: SessionTranscriptSegmentV1[];
    speakers?: SessionSpeakerMetadataV1;
    sourceRun?: SessionSourceRun;
    presentation?: SessionTranscriptPresentationV1;
}

export interface SessionAudioInfo {
    originalFileName: string;
    /**
     * Path relative to the session directory (e.g. "audio/original.m4a").
     */
    originalPath: string;
    /**
     * Path relative to the session directory of a WAV file used by the player and transcription.
     * If missing, the app falls back to `originalPath` (when it's a WAV) or generates it on demand.
     */
    wavPath?: string;
    /**
     * Path relative to the session directory of an optimized WAV (lowPass + highPass + dynanorm).
     * Generated on demand via `sessions:optimize-audio`.
     */
    optimizedWavPath?: string;
}

export interface SessionTranscriptInfo {
    /**
     * Path relative to the session directory (e.g. "transcript/transcript.v1.json").
     */
    path: string;
}

export interface SessionTranscriptionInfo {
    language?: string;
    model?: string;
    segment?: { start: number; end: number };
}

export interface SessionFileV1 {
    audioMode?: SessionAudioMode;
    version: 1;
    id: string;
    recordingId?: string;
    title: string;
    createdAt: number;
    updatedAt: number;
    sourceKind: SessionSourceKind;
    audio: SessionAudioInfo;
    transcript?: SessionTranscriptInfo;
    transcription?: SessionTranscriptionInfo;
    tracks?: SessionSourceTrack[];
    sourceWarnings?: Array<{ source: RecordingSource; message: string }>;
}

export interface SessionListItem {
    id: string;
    title: string;
    createdAt: number;
    updatedAt: number;
    sourceKind: SessionSourceKind;
    hasTranscript: boolean;
    durationMs?: number;
    speakerCount?: number;
}

export interface SessionDetails extends SessionListItem {
    sourceFileName?: string;
    sourceMetadata?: { durationMs?: number; sampleRate?: number; channels?: number };
    audioMode?: SessionAudioMode;
    audioOriginalPath: string;
    audioWavPath: string;
    audioOptimizedWavPath?: string;
    transcript?: SessionTranscriptV1;
    transcription?: SessionTranscriptionInfo;
    tracks?: SessionSourceTrack[];
    sourceWarnings?: Array<{ source: RecordingSource; message: string }>;
}
