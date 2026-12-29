const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { version } = require('../package.json');

const root = path.resolve(__dirname, '..');
const [appDirectory = path.join(root, 'out', 'Finelistener-win32-x64'),
    outputDirectory = path.join(root, 'out', 'make')] = process.argv.slice(2);
const app = path.resolve(appDirectory);
const output = path.resolve(outputDirectory);
// A CPU-only CI host cannot detect missing accelerator modules through inference.
const required = [
    'Finelistener.exe', 'resources/app.asar',
    'resources/models/ggml-base.bin', 'resources/models/ggml-silero-v5.1.2.bin',
    'resources/miniaudio-loopback/miniaudio-loopback.exe',
    'resources/summary/llama-completion.exe', 'resources/summary/ggml-vulkan.dll',
    'resources/whisper/whisper-server.exe', 'resources/whisper/ggml-cpu.dll',
    'resources/whisper/ggml-cuda.dll', 'resources/whisper/ggml-vulkan.dll',
    'resources/whisper/cudart64_12.dll', 'resources/whisper/cublas64_12.dll', 'resources/whisper/cublasLt64_12.dll',
];
if (!process.env.SPEAKER_MEASUREMENT_RUN) {
    required.push('resources/nemotron/component.json', 'resources/nemotron/component.zip');
}
for (const file of required) {
    const stat = fs.statSync(path.join(app, file), { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size) throw new Error(`Missing or empty ${file} in '${app}'.`);
}

fs.mkdirSync(output, { recursive: true });
const defaultCompiler = path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Inno Setup 6', 'ISCC.exe');
const compiler = fs.existsSync(defaultCompiler) ? defaultCompiler : 'ISCC.exe';
const result = spawnSync(compiler, [`/DAppVersion=${version}`, `/DAppFiles=${app}`, `/O${output}`,
    path.join(__dirname, 'windows-setup.iss')], { stdio: 'inherit' });
if (result.error?.code === 'ENOENT') {
    throw new Error('Install Inno Setup 6.3 or later, or add ISCC.exe to PATH, before building the Windows installer.');
}
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
