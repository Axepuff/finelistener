const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { version } = require('../package.json');

const root = path.resolve(__dirname, '..');
const [appDirectory = path.join(root, 'out', 'Finelistener-win32-x64'),
    outputDirectory = path.join(root, 'out', 'make')] = process.argv.slice(2);
const app = path.resolve(appDirectory);
const output = path.resolve(outputDirectory);
if (!fs.existsSync(path.join(app, 'Finelistener.exe'))) {
    throw new Error(`FineListener.exe is missing from '${app}'.`);
}

fs.mkdirSync(output, { recursive: true });
const defaultCompiler = path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Inno Setup 6', 'ISCC.exe');
const compiler = fs.existsSync(defaultCompiler) ? defaultCompiler : 'ISCC.exe';
const result = spawnSync(compiler, [`/DAppVersion=${version}`, `/DAppFiles=${app}`, `/O${output}`,
    path.join(__dirname, 'windows-gpu-setup.iss')], { stdio: 'inherit' });
if (result.error?.code === 'ENOENT') {
    throw new Error('Install Inno Setup 6.3 or later, or add ISCC.exe to PATH, before building the GPU installer.');
}
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
