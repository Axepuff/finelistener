import { SUMMARY_MODEL_ARTIFACT } from '../types/summaryModel';
import { randomUUID } from 'crypto';
import { existsSync } from 'fs';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { app } from 'electron';
import { failWindowsDevice, selectWindowsDevice, summaryDevices, type WindowsDevice } from './windowsDevices';
import { cpuEnvironment, isAcceleratorFailure, runNativeProcess } from './nativeProcess';
import type { SummaryModelService } from './summaryModel';
import { generateRecordingNotes, summaryContext } from './recordingNotes';
import type { ReviewedSummaryChunk, SummarySourceRow, SummaryDraftProgress } from '../types/sessions';
import type { RecordingSummaryOptions } from '../types/summaryOptions';

export const SUMMARY_MODEL = SUMMARY_MODEL_ARTIFACT.name;

const runtimeBinary = (): string => {
    const windows = process.platform === 'win32';
    const variants = windows && process.env.BUILD_VARIANT !== 'win-x64-cpu' ? ['win-x64-gpu', 'win-x64-cpu'] :
        [windows ? 'win-x64-cpu' : 'mac-arm64'];
    const directories = app.isPackaged ? [path.join(process.resourcesPath, 'summary')] :
        variants.map((variant) => path.join(app.getAppPath(), 'build-assets', variant, 'summary'));
    const directory = directories.find((dir) => ['llama-tokenize', 'llama-completion'].every((name) =>
        existsSync(path.join(dir, windows ? name + '.exe' : name))));
    if (!directory) throw new Error('SUMMARY_RUNTIME_UNAVAILABLE');
    return path.join(directory, windows ? 'llama-completion.exe' : 'llama-completion');
};

const runtimeEnvironment = (binary: string): NodeJS.ProcessEnv => {
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
    return process.platform === 'win32' ? {
        SystemRoot: systemRoot, WINDIR: systemRoot, USERPROFILE: os.homedir(), LOCALAPPDATA: process.env.LOCALAPPDATA,
        PATH: [path.dirname(binary), path.join(systemRoot, 'System32')].join(path.delimiter), TEMP: os.tmpdir(),
    } : { HOME: os.homedir(), TMPDIR: os.tmpdir(), PATH: '/usr/bin:/bin' };
};

const runCompletion = (binary: string, modelPath: string, device: WindowsDevice | undefined, input: string[],
    maxTokens: number, signal: AbortSignal) => {
    const env = runtimeEnvironment(binary);
    const deviceArgs = !device ? [] : device === 'cpu' ? ['--device', 'none', '--gpu-layers', '0'] : ['--device', device];
    // Relative filenames also work on Windows installations with a non-ASCII user profile.
    return runNativeProcess(binary, [
        ...deviceArgs, '--model', path.basename(modelPath), ...input, '--offline', '--no-conversation', '--no-display-prompt',
        '--simple-io', '--no-escape', '--no-warmup', '--ctx-size', String(summaryContext), '--predict', String(maxTokens),
        '--threads', String(Math.min(4, os.availableParallelism())), '--temp', '0', '--seed', '42',
    ], signal, path.dirname(modelPath), device === 'cpu' ? cpuEnvironment(env) : env, 128_000, true);
};

const selectSummaryDevice = (binary: string, modelPath: string, signal: AbortSignal) =>
    selectWindowsDevice({
        engine: 'summary', binary,
        devices: (check) => summaryDevices(binary, runtimeEnvironment(binary), check),
        probe: async (candidate, check) => {
            const { stderr } = await runCompletion(binary, modelPath, candidate, ['--verbose', '--prompt', 'One plus one ='], 1, check);
            // Only the stderr tail is retained. The final breakdown reports self = model + context + compute in MiB.
            const memory = stderr.split('\n').findLast((line) => line.includes('common_memory_breakdown_print:')
                && line.includes('- ' + candidate + ' '));
            const offloaded = memory && /\(\s*\d+\s*=\s*[1-9]\d*\s*\+\s*\d+\s*\+\s*[1-9]\d*\)/u.test(memory);
            if (!stderr.includes('prompt eval time') || (candidate !== 'cpu' && !offloaded)) {
                throw new Error('Summary runtime did not confirm inference on the selected device');
            }
        },
    }, signal);

export const diagnoseLocalSummary = async (model: SummaryModelService, signal: AbortSignal): Promise<void> => {
    if (process.platform !== 'win32' || (await model.getStatus()).state !== 'ready') return;
    await selectSummaryDevice(runtimeBinary(), await model.requireInstalled(signal), signal);
};

export const generateLocalSummary = async (
    rows: SummarySourceRow[], modelPath: string, signal: AbortSignal, progress: (message: string) => void,
    onReviewed: (chunks: ReviewedSummaryChunk[], progress?: SummaryDraftProgress) => Promise<void>, cachedChunks?: ReviewedSummaryChunk[], languageHint?: string,
    options?: RecordingSummaryOptions, resume?: SummaryDraftProgress,
): Promise<{ brief: string; detailed: string }> => {
    const binary = runtimeBinary();
    const tokenizer = path.join(path.dirname(binary), process.platform === 'win32' ? 'llama-tokenize.exe' : 'llama-tokenize');
    const directory = path.dirname(modelPath);
    const modelFile = path.basename(modelPath);
    const promptFile = `prompt-${randomUUID()}.txt`;
    const promptPath = path.join(directory, promptFile);
    const env = cpuEnvironment(runtimeEnvironment(binary));
    let device = process.platform === 'win32' ? await selectSummaryDevice(binary, modelPath, signal) : undefined;
    const writeInput = async (text: string): Promise<void> => {
        signal.throwIfAborted();
        await fs.writeFile(promptPath, text, { mode: 0o600, signal });
    };
    const countTokens = async (text: string): Promise<number> => {
        await writeInput(text);
        const { stdout, stderr } = await runNativeProcess(tokenizer, [
            '--model', modelFile, '--file', promptFile, '--ids', '--show-count', '--no-bos', '--no-escape', '--offline',
        ], signal, directory, env);
        const count = /Total number of tokens:\s*(\d+)/u.exec(stdout + '\n' + stderr);
        if (!count) throw new Error('The local tokenizer did not return a count');
        return Number(count[1]);
    };
    const complete = async (prompt: string, maxTokens: number): Promise<string | null> => {
        await writeInput(prompt);
        for (let attempt = 0; ; attempt++) {
            try {
                const { stdout } = await runCompletion(binary, modelPath, device, ['--file', promptFile], maxTokens, signal);
                const end = /\s*\[end of text\]\s*$/u.exec(stdout);
                return end ? stdout.slice(0, end.index).trim() || null : null;
            } catch (error) {
                signal.throwIfAborted();
                if (!device || device === 'cpu' || !isAcceleratorFailure(error)) throw error;
                await failWindowsDevice('summary', device, error);
                device = await selectSummaryDevice(binary, modelPath, signal);
                if (attempt > 0) throw error;
            }
        }
    };
    try {
        return await generateRecordingNotes(rows, { countTokens, complete }, progress, onReviewed, cachedChunks, languageHint, options, resume);
    } finally {
        await fs.rm(promptPath, { force: true });
    }
};
