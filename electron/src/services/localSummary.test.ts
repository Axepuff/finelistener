import fs from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { diagnoseLocalSummary, generateLocalSummary } from './localSummary';
import { runNativeProcess } from './nativeProcess';
import { generateRecordingNotes } from './recordingNotes';
import { failWindowsDevice, selectWindowsDevice } from './windowsDevices';
import type { SummaryModelService } from './summaryModel';

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => directory } }));
vi.mock('./windowsDevices', () => ({ failWindowsDevice: vi.fn(), selectWindowsDevice: vi.fn() }));
vi.mock('./nativeProcess', async (original) => ({
    ...await original<typeof import('./nativeProcess')>(), runNativeProcess: vi.fn(),
}));
vi.mock('./recordingNotes', () => ({ generateRecordingNotes: vi.fn(), summaryContext: 6144 }));

let directory: string;
let modelPath: string;
const platform = process.platform;
const run = vi.mocked(runNativeProcess);
const select = vi.mocked(selectWindowsDevice);
const signal = new AbortController().signal;
const generate = () => generateLocalSummary([], modelPath, signal, vi.fn(), vi.fn());

beforeEach(async () => {
    vi.clearAllMocks();
    Object.defineProperty(process, 'platform', { value: 'win32' });
    vi.stubEnv('BUILD_VARIANT', 'win-x64-gpu');
    directory = await fs.mkdtemp(path.join(tmpdir(), 'summary-device-'));
    modelPath = path.join(directory, 'model.gguf');
    const runtime = path.join(directory, 'build-assets', 'win-x64-gpu', 'summary');
    await fs.mkdir(runtime, { recursive: true });
    for (const name of ['llama-tokenize.exe', 'llama-completion.exe']) await fs.writeFile(path.join(runtime, name), '');
    select.mockReset().mockResolvedValueOnce('Vulkan1').mockResolvedValue('cpu');
    vi.mocked(generateRecordingNotes).mockImplementation(async (_rows, model) => ({
        brief: await model.complete('source', 42) ?? '', detailed: '',
    }));
});

afterEach(async () => {
    Object.defineProperty(process, 'platform', { value: platform });
    vi.unstubAllEnvs();
    await fs.rm(directory, { recursive: true, force: true });
});

it('defers checks until the model is installed and rejects silent CPU substitution', async () => {
    const model = { getStatus: () => Promise.resolve({ state: 'missing' }) } as SummaryModelService;
    await diagnoseLocalSummary(model, signal);
    expect(select).not.toHaveBeenCalled();
    select.mockReset().mockImplementationOnce(async (spec, check) => {
        await spec.probe('Vulkan1', check);
        return 'Vulkan1';
    });
    run.mockResolvedValueOnce({ stdout: '', stderr: 'prompt eval time' });
    await expect(generate()).rejects.toThrow('did not confirm inference');
    expect(run.mock.calls[0][1]).toContain('--prompt');
    expect(run.mock.calls[0][1]).not.toContain('--file');
    expect(generateRecordingNotes).not.toHaveBeenCalled();
});

it.each(['VK_ERROR_DEVICE_LOST', 'invalid device: Vulkan1'])('retries only the interrupted completion on verified CPU after %s', async (message) => {
    const error = new Error(message);
    run.mockRejectedValueOnce(error).mockResolvedValueOnce({ stdout: 'done [end of text]', stderr: '' });
    await expect(generate()).resolves.toMatchObject({ brief: 'done' });
    expect(failWindowsDevice).toHaveBeenCalledWith('summary', 'Vulkan1', error);
    expect(generateRecordingNotes).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1][1].slice(0, 4)).toEqual(['--device', 'none', '--gpu-layers', '0']);
    expect(run.mock.calls[1][4]?.VK_ICD_FILENAMES).toBe('NUL');
    expect(await fs.readdir(directory)).toEqual(['build-assets']);
});

it('remembers a second GPU fault without attempting a third completion', async () => {
    select.mockResolvedValueOnce('Vulkan2');
    run.mockRejectedValue(new Error('VK_ERROR_DEVICE_LOST'));
    await expect(generate()).rejects.toThrow('VK_ERROR_DEVICE_LOST');
    expect(run).toHaveBeenCalledTimes(2);
    expect(failWindowsDevice).toHaveBeenCalledTimes(2);
});

it('does not quarantine a GPU for a prompt error', async () => {
    run.mockRejectedValueOnce(Object.assign(new Error('Prompt is too long'), { exitCode: 1 }));
    await expect(generate()).rejects.toThrow('Prompt is too long');
    expect(failWindowsDevice).not.toHaveBeenCalled();
});
