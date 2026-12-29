import { spawn } from 'child_process';
import os from 'os';
import path from 'path';

// A normal CLI error may be caused by a bad input file. Windows faults use NTSTATUS exit codes.
export const isAcceleratorFailure = (error: unknown): boolean => {
    if (!(error instanceof Error)) return false;
    const code = 'exitCode' in error ? error.exitCode : undefined;
    return (typeof code === 'number' && (code < 0 || code >= 0x80000000 || code === 3))
        || error.message === 'Native process timed out'
        || /invalid device: Vulkan\d+|no matching GPU device found/iu.test(error.message)
        || /VK_ERROR_|(?:vulkan|gpu|device|ggml_vk).{0,80}(?:failed|error|lost|out of memory)|(?:failed to|cannot) (?:initialize|allocate|find) (?:the )?(?:vulkan|gpu|device)/iu.test(error.message);
};

// Both Vulkan CLIs enumerate drivers even for CPU work. Keep a broken ICD out of fallback processes.
export const cpuEnvironment = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
    process.platform === 'win32' ? { ...env, VK_ICD_FILENAMES: 'NUL' } : env;

export const runNativeProcess = (binary: string, args: string[], signal: AbortSignal, cwd: string, env?: NodeJS.ProcessEnv, stdoutLimit = 2_000_000, lowPriority = false, acceptedExitCodes = [0]): Promise<{ stdout: string; stderr: string }> =>
    new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const child = spawn(binary, args, { cwd, env, signal, windowsHide: true });
        const timeout = setTimeout(() => { processError = new Error('Native process timed out'); child.kill(); }, 2 * 60 * 60 * 1000);
        let stdout = '';
        let stderr = '';
        let processError: Error | null = null;
        if (lowPriority) child.once('spawn', () => {
            try { os.setPriority(child.pid!, os.constants.priority.PRIORITY_BELOW_NORMAL); }
            catch (error) { console.warn('Could not lower native process priority', error); }
        });
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
            stdout += chunk;
            if (stdout.length > stdoutLimit) {
                processError = new Error('Native process output exceeded the limit');
                child.kill();
            }
        });
        child.stderr.on('data', (chunk: string) => {
            stderr = (stderr + chunk).slice(-100_000);
        });
        child.on('error', (error) => { processError = error; });
        child.on('close', (code) => {
            clearTimeout(timeout);
            if (signal.aborted) reject(new DOMException('Native process cancelled', 'AbortError'));
            else if (processError) reject(processError);
            else if (code === null || !acceptedExitCodes.includes(code)) reject(Object.assign(new Error(`${path.basename(binary)} exited with ${code}: ${stderr}`), { exitCode: code }));
            else resolve({ stdout, stderr });
        });
    });
