import { describe, expect, it } from 'vitest';
import { isNonLocalHttpUrl, TranscriptionControlStore } from './transcriptionControlStore';

describe('isNonLocalHttpUrl', () => {
    it('warns only for non-local HTTP', () => {
        expect(isNonLocalHttpUrl('http://192.168.1.10:8000')).toBe(true);
        expect(isNonLocalHttpUrl('http://localhost:8000')).toBe(false);
        expect(isNonLocalHttpUrl('http://localhost.:8000')).toBe(false);
        expect(isNonLocalHttpUrl('http://api.localhost:8000')).toBe(false);
        expect(isNonLocalHttpUrl('http://[::1]:8000')).toBe(false);
        expect(isNonLocalHttpUrl('https://example.com')).toBe(false);
    });
});

describe('TranscriptionControlStore', () => {
    it('keeps Local and Remote recognition settings independent', () => {
        const store = new TranscriptionControlStore();
        store.setActiveRecognition({ language: 'en', maxLen: 64 });
        store.setMode('remote');
        expect(store.activeRecognition.language).toBe('ru');
        store.setActiveRecognition({ language: 'fr' });
        store.setMode('local');
        expect(store.activeRecognition.language).toBe('en');
        expect(store.activeRecognition.maxLen).toBe(64);
        expect(store.settings.remote.language).toBe('fr');
    });

    it('prepares downloaded and custom models with their configured options', () => {
        const store = new TranscriptionControlStore();
        expect(store.requestStart(true)).toMatchObject({ status: 'ready', options: { microphoneGateEnabled: true } });
        store.setMicrophoneGateEnabled(false);
        expect(store.requestStart(true)).toMatchObject({ status: 'ready', options: { microphoneGateEnabled: false } });
        store.setUseCustomModelFile(true);
        expect(store.requestStart(false).status).toBe('failed');
        store.setCustomModelFile({ path: '/models/custom.bin', fileName: 'custom.bin' });
        expect(store.requestStart(false)).toMatchObject({ status: 'ready', options: { modelPath: '/models/custom.bin' } });
    });

});
