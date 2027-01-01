import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TRANSCRIPTION_SETTINGS } from '../types/transcription';

const mocks = vi.hoisted(() => ({
    applySettings: vi.fn(),
    saveRemoteConnection: vi.fn(),
    getStatus: vi.fn(),
    snapshot: vi.fn(),
    restore: vi.fn(),
    getUiPreferenceValue: vi.fn(),
    setUiPreferenceValue: vi.fn(),
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock('../services/SessionsService', () => ({ SessionsService: class {} }));
vi.mock('../services/TranscriptionService', () => ({
    TranscriptionService: class {
        isBusy = false;
        applySettings = mocks.applySettings;
    },
}));
vi.mock('../services/RemoteConnectionService', () => ({
    RemoteConnectionService: class {
        saveRemoteConnection = mocks.saveRemoteConnection;
        getStatus = mocks.getStatus;
        snapshot = mocks.snapshot;
        restore = mocks.restore;
    },
}));
vi.mock('./uiPreferencesController', () => ({
    getUiPreferenceValue: mocks.getUiPreferenceValue,
    setUiPreferenceValue: mocks.setUiPreferenceValue,
}));

import { registerTranscriptionController } from './transcriptionController';

describe('transcription:remote-save', () => {
    beforeEach(() => {
        mocks.handlers.clear();
        mocks.applySettings.mockReset().mockResolvedValue(undefined);
        mocks.saveRemoteConnection.mockReset().mockResolvedValue(undefined);
        mocks.getStatus.mockReset().mockResolvedValue({ baseUrl: 'http://127.0.0.1:9000', hasApiKey: true, encryptionAvailable: true });
        mocks.snapshot.mockReset().mockReturnValue({ baseUrl: 'http://127.0.0.1:8000', encryptedApiKey: 'old' });
        mocks.restore.mockReset();
        mocks.getUiPreferenceValue.mockReset().mockReturnValue(structuredClone(DEFAULT_TRANSCRIPTION_SETTINGS));
        mocks.setUiPreferenceValue.mockReset().mockImplementation((_key: string, value: unknown) => value);
        registerTranscriptionController({ handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
            mocks.handlers.set(channel, handler);
        } } as never, () => null);
    });

    it('rolls back connection and settings when persisting settings fails', async () => {
        mocks.applySettings.mockRejectedValueOnce(new Error('settings failed')).mockResolvedValueOnce(undefined);
        const handler = mocks.handlers.get('transcription:remote-save')!;
        await expect(handler(null, { baseUrl: 'http://127.0.0.1:9000', apiKey: 'new' })).rejects.toThrow('settings failed');
        expect(mocks.restore).toHaveBeenCalledWith({ baseUrl: 'http://127.0.0.1:8000', encryptedApiKey: 'old' });
        expect(mocks.applySettings).toHaveBeenCalledTimes(2);
        expect((mocks.applySettings.mock.calls[1][0] as { remote: { baseUrl: string } }).remote.baseUrl).toBe('http://127.0.0.1:8000');
    });

    it('persists the new URL and returns status on success', async () => {
        const handler = mocks.handlers.get('transcription:remote-save')!;
        await expect(handler(null, { baseUrl: 'http://127.0.0.1:9000' })).resolves.toMatchObject({ baseUrl: 'http://127.0.0.1:9000' });
        expect(mocks.restore).not.toHaveBeenCalled();
        expect((mocks.applySettings.mock.calls[0][0] as { remote: { baseUrl: string } }).remote.baseUrl).toBe('http://127.0.0.1:9000');
    });
});
