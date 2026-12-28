import { createHash } from 'crypto';
import { app } from 'electron';
import fs from 'fs/promises';
import path from 'path';
import { runNativeProcess } from './nativeProcess';

export type WindowsDevice = 'cpu' | 'cuda' | `Vulkan${number}`;
type Engine = 'whisper' | 'nemotron' | 'summary';

export interface WindowsDeviceSpec {
    engine: Engine;
    binary: string;
    devices(signal: AbortSignal): Promise<WindowsDevice[]>;
    probe(device: WindowsDevice, signal: AbortSignal): Promise<void>;
}

// The two ggml CLIs report Vulkan indices in backend order. UMA marks integrated graphics.
const vulkanDevices = (report: string): WindowsDevice[] =>
    Array.from(report.matchAll(/ggml_vulkan: (\d+) = [^|\r\n]+\| uma: 0 \|/gu), (match) =>
        ('Vulkan' + Number(match[1])) as WindowsDevice);

const inspectDevices = async (binary: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal) => {
    const { stdout, stderr } = await runNativeProcess(binary, args,
        AbortSignal.any([signal, AbortSignal.timeout(15_000)]), path.dirname(binary), env);
    return stderr + '\n' + stdout;
};

export const whisperDevices = async (binary: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<WindowsDevice[]> => {
    // The pinned server loads its actual backends before printing help, without loading a model.
    let report: string;
    try {
        report = await inspectDevices(binary, ['--help'], env, signal);
    } catch (error) {
        signal.throwIfAborted();
        console.warn('Retrying isolated backend detection', error);
        report = '';
        for (const disabled of [{ CUDA_VISIBLE_DEVICES: '-1' }, { VK_DRIVER_FILES: 'NUL', VK_ICD_FILENAMES: 'NUL' }]) {
            try {
                report += await inspectDevices(binary, ['--help'], { ...env, ...disabled }, signal);
            } catch (failure) {
                signal.throwIfAborted();
                console.warn('Isolated backend detection failed', failure);
            }
        }
        if (!report) throw error;
    }
    const devices = vulkanDevices(report);
    if (/ggml_cuda_init: found [1-9]\d* CUDA devices/u.test(report)) devices.unshift('cuda');
    return devices;
};

export const summaryDevices = async (binary: string, env: NodeJS.ProcessEnv, signal: AbortSignal) =>
    vulkanDevices(await inspectDevices(binary, ['--verbose', '--list-devices'], env, signal));

interface Decision {
    key: string;
    selected: WindowsDevice | null;
    failed: WindowsDevice[];
    reason: string;
    retryAt: number;
}

const retryDelay = 6 * 60 * 60 * 1000;
const decisions = new Map<Engine, Decision>();
const pending = new Map<Engine, Promise<WindowsDevice>>();
const rechecking = new Set<Engine>();
const cachePath = (engine: Engine) => path.join(app.getPath('userData'), 'compute-' + engine + '.json');

let adapters: Promise<unknown> | undefined;
const fingerprint = async (binary: string): Promise<string> => {
    adapters ??= app.getGPUInfo('basic').then((info) => {
        const { gpuDevice } = info as { gpuDevice?: Record<string, unknown>[] };
        if (!gpuDevice?.length) throw new Error('Missing adapter inventory');
        return gpuDevice.map(({ vendorId, deviceId, subSysId, revision, driverVersion }) =>
            [vendorId, deviceId, subSysId, revision, driverVersion]);
    });
    const inventory = await adapters;
    const directory = path.dirname(binary);
    const files = (await fs.readdir(directory)).filter((name) =>
        name === path.basename(binary) || name.toLowerCase().endsWith('.dll')).sort();
    const runtime = await Promise.all(files.map(async (name) => {
        const file = await fs.stat(path.join(directory, name));
        return [name, file.size, file.mtimeMs];
    }));
    return createHash('sha256').update(JSON.stringify({ policy: 1, adapters: inventory, runtime })).digest('hex');
};

const readDecision = async (engine: Engine, key: string): Promise<Decision | undefined> => {
    try {
        const value = JSON.parse(await fs.readFile(cachePath(engine), 'utf8')) as Decision;
        const valid = (device: unknown) => typeof device === 'string'
            && (device === 'cpu' || (engine === 'whisper' && device === 'cuda') || /^Vulkan\d+$/u.test(device));
        if (value?.key === key && Array.isArray(value.failed) && value.failed.every(valid)
            && (value.selected === null || (valid(value.selected) && !value.failed.includes(value.selected)))
            && Number.isSafeInteger(value.retryAt) && value.retryAt >= 0
            && (!value.failed.length || value.retryAt > 0) && typeof value.reason === 'string') return value;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Invalid device cache', engine, error);
    }
    return undefined;
};

const save = async (engine: Engine, decision: Decision) => {
    decisions.set(engine, decision);
    try {
        const file = cachePath(engine);
        await fs.writeFile(file + '.tmp', JSON.stringify(decision));
        await fs.rename(file + '.tmp', file);
    } catch (error) {
        console.warn('Could not persist device decision', engine, error);
    }
};

export const failWindowsDevice = async (engine: Engine, device: WindowsDevice, error: unknown) => {
    const previous = decisions.get(engine);
    if (!previous || previous.selected !== device) return;
    console.warn('Native device failed', engine, device, error);
    await save(engine, { ...previous, selected: null, failed: [...previous.failed, device],
        reason: 'Processing failed on ' + device, retryAt: Date.now() + retryDelay });
};

const diagnose = async (spec: WindowsDeviceSpec, signal: AbortSignal): Promise<WindowsDevice> => {
    const { engine } = spec;
    const refresh = rechecking.delete(engine);
    const key = await fingerprint(spec.binary).catch((error: unknown) => {
        console.warn('Device cache unavailable', engine, error);
        return '';
    });
    const known = decisions.get(engine);
    const previous = known?.key === key ? known : key ? await readDecision(engine, key) : undefined;
    signal.throwIfAborted();
    if (previous && !refresh) {
        decisions.set(engine, previous);
        if (previous.selected) return previous.selected;
        if (previous.failed.includes('cpu')) throw new Error('No working device is available. Try again later.');
    }

    let current: Decision = previous && !refresh ? previous :
        { key, selected: null, failed: [], reason: 'No discrete accelerator detected', retryAt: 0 };
    let available: WindowsDevice[] = [];
    try {
        available = await spec.devices(signal);
    } catch (error) {
        signal.throwIfAborted();
        console.warn('Device detection failed', engine, error);
        current = { ...current, reason: 'Device detection failed', retryAt: Date.now() + retryDelay };
    }
    const candidates = new Set<WindowsDevice>();
    if (engine === 'whisper' && available.includes('cuda')) candidates.add('cuda');
    for (const device of available) if (device.startsWith('Vulkan')) candidates.add(device);
    candidates.add('cpu');

    for (const device of candidates) {
        if (current.failed.includes(device)) continue;
        signal.throwIfAborted();
        // An abrupt exit during the probe must not restart the same accelerator on every launch.
        const attempted = { ...current, failed: [...current.failed, device],
            retryAt: Date.now() + retryDelay, reason: 'Interrupted check on ' + device };
        if (device !== 'cpu') await save(engine, attempted);
        try {
            const timeout = AbortSignal.timeout(90_000);
            const check = AbortSignal.any([signal, timeout]);
            check.throwIfAborted();
            await spec.probe(device, check);
            check.throwIfAborted();
        } catch (error) {
            if (signal.aborted) {
                await save(engine, refresh && previous ? previous : current);
                signal.throwIfAborted();
            }
            console.warn('Device check failed', engine, device, error);
            current = { ...attempted, reason: 'Check failed on ' + device };
            await save(engine, current);
            continue;
        }
        await save(engine, { ...current, selected: device,
            reason: current.retryAt || device === 'cpu' ? current.reason : 'Accelerator verified' });
        return device;
    }
    throw new Error('No working device is available. Try again later.');
};

export const selectWindowsDevice = async (spec: WindowsDeviceSpec, signal: AbortSignal): Promise<WindowsDevice> => {
    signal.throwIfAborted();
    const active = pending.get(spec.engine);
    if (active) {
        try {
            const selected = await active;
            signal.throwIfAborted();
            return selected;
        } catch (error) {
            signal.throwIfAborted();
            if (!(error instanceof Error && error.name === 'AbortError')) throw error;
            return selectWindowsDevice(spec, signal);
        }
    }
    const result = diagnose(spec, signal).finally(() => pending.delete(spec.engine));
    pending.set(spec.engine, result);
    return result;
};

export const recheckIfDue = async (engine: Engine, run: () => Promise<unknown>) => {
    const decision = decisions.get(engine);
    if (!decision?.retryAt || decision.retryAt > Date.now() || pending.has(engine) || rechecking.has(engine)) return;
    rechecking.add(engine);
    try {
        decision.retryAt = Date.now() + retryDelay;
        await run();
    } finally {
        rechecking.delete(engine);
    }
};
