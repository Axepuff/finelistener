import { expect, it } from 'vitest';
import {
    DEFAULT_TRANSCRIPTION_SETTINGS,
    isRemoteConnectionInput,
    isTranscriptionSettings,
    normalizeTranscriptionSettings,
} from './transcription';

it('validates remote HTTP URLs without embedded credentials', () => {
    expect(isRemoteConnectionInput({ baseUrl: 'http://127.0.0.1:8000' })).toBe(true);
    expect(isRemoteConnectionInput({ baseUrl: 'https://example.com', apiKey: 'secret' })).toBe(true);
    expect(isRemoteConnectionInput({ baseUrl: 'http://user:password@example.com' })).toBe(false);
    expect(isRemoteConnectionInput({ baseUrl: 'file:///tmp/server' })).toBe(false);

    const settings = structuredClone(DEFAULT_TRANSCRIPTION_SETTINGS);
    settings.remote.baseUrl = 'https://user:password@example.com';
    expect(isTranscriptionSettings(settings)).toBe(false);
});

it('upgrades legacy flat settings to nested Local/Remote settings', () => {
    const normalized = normalizeTranscriptionSettings({
        language: 'en', model: 'base', useCustomModelFile: false, customModelFilePath: null,
        maxContext: 12, maxLen: null, splitOnWord: false, useVad: false, microphoneGateEnabled: false,
    });
    expect(normalized?.mode).toBe('local');
    expect(normalized?.local).toMatchObject({ language: 'en', model: 'base', maxContext: 12, splitOnWord: false, useVad: false });
    expect(normalized?.remote).toEqual(DEFAULT_TRANSCRIPTION_SETTINGS.remote);
    expect(isTranscriptionSettings(normalized)).toBe(true);
    expect(normalizeTranscriptionSettings({ local: {}, remote: {} })).toBeNull();
    expect(normalizeTranscriptionSettings('nope')).toBeNull();
});

it('accepts independent local and remote settings', () => {
    const settings = structuredClone(DEFAULT_TRANSCRIPTION_SETTINGS);
    settings.mode = 'remote';
    settings.local.language = 'en';
    settings.remote.language = 'de';
    settings.remote.baseUrl = 'http://localhost:9000';
    expect(isTranscriptionSettings(settings)).toBe(true);
});
