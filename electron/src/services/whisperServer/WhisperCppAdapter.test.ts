import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TRANSCRIPTION_SETTINGS } from '../../types/transcription';

const mocks = vi.hoisted(() => ({
    inference: vi.fn(),
    prepareAudio: vi.fn(),
    readFile: vi.fn(),
}));

vi.mock('fs/promises', () => ({ default: { readFile: mocks.readFile } }));
vi.mock('../AudioPreprocessor', () => ({
    AudioPreprocessor: class {
        prepareAudioFile = mocks.prepareAudio;
    },
}));
vi.mock('./WhisperServerApiClient', () => ({
    WhisperServerApiClient: class {
        inference = mocks.inference;
        constructor(public baseUrl: string, public options: unknown) { void this.baseUrl; void this.options; }
    },
}));
vi.mock('./Whisper', () => ({
    Whisper: class {
        stop = vi.fn(() => true);
        shutdown = vi.fn(() => Promise.resolve());
        transcribeResult = vi.fn();
    },
}));

import { RemoteWhisperCppAdapter, WhisperCppAdapter } from './WhisperCppAdapter';

const remoteSettings = { ...DEFAULT_TRANSCRIPTION_SETTINGS.remote, baseUrl: 'http://127.0.0.1:8000' };
const callbacks = {};

describe('RemoteWhisperCppAdapter', () => {
    beforeEach(() => {
        mocks.inference.mockReset();
        mocks.prepareAudio.mockReset().mockResolvedValue({ wavPath: 'prepared.wav', cleanup: () => Promise.resolve() });
        mocks.readFile.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3]));
    });

    it('retries a retryable HTTP failure once and returns timecoded segments', async () => {
        mocks.inference
            .mockResolvedValueOnce({ ok: false, status: 503, statusText: 'Unavailable', errorText: '' })
            .mockResolvedValueOnce({ ok: true, text: 'Hello', segments: [{ startSec: 0, endSec: 1, text: 'Hello' }] });
        const adapter = new RemoteWhisperCppAdapter(remoteSettings, callbacks);
        const result = await adapter.transcribeResult('input.wav', { runId: 1, language: 'en' }, () => true);
        expect(mocks.inference).toHaveBeenCalledTimes(2);
        expect(result.text).toBe('Hello');
    });

    it('does not retry a non-retryable failure', async () => {
        mocks.inference.mockResolvedValue({ ok: false, status: 401, statusText: 'Unauthorized', errorText: '' });
        const adapter = new RemoteWhisperCppAdapter(remoteSettings, callbacks);
        await expect(adapter.transcribeResult('input.wav', { runId: 1, language: 'en' })).rejects.toThrow('HTTP 401');
        expect(mocks.inference).toHaveBeenCalledTimes(1);
    });

    it('emits the whole response as one text chunk when ready', async () => {
        mocks.inference.mockResolvedValue({ ok: true, text: 'Hello', segments: [{ startSec: 0, endSec: 1, text: 'Hello' }] });
        const onStdoutChunk = vi.fn();
        const adapter = new RemoteWhisperCppAdapter(remoteSettings, { onStdoutChunk });
        await adapter.transcribeResult('input.wav', { runId: 7, language: 'en' });
        expect(onStdoutChunk).toHaveBeenCalledWith({ runId: 7, chunk: 'Hello', reset: true });
    });

    it('reports cancellation when stopped during inference', async () => {
        mocks.inference.mockImplementation(async (_payload: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
        }));
        const adapter = new RemoteWhisperCppAdapter(remoteSettings, callbacks);
        const run = adapter.transcribeResult('input.wav', { runId: 1, language: 'en' });
        expect(adapter.stop()).toBe(true);
        await expect(run).rejects.toThrow('stopped by the user');
    });
});

describe('WhisperCppAdapter facade', () => {
    it('routes remote mode to HTTP without creating a local runner', async () => {
        const adapter = new WhisperCppAdapter({ ...DEFAULT_TRANSCRIPTION_SETTINGS, mode: 'remote' }, callbacks);
        mocks.inference.mockResolvedValue({ ok: true, text: 'Hi', segments: [] });
        const result = await adapter.transcribeResult('input.wav', { runId: 1, language: 'en' });
        expect(result.text).toBe('Hi');
        expect(mocks.inference).toHaveBeenCalledTimes(1);
    });
});
