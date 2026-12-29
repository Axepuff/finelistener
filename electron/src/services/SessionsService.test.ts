import fs from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SessionSourceRun } from '../types/sessions';
import { playbackUrl } from '../types/playback';
import { PlaybackFiles } from './PlaybackFiles';
import { SessionsService } from './SessionsService';
import { SessionSpeakerWorkflow } from './SessionSpeakerWorkflow';

const environment = vi.hoisted(() => ({ root: '', openPath: vi.fn(() => Promise.resolve('')) }));
vi.mock('electron', () => ({
    app: { getPath: () => environment.root },
    shell: { openPath: environment.openPath },
}));

const wav = (amplitude: number): Buffer => {
    const dataSize = 16000 * 2;
    const buffer = Buffer.alloc(44 + dataSize);
    buffer.write('RIFF', 0);
    buffer.writeUInt32LE(36 + dataSize, 4);
    buffer.write('WAVEfmt ', 8);
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);
    buffer.writeUInt16LE(1, 22);
    buffer.writeUInt32LE(16000, 24);
    buffer.writeUInt32LE(32000, 28);
    buffer.writeUInt16LE(2, 32);
    buffer.writeUInt16LE(16, 34);
    buffer.write('data', 36);
    buffer.writeUInt32LE(dataSize, 40);
    for (let offset = 44; offset < buffer.length; offset += 2) buffer.writeInt16LE(amplitude, offset);
    return buffer;
};

beforeEach(async () => {
    environment.root = await fs.mkdtemp(path.join(tmpdir(), 'finelistener-session-test-'));
});

afterEach(async () => {
    await fs.rm(environment.root, { recursive: true, force: true });
});

it('lists WAV duration and persisted speaker count while retaining legacy sessions without metadata', async () => {
    const sessionsDir = path.join(environment.root, 'sessions');
    const metadataDir = path.join(sessionsDir, 'metadata');
    const legacyDir = path.join(sessionsDir, 'legacy');
    await fs.mkdir(path.join(metadataDir, 'audio'), { recursive: true });
    await fs.mkdir(path.join(metadataDir, 'transcript'), { recursive: true });
    await fs.mkdir(legacyDir, { recursive: true });
    const audio = wav(1000);
    const extraChunk = Buffer.alloc(10);
    extraChunk.write('JUNK');
    extraChunk.writeUInt32LE(1, 4);
    const withExtraChunk = Buffer.concat([audio.subarray(0, 12), extraChunk, audio.subarray(12)]);
    withExtraChunk.writeUInt32LE(withExtraChunk.length - 8, 4);
    await fs.writeFile(path.join(metadataDir, 'audio', 'source.wav'), withExtraChunk);
    await fs.writeFile(path.join(metadataDir, 'audio', 'original.mp3'), 'Non-WAV original');
    await fs.writeFile(path.join(metadataDir, 'session.json'), JSON.stringify({ version: 1, id: 'metadata', title: 'Audio', createdAt: 1, updatedAt: 2,
        sourceKind: 'imported', audio: { originalPath: 'audio/original.mp3', wavPath: 'audio/source.wav' }, transcript: { path: 'transcript/transcript.json' } }));
    await fs.writeFile(path.join(metadataDir, 'transcript', 'transcript.json'), JSON.stringify({ version: 1, segments: [], speakers: {
        version: 1, recognitionRevision: 'r', generation: 'g', settings: {}, speakers: [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }],
        intervals: [], corrections: [], status: 'completed',
    } }));
    await fs.writeFile(path.join(legacyDir, 'session.json'), JSON.stringify({ version: 1, id: 'legacy', title: 'Legacy', createdAt: 1, updatedAt: 1, sourceKind: 'imported' }));
    for (const [id, tracks] of [
        ['tracks', [{ source: 'system', startOffsetMs: 1000, durationMs: 3000 }, { source: 'microphone', startOffsetMs: 0, durationMs: 5000 }]],
        ['unknown-duration', [{ source: 'system', startOffsetMs: 1000 }]],
    ] as const) {
        const dir = path.join(sessionsDir, id);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, 'session.json'), JSON.stringify({ version: 1, id, title: id, createdAt: 1, updatedAt: 1, sourceKind: 'recorded', tracks }));
    }

    const items = await new SessionsService().listSessions();
    expect(items).toContainEqual(expect.objectContaining({ id: 'metadata', durationMs: 1000, speakerCount: 2 }));
    expect(items).toContainEqual(expect.objectContaining({ id: 'legacy' }));
    expect(items.find(({ id }) => id === 'legacy')).not.toHaveProperty('durationMs');
    expect(items.find(({ id }) => id === 'legacy')).not.toHaveProperty('speakerCount');
    expect(items.find(({ id }) => id === 'tracks')).toHaveProperty('durationMs', 5000);
    expect(items.find(({ id }) => id === 'unknown-duration')).not.toHaveProperty('durationMs');
    await fs.unlink(path.join(metadataDir, 'audio', 'source.wav'));
    await fs.unlink(path.join(metadataDir, 'transcript', 'transcript.json'));
    const missing = (await new SessionsService().listSessions()).find(({ id }) => id === 'metadata');
    expect(missing).toBeDefined();
    expect(missing).not.toHaveProperty('durationMs');
    expect(missing).not.toHaveProperty('speakerCount');
    await fs.writeFile(path.join(metadataDir, 'audio', 'source.wav'), withExtraChunk.subarray(0, withExtraChunk.length - 1));
    expect((await new SessionsService().listSessions()).find(({ id }) => id === 'metadata')).not.toHaveProperty('durationMs');
});

it('reuses waveform peaks after restart and rebuilds them after corruption or a listening WAV replacement', async () => {
    const sessionDir = path.join(environment.root, 'sessions', 'old-recording');
    const sourcePath = path.join(sessionDir, 'audio', 'source-original-v1.wav');
    await fs.mkdir(path.dirname(sourcePath), { recursive: true });
    const source = wav(0);
    source.writeInt16LE(-32768, 44);
    source.writeInt16LE(16384, source.length - 2);
    await fs.writeFile(sourcePath, source);

    const first = await new SessionsService().getWaveformPeaks('old-recording', 'original');
    expect(first.duration).toBe(1);
    expect(first.peaks[0]).toBe(1);
    expect(first.peaks.at(-1)).toBe(0.5);
    expect(first.peaks.subarray(1, -1).every((peak) => peak === 0)).toBe(true);

    const [sidecar] = (await fs.readdir(sessionDir)).filter((name) => name.endsWith('.peaks'));
    const cachePath = path.join(sessionDir, sidecar);
    await fs.utimes(cachePath, 1, 1);
    const reopened = new SessionsService();
    expect(await reopened.getWaveformPeaks('old-recording', 'original')).toEqual(first);
    expect((await fs.stat(cachePath)).mtimeMs).toBe(1000);
    const corrupted = await fs.readFile(cachePath);
    corrupted[corrupted.length - 1] ^= 0xff;
    await fs.writeFile(cachePath, corrupted);
    expect(await reopened.getWaveformPeaks('old-recording', 'original')).toEqual(first);
    expect(await fs.readFile(cachePath)).not.toEqual(corrupted);
    await fs.writeFile(sourcePath, wav(8192));
    await fs.utimes(sourcePath, 100, 100);
    const replaced = await reopened.getWaveformPeaks('old-recording', 'original');
    expect(replaced.peaks.every((peak) => peak === 0.25)).toBe(true);
});

it('persists source originals and reopens a real FFmpeg mix with aligned duration and bounded samples', async () => {
    const systemPath = path.join(environment.root, 'recordings', 'system.wav');
    const microphonePath = path.join(environment.root, 'recordings', 'microphone.wav');
    await fs.mkdir(path.dirname(systemPath), { recursive: true });
    await fs.writeFile(systemPath, wav(26000));
    await fs.writeFile(microphonePath, wav(-26000));
    const service = new SessionsService();
    const session = await service.createSessionFromRecordingFile({
        filePath: systemPath,
        format: { sampleRateHz: 16000, channels: 1, bitDepth: 16, codec: 'pcm_s16le' },
        tracks: [
            { source: 'system', filePath: systemPath, durationMs: 1000, startOffsetMs: 0 },
            { source: 'microphone', filePath: microphonePath, durationMs: 1000, startOffsetMs: 500 },
        ],
        sourceFailures: [{ source: 'system', message: 'Device disconnected.' }],
    });
    const reopened = await new SessionsService().getSession(session.id);
    expect(reopened.tracks).toHaveLength(2);
    expect(reopened.tracks?.[0].failure).toBe('Device disconnected.');
    expect(await fs.readFile(reopened.tracks![0].filePath)).toEqual(wav(26000));
    const mix = await fs.readFile(reopened.audioWavPath);
    const dataOffset = mix.indexOf(Buffer.from('data'));
    const size = mix.readUInt32LE(dataOffset + 4);
    expect(size / 32000).toBe(1.5);
    const sampleAt = (seconds: number) => mix.readInt16LE(dataOffset + 8 + Math.floor(seconds * 16000) * 2);
    expect(sampleAt(0.25)).toBeGreaterThan(0);
    expect(Math.abs(sampleAt(0.75))).toBeLessThan(2);
    expect(sampleAt(1.25)).toBeLessThan(0);
    for (let offset = dataOffset + 8; offset < dataOffset + 8 + size; offset += 2) {
        expect(Math.abs(mix.readInt16LE(offset))).toBeLessThan(32767);
    }
    await expect(fs.access(systemPath)).rejects.toThrow();
    await service.saveTranscript(session.id, {
        version: 1, segments: [{ startSec: 0, endSec: 1, text: 'Saved', source: 'system' }],
        sourceRun: {
            status: 'incomplete', settings: { language: 'en', segment: { start: 0, end: 1 }, optimized: true },
            sources: [
                { source: 'system', status: 'completed', segments: [{ startSec: 0, endSec: 1, text: 'Saved', source: 'system' }] },
                { source: 'microphone', status: 'failed', segments: [], error: 'Could not transcribe this source.' },
            ],
        },
    });
    const reopenedPartial = await new SessionsService().getSession(session.id);
    expect(reopenedPartial.transcript?.sourceRun?.sources[0].status).toBe('completed');
    expect(reopenedPartial.transcript?.sourceRun?.sources[1].status).toBe('failed');
    expect(reopenedPartial.transcript?.sourceRun?.settings).toEqual({
        language: 'en', segment: { start: 0, end: 1 }, optimized: true,
    });
    await expect(service.readSummaryInput(session.id)).rejects.toThrow('A complete transcript with speech is required.');
});

it('opens legacy sessions without assigning invented source labels', async () => {
    const sessionDir = path.join(environment.root, 'sessions', 'legacy');
    await fs.mkdir(sessionDir, { recursive: true });
    await fs.writeFile(path.join(sessionDir, 'original.wav'), wav(1000));
    await fs.writeFile(path.join(sessionDir, 'session.json'), JSON.stringify({
        version: 1, id: 'legacy', title: 'Old recording', createdAt: 1, updatedAt: 1, sourceKind: 'recorded',
        audio: { originalFileName: 'original.wav', originalPath: 'original.wav' },
    }));
    const session = await new SessionsService().getSession('legacy');
    expect(session.tracks).toBeUndefined();
    expect(session.audioMode).toBe('optimized');
    expect(await fs.readFile(session.audioOriginalPath)).toEqual(wav(1000));
    expect(session.audioOptimizedWavPath).toBeTruthy();
});

it('serves only opened session audio and revokes both playback URLs after deletion', async () => {
    const sourcePath = path.join(environment.root, 'Запись #1.wav');
    await fs.writeFile(sourcePath, wav(1000));
    const imported = await new SessionsService().createSessionFromImport(sourcePath);
    const playback = new PlaybackFiles();
    const service = new SessionsService(undefined, playback);
    const url = playbackUrl(imported.id, 'original');
    expect((await playback.handle(new Request(url))).status).toBe(404);
    const session = await service.getSession(imported.id);
    for (const mode of ['original', 'optimized'] as const) {
        const resource = playbackUrl(session.id, mode);
        const audio = await fs.readFile(mode === 'original' ? session.audioWavPath : session.audioOptimizedWavPath!);
        const head = await playback.handle(new Request(resource, { method: 'HEAD' }));
        expect(head.status).toBe(200);
        expect(head.body).toBeNull();
        expect(head.headers.get('Content-Length')).toBe(String(audio.length));
        const range = await playback.handle(new Request(resource, { headers: { Range: 'bytes=13-31' } }));
        expect(range.status).toBe(206);
        expect(Buffer.from(await range.arrayBuffer())).toEqual(audio.subarray(13, 32));
    }
    expect((await playback.handle(new Request(url, { method: 'POST' }))).status).toBe(405);
    for (const invalid of [
        url.replace('playback', 'other'), url + '?unused', url + '/extra', url.replace('original', 'session.json'),
        'local-file://playback/' + encodeURIComponent(sourcePath), 'local-file:///' + encodeURIComponent(sourcePath),
    ]) {
        expect((await playback.handle(new Request(invalid))).status).toBe(404);
    }
    await service.optimizeSessionAudio(imported.id, 'original');
    expect((await playback.handle(new Request(playbackUrl(imported.id, 'optimized')))).status).toBe(404);
    await service.optimizeSessionAudio(imported.id, 'optimized');
    await service.deleteSession(imported.id);
    await fs.mkdir(path.dirname(session.audioWavPath), { recursive: true });
    await fs.writeFile(session.audioWavPath, wav(1000));
    expect((await playback.handle(new Request(url))).status).toBe(404);
    expect((await playback.handle(new Request(playbackUrl(imported.id, 'optimized')))).status).toBe(404);
});

it('rejects a manifest belonging to another session before authorizing playback', async () => {
    const dir = path.join(environment.root, 'sessions', 'first');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'session.json'), JSON.stringify({ version: 1, id: 'second' }));
    await expect(new SessionsService().getSession('first')).rejects.toThrow('Invalid session file');
});

it('rechecks directory ownership when opening a previously authorized URL', async () => {
    const id = 'Запись с пробелами';
    const sessionDir = path.join(environment.root, 'sessions', id);
    await fs.mkdir(sessionDir, { recursive: true });
    await fs.writeFile(path.join(sessionDir, 'original.wav'), wav(1000));
    await fs.writeFile(path.join(sessionDir, 'session.json'), JSON.stringify({
        version: 1, id, title: id, createdAt: 1, updatedAt: 1, sourceKind: 'recorded', audioMode: 'original',
        audio: { originalFileName: 'original.wav', originalPath: 'original.wav' },
    }));
    const playback = new PlaybackFiles();
    await new SessionsService(undefined, playback).getSession(id);
    const url = playbackUrl(id, 'original');
    expect((await playback.handle(new Request(url, { method: 'HEAD' }))).status).toBe(200);
    const moved = path.join(environment.root, 'moved');
    await fs.rename(sessionDir, moved);
    await fs.symlink(moved, sessionDir, 'junction');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await playback.handle(new Request(url))).status).toBe(404);
    expect(log).toHaveBeenCalledOnce();
});

it('removes an incomplete import when audio conversion fails', async () => {
    const sourcePath = path.join(environment.root, 'broken.wav');
    await fs.writeFile(sourcePath, 'Invalid audio');
    const service = new SessionsService();

    await expect(service.createSessionFromImport(sourcePath)).rejects.toThrow('Failed to convert audio to WAV');
    await expect(fs.readdir(service.getSessionsRootDir())).resolves.toEqual([]);
    await expect(fs.readFile(sourcePath, 'utf8')).resolves.toBe('Invalid audio');
});

it('persists reversible duplicate-filter presentations without changing source results', async () => {
    const sourcePath = path.join(environment.root, 'source.wav');
    await fs.writeFile(sourcePath, wav(1000));
    const service = new SessionsService();
    const session = await service.createSessionFromImport(sourcePath);
    const duplicated = 'This system phrase contains enough words for duplicate filtering';
    const sourceRun: SessionSourceRun = {
        status: 'completed',
        settings: { language: 'en' },
        sources: [
            {
                source: 'system',
                status: 'completed',
                segments: [{ source: 'system', startSec: 1, endSec: 3, text: duplicated }],
            },
            {
                source: 'microphone',
                status: 'completed',
                segments: [{
                    source: 'microphone',
                    startSec: 1.2,
                    endSec: 3.2,
                    text: `${duplicated}, local reply.`,
                }],
            },
        ],
    };
    await service.saveTranscript(session.id, {
        version: 1,
        segments: sourceRun.sources.flatMap((source) => source.segments),
        sourceRun,
    }, { language: 'en', model: 'base' });

    const filtered = await service.setTranscriptDuplicateFilter(session.id, true);
    expect(filtered.transcript?.segments.map((item) => [item.source, item.text])).toEqual([
        ['system', duplicated],
        ['microphone', 'local reply.'],
    ]);
    expect(filtered.transcript?.sourceRun).toMatchObject(sourceRun);

    const input = await service.readSummaryInput(session.id);
    expect(input.rows.map((row) => row.text)).toEqual([duplicated, 'local reply.']);
    const summary = {
        inputHash: input.inputHash, brief: 'Brief note', detailed: 'Detailed note', model: 'local',
        options: { chunkCount: 4, overlapPercent: 15, prompt: 'Describe the conversation.' },
        reviewedChunks: [{ startSec: 1, endSec: 3.2, text: 'Detailed note' }],
    };
    await service.saveSummary(session.id, summary, new AbortController().signal);
    const reopened = new SessionsService();
    expect((await reopened.getSession(session.id)).transcript?.summary).toEqual(summary);

    const restored = await reopened.setTranscriptDuplicateFilter(session.id, false);
    expect(restored.transcript?.segments.map((item) => item.text)).toEqual([
        duplicated,
        `${duplicated}, local reply.`,
    ]);
    expect(restored.transcript?.summary).toBeUndefined();
    await expect(service.saveSummary(session.id, summary, new AbortController().signal))
        .rejects.toThrow('The transcript changed during summarization.');
    const manifest = JSON.parse(await fs.readFile(
        path.join(environment.root, 'sessions', session.id, 'session.json'),
        'utf8',
    )) as { transcription?: unknown };
    expect(manifest.transcription).toEqual({ language: 'en', model: 'base' });
});

it('summarizes saved speech in speaker and time order without accessing the audio', async () => {
    const sessionDir = path.join(environment.root, 'sessions', 'speech');
    await fs.mkdir(sessionDir, { recursive: true });
    await fs.writeFile(path.join(sessionDir, 'session.json'), JSON.stringify({
        version: 1, id: 'speech', audio: { originalPath: 'missing.wav' },
    }));
    const service = new SessionsService();
    await service.saveTranscript('speech', { version: 1, segments: [{ startSec: 0, endSec: 1, text: '  ' }] });
    await expect(service.readSummaryInput('speech')).rejects.toThrow('A complete transcript with speech is required.');

    await service.saveTranscript('speech', {
        version: 1,
        recognitionRevision: 'r',
        segments: [
            { startSec: 4, endSec: 5, text: 'Final thought.' },
            { startSec: 1, endSec: 2, text: '  We agreed', speakerId: 'a' },
            { startSec: 2, endSec: 3, text: 'on   Friday. ', speakerId: 'a' },
        ],
        speakers: { version: 1, recognitionRevision: 'r', generation: 'g', settings: {},
            speakers: [{ id: 'a', name: 'Alice' }], intervals: [], corrections: [], status: 'completed' },
    });
    const input = await service.readSummaryInput('speech');
    expect(input.rows.map(({ startSec, endSec, speaker, text }) => ({ startSec, endSec, speaker, text }))).toEqual([
        { startSec: 1, endSec: 2, speaker: 'Alice', text: 'We agreed' },
        { startSec: 2, endSec: 3, speaker: 'Alice', text: 'on Friday.' },
        { startSec: 4, endSec: 5, speaker: 'Unknown speaker', text: 'Final thought.' },
    ]);
    const summary = { inputHash: input.inputHash, brief: 'Agreed.', detailed: 'Friday agreed.', model: 'local' };
    await service.saveSummary('speech', summary, new AbortController().signal);
    await expect(service.saveSummary('speech', { ...summary, brief: 'Late result.' }, AbortSignal.abort()))
        .rejects.toMatchObject({ name: 'AbortError' });
    const persisted = JSON.parse(await fs.readFile(path.join(sessionDir, 'transcript', 'transcript.v1.json'), 'utf8')) as {
        summary: typeof summary;
    };
    expect(persisted.summary).toEqual(summary);
});

it.each([
    ['ru', 'en', 'ru'],
    ['auto', 'en', undefined],
    [undefined, 'fr', 'fr'],
    [undefined, 'auto', undefined],
    [undefined, ' ', undefined],
    [undefined, undefined, undefined],
])('reads the summary language hint for source %s and manifest %s', async (sourceLanguage, manifestLanguage, expected) => {
    const sessionDir = path.join(environment.root, 'sessions', 'speech');
    await fs.mkdir(sessionDir, { recursive: true });
    await fs.writeFile(path.join(sessionDir, 'session.json'), JSON.stringify({ version: 1, id: 'speech' }));
    const service = new SessionsService();
    const segments = [{ startSec: 0, endSec: 1, text: 'Bonjour.' }];
    const sourceRun: SessionSourceRun | undefined = sourceLanguage === undefined ? undefined : {
        status: 'completed', settings: { language: sourceLanguage }, sources: [{ source: 'system', status: 'completed', segments }],
    };
    await service.saveTranscript('speech', { version: 1, segments, sourceRun }, { language: manifestLanguage });
    const input = await service.readSummaryInput('speech');
    if (expected) expect(input).toHaveProperty('languageHint', expected);
    else expect(input).not.toHaveProperty('languageHint');
});

it.each([undefined, null, { wavPath: 42 }, { wavPath: 'cache.wav' }])('opens a valid session alongside a malformed audio manifest: %j', async (audio) => {
    const sessionDir = path.join(environment.root, 'sessions', 'valid');
    const brokenDir = path.join(environment.root, 'sessions', 'broken');
    await fs.mkdir(sessionDir, { recursive: true });
    await fs.mkdir(brokenDir, { recursive: true });
    await fs.writeFile(path.join(sessionDir, 'original.wav'), wav(1000));
    await fs.writeFile(path.join(sessionDir, 'session.json'), JSON.stringify({
        version: 1, id: 'valid', title: 'Recording', createdAt: 1, updatedAt: 1, sourceKind: 'recorded',
        audio: { originalFileName: 'original.wav', originalPath: 'original.wav' },
    }));
    await fs.writeFile(path.join(brokenDir, 'session.json'), JSON.stringify({ version: 1, audio }));

    await expect(new SessionsService().getSession('valid')).resolves.toMatchObject({
        id: 'valid', audioMode: 'optimized', audioOriginalPath: path.join(sessionDir, 'original.wav'),
    });
});

it('does not publish a broken session or remove originals when mixing fails', async () => {
    const source = path.join(environment.root, 'recordings', 'invalid.wav');
    await fs.mkdir(path.dirname(source), { recursive: true });
    await fs.writeFile(source, 'invalid audio');
    const service = new SessionsService();
    await expect(service.createSessionFromRecordingFile({
        filePath: source,
        format: { sampleRateHz: 16000, channels: 1, bitDepth: 16, codec: 'pcm_s16le' },
        tracks: [{ source: 'system', filePath: source }],
    })).rejects.toThrow();
    await expect(fs.readFile(source, 'utf8')).resolves.toBe('invalid audio');
    await expect(service.listSessions()).resolves.toEqual([]);
});

it('rejects recording files outside managed storage before creating a session', async () => {
    const source = path.join(environment.root, 'outside.wav');
    await fs.mkdir(path.join(environment.root, 'recordings'));
    await fs.writeFile(source, wav(1000));
    const service = new SessionsService();
    await expect(service.createSessionFromRecordingFile(source)).rejects.toThrow('outside managed storage');
    await expect(fs.readFile(source)).resolves.toEqual(wav(1000));
    await expect(service.listSessions()).resolves.toEqual([]);
});

it('rejects a symlink in managed recording storage without touching its target', async () => {
    const recordings = path.join(environment.root, 'recordings');
    const external = path.join(environment.root, 'external.wav');
    const link = path.join(recordings, 'linked.wav');
    await fs.mkdir(recordings); await fs.writeFile(external, wav(3000));
    try { await fs.symlink(external, link, 'file'); }
    catch { return; }
    const service = new SessionsService();
    await expect(service.createSessionFromRecordingFile(link)).rejects.toThrow('Invalid recording file');
    await expect(fs.readFile(external)).resolves.toEqual(wav(3000));
});

it('evicts least recently used derived audio and regenerates it on demand', async () => {
    const firstSource = path.join(environment.root, 'first.wav');
    const secondSource = path.join(environment.root, 'second.wav');
    await fs.writeFile(firstSource, wav(1000)); await fs.writeFile(secondSource, wav(2000));
    const service = new SessionsService(40_000);
    const first = await service.createSessionFromImport(firstSource);
    await service.setActiveSession(first.id);
    const second = await service.createSessionFromImport(secondSource);
    await expect(fs.access(first.audioWavPath)).resolves.toBeUndefined();
    await service.setActiveSession(second.id);
    await expect(fs.access(first.audioWavPath)).rejects.toThrow();
    await expect(fs.access(second.audioWavPath)).resolves.toBeUndefined();
    const reopened = await service.getSession(first.id);
    await expect(fs.access(reopened.audioWavPath)).resolves.toBeUndefined();
    await expect(fs.readFile(reopened.audioOriginalPath)).resolves.toEqual(wav(1000));
});

it('opens a session while an older optimized WAV is locked and evicts it after release', async () => {
    const source = path.join(environment.root, 'meeting.wav');
    await fs.writeFile(source, wav(1000));
    const setup = new SessionsService();
    const previous = await setup.createSessionFromImport(source);
    const other = await setup.createSessionFromImport(source);
    const selected = await setup.createSessionFromImport(source);
    const lockedWav = previous.audioOptimizedWavPath!;
    const service = new SessionsService(0);
    const remove = fs.rm.bind(fs);
    const lock = vi.spyOn(fs, 'rm').mockImplementation((target, options) => {
        if (target === lockedWav) return Promise.reject(Object.assign(new Error('File is in use'), { code: 'EBUSY' }));
        return remove(target, options);
    });
    try {
        const opened = await service.getSession(selected.id);
        await expect(fs.access(opened.audioOptimizedWavPath!)).resolves.toBeUndefined();
        await expect(fs.access(lockedWav)).resolves.toBeUndefined();
        await expect(fs.access(other.audioOptimizedWavPath!)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
        lock.mockRestore();
    }

    await service.setActiveSession(selected.id);
    await expect(fs.access(lockedWav)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.readFile(previous.audioOriginalPath)).resolves.toEqual(wav(1000));
});

it('does not allow the sessions API to delete the staging root', async () => {
    const stagingFile = path.join(environment.root, 'sessions', '.staging', 'recording', 'audio.wav');
    await fs.mkdir(path.dirname(stagingFile), { recursive: true });
    await fs.writeFile(stagingFile, wav(1000));

    const service = new SessionsService();
    await expect(service.deleteSession('.staging')).rejects.toThrow('Invalid session id');
    await expect(fs.access(stagingFile)).resolves.toBeUndefined();
});

it('rebuilds cache accounting when the derived cache index is missing', async () => {
    const firstSource = path.join(environment.root, 'first-rebuild.wav');
    const secondSource = path.join(environment.root, 'second-rebuild.wav');
    await fs.writeFile(firstSource, wav(1000));
    await fs.writeFile(secondSource, wav(2000));

    const initialService = new SessionsService(Number.MAX_SAFE_INTEGER);
    const first = await initialService.createSessionFromImport(firstSource);
    const second = await initialService.createSessionFromImport(secondSource);
    await fs.rm(path.join(environment.root, 'sessions', '.derived-cache.json'), { force: true });

    const enforcingService = new SessionsService(40_000);
    await enforcingService.setActiveSession(second.id);

    await expect(fs.access(first.audioWavPath)).rejects.toThrow();
    await expect(fs.access(first.audioOriginalPath)).resolves.toBeUndefined();
    await expect(fs.access(second.audioWavPath)).resolves.toBeUndefined();
});

it('publishes speaker replacement only for the same recognition and active session generation', async () => {
    const source = path.join(environment.root, 'speaker-source.wav');
    await fs.writeFile(source, wav(1000));
    const service = new SessionsService();
    const session = await service.createSessionFromImport(source);
    const original = { version: 1 as const, segments: [{ startSec: 0, endSec: 1, text: 'first' }] };
    await service.saveTranscript(session.id, original);
    await service.setActiveSession(session.id);
    const fingerprint = service.recognitionFingerprint(original);
    const activeGeneration = service.getActiveSessionGeneration();
    await service.saveTranscript(session.id, { ...original, segments: [{ ...original.segments[0], text: 'new ASR' }] });
    expect(await service.replaceTranscriptIfCurrent(session.id, fingerprint, original)).toBe(false);
    expect((await service.getSession(session.id)).transcript?.segments[0].text).toBe('new ASR');

    const current = (await service.getSession(session.id)).transcript!;
    await service.setActiveSession(null);
    await service.setActiveSession(session.id);
    expect(await service.replaceTranscriptIfCurrent(
        session.id, service.recognitionFingerprint(current), original, undefined, activeGeneration,
    )).toBe(false);
    expect((await service.getSession(session.id)).transcript?.segments[0].text).toBe('new ASR');
});

it('preserves a duplicate-filter change made during speaker analysis of a legacy transcript', async () => {
    const source = path.join(environment.root, 'speaker-filter-source.wav');
    await fs.writeFile(source, wav(1000));
    const service = new SessionsService();
    const session = await service.createSessionFromImport(source);
    const original = { version: 1 as const, segments: [], sourceRun: {
        status: 'completed' as const, settings: { language: 'en' },
        sources: [{ source: 'system' as const, status: 'completed' as const,
            segments: [{ startSec: 0, endSec: 1, text: 'hello' }] }],
    } };
    await service.saveTranscript(session.id, original);
    await service.setActiveSession(session.id);
    const fingerprint = service.recognitionFingerprint(original);
    await service.setTranscriptDuplicateFilter(session.id, false);
    const replacement = { ...original, speakers: {
        version: 1 as const, recognitionRevision: (await service.getSession(session.id)).transcript!.recognitionRevision!,
        generation: 'generation', settings: {},
        intervals: [{ startSec: 0, endSec: 1, speakerId: 'generation:one' }],
        speakers: [{ id: 'generation:one', name: 'Speaker 1' }], corrections: [], status: 'completed' as const,
    } };

    expect(await service.replaceTranscriptIfCurrent(session.id, fingerprint, replacement)).toBe(true);
    const saved = (await service.getSession(session.id)).transcript!;
    expect(saved.presentation?.duplicateFilter?.enabled).toBe(false);
    expect(saved.segments[0].speakerId).toBe('generation:one');
});

it('persists Original across reopen and reuses per-source Optimized without changing original samples or transcripts', async () => {
    const source = path.join(environment.root, 'selected.wav');
    await fs.writeFile(source, wav(1000));
    const service = new SessionsService();
    const created = await service.createSessionFromImport(source);
    expect(created.audioMode).toBe('optimized');
    const first = await service.prepareSourceAudio(created.audioOriginalPath, 'optimized');
    const before = await fs.stat(first);
    expect(await service.prepareSourceAudio(created.audioOriginalPath, 'optimized')).toBe(first);
    expect((await fs.stat(first)).mtimeMs).toBe(before.mtimeMs);
    await service.saveTranscript(created.id, { version: 1, segments: [{ startSec: 0, endSec: 1, text: 'Saved' }] });
    await service.optimizeSessionAudio(created.id, 'original');
    const reopened = await new SessionsService().getSession(created.id);
    expect(reopened.audioMode).toBe('original');
    expect(reopened.transcript?.segments[0].text).toBe('Saved');
    expect(await fs.readFile(reopened.audioOriginalPath)).toEqual(wav(1000));
    const signal = AbortSignal.abort();
    await expect(service.prepareSourceAudio(created.audioOriginalPath, 'optimized', signal)).rejects.toThrow();
});

it('rejects an invalid group member and stale generation without partially persisting valid members', async () => {
    const source = path.join(environment.root, 'group.wav');
    await fs.writeFile(source, wav(1000));
    const service = new SessionsService();
    const session = await service.createSessionFromImport(source);
    await service.setActiveSession(session.id);
    const raw = [{ id: 'a', startSec: 0, endSec: 0.5, text: 'One' }, { id: 'b', startSec: 0.5, endSec: 1, text: 'Two' }];
    await service.saveTranscript(session.id, { version: 1, recognitionRevision: 'r', segments: raw, recognitionSegments: raw,
        speakers: { version: 1, recognitionRevision: 'r', generation: 'g', settings: {}, intervals: [],
            speakers: [{ id: 'g:0', name: 'One' }], corrections: [], status: 'completed' } });
    const workflow = new SessionSpeakerWorkflow(service, { getAssetStatus: () => Promise.resolve({ ready: false, gpuBackend: null }),
        prepareAssets: () => Promise.resolve(), analyze: () => Promise.reject(new Error('Unexpected analysis during speaker edits')) }, () => undefined);
    const first = { segmentId: 'a', startChar: 0, endChar: 3 };
    const second = { segmentId: 'b', startChar: 0, endChar: 3 };
    await expect(workflow.assign(session.id, { recognitionRevision: 'r', generation: 'g', spans: [first, { ...second, endChar: 20 }] }, 'g:0')).rejects.toThrow();
    expect((await service.getSession(session.id)).transcript?.speakers?.corrections).toEqual([]);
    await expect(workflow.assign(session.id, { recognitionRevision: 'r', generation: 'old', spans: [first, second] }, 'g:0')).rejects.toThrow();
    const saved = await workflow.assign(session.id, { recognitionRevision: 'r', generation: 'g', spans: [first, second] }, 'g:0');
    expect(saved.transcript?.speakers?.corrections).toEqual([{ ...first, speakerId: 'g:0' }, { ...second, speakerId: 'g:0' }]);
});

it('persists merges to and from Unknown speaker without changing recognition or future unassignments', async () => {
    const source = path.join(environment.root, 'unknown-speakers.wav');
    await fs.writeFile(source, wav(1000));
    const service = new SessionsService();
    const session = await service.createSessionFromImport(source);
    await service.setActiveSession(session.id);
    const raw = ['First', 'Second', 'Unresolved', 'Corrected', 'Last'].map((text, index) => ({
        id: `raw-${index}`, startSec: index, endSec: index + 1, text,
    }));
    await service.saveTranscript(session.id, { version: 1, recognitionRevision: 'r', segments: raw, recognitionSegments: raw,
        speakers: { version: 1, recognitionRevision: 'r', generation: 'g', settings: {},
            intervals: [
                { startSec: 0, endSec: 1, speakerId: 'a' },
                { startSec: 1, endSec: 2, speakerId: 'b' },
                { startSec: 3, endSec: 4, speakerId: 'a' },
                { startSec: 4, endSec: 5, speakerId: 'c' },
            ],
            speakers: [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }, { id: 'c', name: 'Carol' }],
            corrections: [{ segmentId: 'raw-3', startChar: 0, endChar: 9, speakerId: null }], status: 'completed' } });
    const workflow = new SessionSpeakerWorkflow(service, { getAssetStatus: vi.fn(), prepareAssets: vi.fn(), analyze: vi.fn() }, () => undefined);

    await workflow.merge(session.id, 'a', 'b');
    const unassigned = await workflow.merge(session.id, 'b', null);
    expect(unassigned.transcript?.segments.map((segment) => segment.speakerId)).toEqual([null, null, null, null, 'c']);
    expect(unassigned.transcript?.speakers?.speakers).toEqual([{ id: 'c', name: 'Carol' }]);
    await workflow.merge(session.id, null, 'c');
    const reopened = await new SessionsService().getSession(session.id);
    expect(reopened.transcript?.segments.map((segment) => segment.speakerId)).toEqual(['c', 'c', 'c', 'c', 'c']);
    expect(reopened.transcript?.recognitionSegments).toEqual(raw);
    await workflow.assign(session.id, { segmentId: 'raw-0', startChar: 0, endChar: 5 }, null);
    const renamed = await workflow.rename(session.id, 'c', 'Carol renamed');
    expect(renamed.transcript?.segments.map((segment) => segment.speakerId)).toEqual([null, 'c', 'c', 'c', 'c']);
});

it('includes hidden duplicate speech when merging Unknown speaker', async () => {
    const source = path.join(environment.root, 'hidden-speakers.wav');
    await fs.writeFile(source, wav(1000));
    const service = new SessionsService();
    const session = await service.createSessionFromImport(source);
    await service.setActiveSession(session.id);
    const text = 'please open the document';
    await service.saveTranscript(session.id, { version: 1, recognitionRevision: 'r', segments: [], sourceRun: {
        status: 'completed', settings: { language: 'en' }, sources: [
            { source: 'system', status: 'completed', segments: [{ id: 'system', startSec: 0, endSec: 1, text }] },
            { source: 'microphone', status: 'completed', segments: [{ id: 'microphone', startSec: 0, endSec: 1, text }] },
        ],
    }, speakers: { version: 1, recognitionRevision: 'r', generation: 'g', settings: {}, intervals: [],
        speakers: [{ id: 'a', name: 'Alice' }, { id: 'g:microphone', name: 'Microphone' }],
        corrections: [{ segmentId: 'microphone', startChar: 0, endChar: text.length, speakerId: null }], status: 'completed' } });
    const filtered = await service.setTranscriptDuplicateFilter(session.id, true);
    expect(filtered.transcript?.segments.map((segment) => segment.source)).toEqual(['system']);
    const workflow = new SessionSpeakerWorkflow(service, { getAssetStatus: vi.fn(), prepareAssets: vi.fn(), analyze: vi.fn() }, () => undefined);

    const merged = await workflow.merge(session.id, null, 'a');
    expect(merged.transcript?.presentation?.duplicateFilter?.enabled).toBe(true);
    const unfiltered = await service.setTranscriptDuplicateFilter(session.id, false);
    expect(Object.fromEntries(unfiltered.transcript!.segments.map((segment) => [segment.source, segment.speakerId])))
        .toEqual({ microphone: 'a', system: 'a' });
});

it('opens the requested session folder without changing the active session', async () => {
    const service = new SessionsService();
    const folder = path.join(environment.root, 'sessions', 'requested-session');
    await fs.mkdir(folder, { recursive: true });
    await expect(service.revealSessionFolder('requested-session')).resolves.toBe(true);
    expect(environment.openPath).toHaveBeenCalledWith(folder);
    expect(service.getActiveSessionId()).toBeNull();
});

it('rejects session paths outside storage before opening the file manager', async () => {
    vi.mocked(environment.openPath).mockClear();
    await expect(new SessionsService().revealSessionFolder('../outside')).rejects.toThrow('Invalid session id');
    expect(environment.openPath).not.toHaveBeenCalled();
});
