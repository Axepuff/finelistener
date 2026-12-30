import { safeStorage } from 'electron';
import Store from 'electron-store';
import { WhisperServerApiClient } from './whisperServer/WhisperServerApiClient';
import { connectionTestSpeechWavBase64 } from './connectionTestSpeech';
import {
    isRemoteConnectionInput,
    type RemoteConnectionInput,
    type RemoteConnectionStatus,
    type RemoteConnectionTestResult,
    type TranscriptionRemoteSettings,
} from '../types/transcription';

interface RemoteConnectionStore {
    baseUrl?: string;
    encryptedApiKey?: string;
}

export const SECURE_STORAGE_UNAVAILABLE_MESSAGE = 'Secure API key storage is unavailable.';

export interface RemoteConnectionSnapshot {
    baseUrl?: string;
    encryptedApiKey?: string;
}

export class RemoteConnectionService {
    private store: Store<RemoteConnectionStore> | null = null;

    public snapshot(): RemoteConnectionSnapshot {
        const store = this.getStore();
        return {
            ...(store.get('baseUrl') !== undefined ? { baseUrl: store.get('baseUrl') } : {}),
            ...(store.get('encryptedApiKey') !== undefined ? { encryptedApiKey: store.get('encryptedApiKey') } : {}),
        };
    }

    public restore(snapshot: RemoteConnectionSnapshot): void {
        const store = this.getStore();
        if (snapshot.baseUrl === undefined) store.delete('baseUrl'); else store.set('baseUrl', snapshot.baseUrl);
        if (snapshot.encryptedApiKey === undefined) store.delete('encryptedApiKey');
        else store.set('encryptedApiKey', snapshot.encryptedApiKey);
    }

    public async getStatus(baseUrl: string): Promise<RemoteConnectionStatus> {
        const store = this.getStore();
        return {
            baseUrl,
            hasApiKey: store.get('baseUrl') === baseUrl && store.get('encryptedApiKey') !== undefined,
            encryptionAvailable: await safeStorage.isAsyncEncryptionAvailable(),
        };
    }

    public async saveRemoteConnection(input: RemoteConnectionInput): Promise<RemoteConnectionStatus> {
        if (!isRemoteConnectionInput(input)) throw new Error('Invalid remote connection input');
        const store = this.getStore();
        const previousBaseUrl = store.get('baseUrl');

        if (input.apiKey === '') {
            store.delete('encryptedApiKey');
            store.set('baseUrl', input.baseUrl);
        } else if (input.apiKey) {
            if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error(SECURE_STORAGE_UNAVAILABLE_MESSAGE);
            // electron-store persists JSON values; keep the encrypted bytes as base64.
            const encrypted = await safeStorage.encryptStringAsync(input.apiKey);
            store.set('baseUrl', input.baseUrl);
            store.set('encryptedApiKey', encrypted.toString('base64'));
        } else if (previousBaseUrl !== input.baseUrl) {
            // A key is bound to its server and must never be sent to a different URL.
            store.delete('encryptedApiKey');
            store.set('baseUrl', input.baseUrl);
        } else {
            store.set('baseUrl', input.baseUrl);
        }
        return this.getStatus(input.baseUrl);
    }

    public async getApiKey(baseUrl: string): Promise<string | undefined> {
        const store = this.getStore();
        const encrypted = store.get('encryptedApiKey');
        if (store.get('baseUrl') !== baseUrl || encrypted === undefined) return undefined;
        if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error(SECURE_STORAGE_UNAVAILABLE_MESSAGE);
        const decrypted = await safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'));
        if (decrypted.shouldReEncrypt) {
            const reencrypted = await safeStorage.encryptStringAsync(decrypted.result);
            store.set('encryptedApiKey', reencrypted.toString('base64'));
        }
        return decrypted.result;
    }

    public async testRemoteConnection(
        settings: TranscriptionRemoteSettings,
        input?: RemoteConnectionInput,
    ): Promise<RemoteConnectionTestResult> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);
        const baseUrl = input?.baseUrl ?? settings.baseUrl;
        try {
            const getApiKey = (): string | undefined | Promise<string | undefined> => {
                if (input?.apiKey === undefined) return this.getApiKey(baseUrl);
                return input.apiKey || undefined;
            };
            const client = new WhisperServerApiClient(baseUrl, {
                getApiKey,
                strictResponse: true,
            });
            const audioBytes = Buffer.from(connectionTestSpeechWavBase64, 'base64');
            const audioBuffer = new Uint8Array(audioBytes.byteLength);
            audioBuffer.set(audioBytes);
            const result = await client.inference({
                audioBuffer,
                fileName: 'connection-test.wav',
                options: {
                    runId: 0,
                    language: settings.language || 'ru',
                    maxContext: settings.maxContext ?? undefined,
                    maxLen: settings.maxLen ?? undefined,
                    splitOnWord: settings.splitOnWord,
                    useVad: settings.useVad,
                    microphoneGateEnabled: settings.microphoneGateEnabled,
                },
            }, controller.signal);

            if (!result.ok) return { ok: false, message: `Remote server returned HTTP ${result.status}.` };
            const hasTimecodedSpeech = result.text.trim().length > 0 && result.segments?.some((segment) =>
                segment.text.trim().length > 0 && Number.isFinite(segment.startSec)
                && segment.endSec !== null && Number.isFinite(segment.endSec));
            if (!hasTimecodedSpeech) {
                return { ok: false, message: 'Remote server did not return timecoded speech for the test sample.' };
            }
            return { ok: true, message: 'Connection successful. Remote transcription is ready.' };
        } catch (error) {
            if (error instanceof Error && error.message === SECURE_STORAGE_UNAVAILABLE_MESSAGE) {
                return { ok: false, message: SECURE_STORAGE_UNAVAILABLE_MESSAGE };
            }
            return { ok: false, message: 'Connection test failed. Check the server and try again.' };
        } finally {
            clearTimeout(timer);
        }
    }

    private getStore(): Store<RemoteConnectionStore> {
        if (!this.store) this.store = new Store<RemoteConnectionStore>({ name: 'remote-connection' });
        return this.store;
    }
}
