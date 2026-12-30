import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
    safeStorage: {
        isAsyncEncryptionAvailable: vi.fn(async () => { await Promise.resolve(); return true; }),
        encryptStringAsync: vi.fn(async (value: string) => { await Promise.resolve(); return Buffer.from(`enc:${value}`, 'utf8'); }),
        decryptStringAsync: vi.fn(async (buffer: Buffer) => {
            await Promise.resolve();
            return { result: buffer.toString('utf8').replace(/^enc:/, ''), shouldReEncrypt: false };
        }),
    },
}));

vi.mock('electron-store', () => ({
    default: class {
        private data = new Map<string, string>();
        get(key: string) { return this.data.get(key); }
        set(key: string, value: string) { this.data.set(key, value); }
        delete(key: string) { this.data.delete(key); }
    },
}));

vi.mock('./connectionTestSpeech', () => ({ connectionTestSpeechWavBase64: 'AAAA' }));

import { RemoteConnectionService } from './RemoteConnectionService';

describe('RemoteConnectionService', () => {
    let service: RemoteConnectionService;
    beforeEach(() => { service = new RemoteConnectionService(); });

    it('binds the API key to its base URL', async () => {
        await service.saveRemoteConnection({ baseUrl: 'http://127.0.0.1:8000', apiKey: 'secret' });
        expect(await service.getApiKey('http://127.0.0.1:8000')).toBe('secret');
        expect(await service.getApiKey('http://127.0.0.1:9000')).toBeUndefined();
        // Changing URL without a new key drops the old key.
        await service.saveRemoteConnection({ baseUrl: 'http://127.0.0.1:9000' });
        expect(await service.getApiKey('http://127.0.0.1:9000')).toBeUndefined();
        expect((await service.getStatus('http://127.0.0.1:9000')).hasApiKey).toBe(false);
    });

    it('clears the key with an empty key and restores a snapshot', async () => {
        await service.saveRemoteConnection({ baseUrl: 'http://127.0.0.1:8000', apiKey: 'secret' });
        const snapshot = service.snapshot();
        await service.saveRemoteConnection({ baseUrl: 'http://127.0.0.1:8000', apiKey: '' });
        expect((await service.getStatus('http://127.0.0.1:8000')).hasApiKey).toBe(false);
        service.restore(snapshot);
        expect(await service.getApiKey('http://127.0.0.1:8000')).toBe('secret');
    });

    it('keeps the key when saving the same URL without a key', async () => {
        await service.saveRemoteConnection({ baseUrl: 'http://127.0.0.1:8000', apiKey: 'secret' });
        await service.saveRemoteConnection({ baseUrl: 'http://127.0.0.1:8000' });
        expect(await service.getApiKey('http://127.0.0.1:8000')).toBe('secret');
    });
});
