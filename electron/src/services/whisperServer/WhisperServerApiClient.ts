import { deviceCheckWav } from '../deviceCheckWav';
import { Blob } from 'buffer';
import { Agent, FormData, fetch as undiciFetch } from 'undici';
import type { RequestInit as UndiciRequestInit } from 'undici';
import type { TranscribeOpts } from '../../types/transcription';
import { parseVerboseJson, type StructuredTranscriptionResult, type WhisperVerboseResponse } from './utils';

interface InferencePayload {
    audioBuffer: Uint8Array<ArrayBuffer>;
    fileName: string;
    options: TranscribeOpts;
}

export type InferenceResponse =
    | {
        ok: true;
        text: string;
        segments?: StructuredTranscriptionResult['segments'];
    }
    | {
        ok: false;
        status: number;
        statusText: string;
        errorText: string;
    };

const DEFAULT_HEADERS_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_BODY_TIMEOUT_MS = 15 * 60_000;
const whisperDispatcher = new Agent({
    headersTimeout: DEFAULT_HEADERS_TIMEOUT_MS,
    bodyTimeout: DEFAULT_BODY_TIMEOUT_MS,
});

const fetchWithTimeout = async (url: string, init: UndiciRequestInit = {}, timeoutMs = 5000) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        return await undiciFetch(url, { ...init, signal: controller.signal, dispatcher: whisperDispatcher });
    } finally {
        clearTimeout(timer);
    }
};

export class WhisperServerApiClient {
    private readonly baseUrl: string;

    constructor(baseUrl: string) {
        this.baseUrl = baseUrl;
    }

    public async health(timeoutMs = 2000): Promise<boolean> {
        const res = await fetchWithTimeout(`${this.baseUrl}/health`, {}, timeoutMs);

        return res.ok;
    }

    public async loadModel(modelPath: string, timeoutMs = 10_000): Promise<void> {
        const form = new FormData();

        form.append('model', modelPath);

        const res = await fetchWithTimeout(`${this.baseUrl}/load`, { method: 'POST', body: form }, timeoutMs);

        if (process.platform === 'win32' && res.ok && res.headers.get('content-type')?.includes('application/json')) {
            await res.body?.cancel();
            throw new DOMException('Whisper could not open the model file', 'NotFoundError');
        }

        if (!res.ok) {
            const errorText = await res.text().catch(() => '');

            throw new Error(
                `Failed to load model for whisper-server (${res.status}): ${errorText || res.statusText}`,
            );
        }
    }

    public async checkDevice(signal: AbortSignal): Promise<void> {
        // Health and model loading do not exercise inference kernels. Bypass VAD for this synthetic tone.
        const result = await this.inference({ audioBuffer: deviceCheckWav(2), fileName: 'device-check.wav',
            options: { runId: 0, language: 'en', useVad: false } }, signal);
        if (!result.ok) throw new Error(`Device check failed with HTTP ${result.status}`);
    }

    public async inference(payload: InferencePayload, signal?: AbortSignal): Promise<InferenceResponse> {
        const form = new FormData();
        const fileBlob = new Blob([payload.audioBuffer]);

        form.append('file', fileBlob, payload.fileName || 'audio.wav');
        form.append('response_format', 'verbose_json');

        const opts = payload.options;

        if (opts.language) form.append('language', opts.language);
        if (typeof opts.maxContext === 'number') form.append('max_context', String(opts.maxContext));
        if (typeof opts.maxLen === 'number' && opts.maxLen > 0) form.append('max_len', String(opts.maxLen));
        if (typeof opts.splitOnWord === 'boolean') form.append('split_on_word', String(opts.splitOnWord));
        if (typeof opts.useVad === 'boolean') form.append('vad', String(opts.useVad));
        form.append('--beam-size', '8');

        const response = await undiciFetch(`${this.baseUrl}/inference`, {
            method: 'POST',
            body: form,
            signal,
            dispatcher: whisperDispatcher,
        } satisfies UndiciRequestInit);

        if (!response.ok) {
            const errorText = await response.text().catch(() => '');

            return {
                ok: false,
                status: response.status,
                statusText: response.statusText,
                errorText,
            };
        }

        const contentType = response.headers.get('content-type') ?? '';

        if (contentType.includes('application/json')) {
            const payloadJson = (await response.json()) as WhisperVerboseResponse;

            // The pinned server also reports invalid WAV input as HTTP 200 with an error object.
            if (process.platform === 'win32') {
                if (payloadJson.error) {
                    const input = /failed to read|conversion failed|missing|no 'file'/iu.test(payloadJson.error);
                    return { ok: false, status: input ? 400 : 500, statusText: 'Inference failed', errorText: payloadJson.error };
                }
                if (typeof payloadJson.text !== 'string') throw new Error('Whisper returned an invalid transcript');
            }
            return { ok: true, ...parseVerboseJson(payloadJson) };
        }

        return {
            ok: true,
            text: await response.text(),
        };
    }
}
