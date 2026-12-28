import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WindowsDeviceSpec } from './windowsDevices';

const mocks = vi.hoisted(() => ({ profile: '', driver: '1', run: vi.fn() }));
vi.mock('electron', () => ({ app: {
    getPath: () => mocks.profile,
    getGPUInfo: () => Promise.resolve({ gpuDevice: [{ deviceId: 1, driverVersion: mocks.driver }] }),
} }));
vi.mock('./nativeProcess', () => ({ runNativeProcess: mocks.run }));
const signal = new AbortController().signal;
const cuda = 'ggml_cuda_init: found 1 CUDA devices:\n';
const igpu = 'ggml_vulkan: 0 = AMD Radeon Graphics (AMD) | uma: 1 | fp16: 1\n';
const amd = 'ggml_vulkan: 1 = AMD Radeon RX 7900 (AMD) | uma: 0 | fp16: 1\n';
const probe = vi.fn<WindowsDeviceSpec['probe']>();
const devices = vi.fn<WindowsDeviceSpec['devices']>();
let spec: WindowsDeviceSpec;
const restart = () => {
    vi.resetModules();
    return import('./windowsDevices.js');
};

beforeEach(async () => {
    mocks.profile = await fs.mkdtemp(path.join(os.tmpdir(), 'device-test-'));
    mocks.driver = '1';
    mocks.run.mockReset();
    probe.mockReset().mockResolvedValue(undefined);
    devices.mockReset().mockResolvedValue(['Vulkan1', 'cuda', 'cpu']);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    spec = { engine: 'whisper', binary: path.join(mocks.profile, 'test.exe'), devices, probe };
    await fs.writeFile(spec.binary, 'binary');
});

afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(mocks.profile, { recursive: true, force: true });
});

it.each([
    [cuda + igpu + amd, 'cuda'],
    [igpu + amd, 'Vulkan1'],
    [cuda + igpu, 'cuda'],
    [igpu, 'cpu'],
    ['ggml_cuda_init: found 0 CUDA devices:', 'cpu'],
    ['', 'cpu'],
] as const)('checks the preferred discrete backend or CPU for %s', async (stderr, expected) => {
    const { selectWindowsDevice, whisperDevices } = await restart();
    mocks.run.mockResolvedValue({ stdout: '', stderr });
    devices.mockImplementation((check) => whisperDevices(spec.binary, {}, check));
    expect(await selectWindowsDevice(spec, signal)).toBe(expected);
    expect(probe.mock.calls.map(([device]) => device)).toEqual([expected]);
});

it('limits summaries to discrete Vulkan or CPU', async () => {
    const { summaryDevices } = await restart();
    mocks.run.mockResolvedValueOnce({ stdout: '', stderr: '0.154 D ' + igpu + '0.155 D ' + amd })
        .mockResolvedValueOnce({ stdout: '', stderr: igpu });
    expect(await summaryDevices(spec.binary, {}, signal)).toEqual(['Vulkan1']);
    expect(await summaryDevices(spec.binary, {}, signal)).toEqual([]);
});

it('shares a diagnostic and invalidates by driver, native library and corrupt result', async () => {
    const select = async () => (await restart()).selectWindowsDevice(spec, signal);
    const { selectWindowsDevice } = await restart();
    expect(await Promise.all([selectWindowsDevice(spec, signal), selectWindowsDevice(spec, signal)])).toEqual(['cuda', 'cuda']);
    expect(await select()).toBe('cuda');
    expect(probe).toHaveBeenCalledOnce();
    mocks.driver = '2';
    await select();
    await fs.writeFile(path.join(mocks.profile, 'ggml.dll'), 'new');
    await select();
    await fs.writeFile(path.join(mocks.profile, 'compute-whisper.json'), '{');
    await select();
    expect(probe).toHaveBeenCalledTimes(4);
});

it('remembers failures across launches, isolates engines and only retries in idle after cooldown', async () => {
    const first = await restart();
    probe.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'));
    expect(await first.selectWindowsDevice(spec, signal)).toBe('Vulkan1');
    await first.failWindowsDevice('whisper', 'Vulkan1', new Error('Crash'));
    const next = await restart();
    const select = () => next.selectWindowsDevice(spec, signal);
    expect(await select()).toBe('cpu');
    expect(await next.selectWindowsDevice({ ...spec, engine: 'summary' }, signal)).toBe('Vulkan1');
    await next.recheckIfDue('whisper', select);
    expect(probe.mock.calls.map(([device]) => device)).toEqual(['cuda', 'Vulkan1', 'cpu', 'Vulkan1']);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 24 * 3600_000);
    expect(await select()).toBe('cpu');
    await next.recheckIfDue('whisper', select);
    expect(await select()).toBe('cuda');
    expect(probe).toHaveBeenCalledTimes(5);
});

it('recovers after interrupted diagnostics without retrying the pending accelerator on startup', async () => {
    const { selectWindowsDevice } = await restart();
    const cache = path.join(mocks.profile, 'compute-whisper.json');
    let interrupted = '';
    probe.mockImplementationOnce(async () => { interrupted = await fs.readFile(cache, 'utf8'); });
    await selectWindowsDevice(spec, signal);
    await fs.writeFile(cache, interrupted);
    expect(await (await restart()).selectWindowsDevice(spec, signal)).toBe('Vulkan1');
});

it('does not blacklist a cancelled probe or duplicate work for waiting callers', async () => {
    const { selectWindowsDevice } = await restart();
    const controller = new AbortController();
    probe.mockImplementationOnce((_device, check) => {
        controller.abort();
        check.throwIfAborted();
        return Promise.resolve();
    });
    const first = selectWindowsDevice(spec, controller.signal);
    const waiting = [selectWindowsDevice(spec, signal), selectWindowsDevice(spec, signal)];
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(await Promise.all(waiting)).toEqual(['cuda', 'cuda']);
    expect(probe).toHaveBeenCalledTimes(2);
});

it('stops after exhausting all devices even after restart', async () => {
    probe.mockRejectedValue(new Error('Initialization failed'));
    for (let attempt = 0; attempt < 2; attempt++) {
        await expect((await restart()).selectWindowsDevice(spec, signal)).rejects.toThrow('No working device');
    }
    expect(probe.mock.calls.map(([device]) => device)).toEqual(['cuda', 'Vulkan1', 'cpu']);
});
