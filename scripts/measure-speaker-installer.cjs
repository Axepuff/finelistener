const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { api, utils } = require('@electron-forge/core');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const variant = process.argv[2];
if (!['win-x64-cpu', 'win-x64-gpu'].includes(variant)) {
    throw new Error('Usage: node scripts/measure-speaker-installer.cjs <win-x64-cpu|win-x64-gpu>');
}

process.env.BUILD_VARIANT = variant;
const isGpu = variant === 'win-x64-gpu';
const config = require('../forge.config');
const resources = config.packagerConfig.extraResource;
const speakerResource = path.resolve(root, 'build-assets', variant, 'nemotron');
if (!resources.includes(speakerResource) || !fs.existsSync(path.join(speakerResource, 'component.json'))) {
    throw new Error('Prepare speaker assets before measuring the installer');
}

const outputRoot = path.resolve(root, 'build-assets', 'installer-measurements', variant, process.env.SPEAKER_MEASUREMENT_RUN || String(Date.now()));
process.env.SPEAKER_MEASUREMENT_RUN = path.basename(outputRoot);
const appDirectory = (outputDir) => path.join(outputDir, 'Finelistener-win32-x64');
const installerPath = (outputDir) => {
    const makeDirectory = path.join(outputDir, 'make');
    if (isGpu) return path.join(makeDirectory, 'FineListener-GPU-Setup.exe');

    const squirrelDirectory = path.join(makeDirectory, 'squirrel.windows', 'x64');
    const installer = fs.readdirSync(squirrelDirectory).find((file) => file.endsWith(' Setup.exe'));
    if (!installer) throw new Error(`No installer generated in ${squirrelDirectory}`);
    return path.join(squirrelDirectory, installer);
};
const make = (name) => {
    const outputDir = path.join(outputRoot, name);
    const child = spawnSync(process.execPath, [__filename, variant, '--make-one', name], { cwd: root, stdio: 'inherit', env: process.env });
    if (child.status !== 0) throw new Error('Installer build failed: ' + name);
    const asar = path.join(appDirectory(outputDir), 'resources', 'app.asar');
    return { bytes: fs.statSync(installerPath(outputDir)).size, asarHash: createHash('sha256').update(fs.readFileSync(asar)).digest('hex') };
};

const directoryBytes = (directory) => fs.readdirSync(directory, { withFileTypes: true }).reduce((total, entry) => {
    const target = path.join(directory, entry.name);
    return total + (entry.isDirectory() ? directoryBytes(target) : fs.statSync(target).size);
}, 0);

if (process.argv[3] === '--make-one') {
    const name = process.argv[4];
    utils.registerForgeConfigForDirectory(root, {
        ...config, packagerConfig: { ...config.packagerConfig,
            extraResource: name === 'baseline' ? resources.filter((resource) => resource !== speakerResource) : resources },
    });
    const keepAlive = setInterval(() => {}, 1000);
    const outDir = path.join(outputRoot, name);
    const options = { dir: root, platform: 'win32', arch: 'x64', interactive: true, outDir };
    const build = isGpu ? api.package(options).then(() => {
        const result = spawnSync(process.execPath, [path.join(__dirname, 'make-win-gpu-setup.cjs'),
            appDirectory(outDir), path.join(outDir, 'make')], { cwd: root, stdio: 'inherit' });
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error('GPU installer build failed');
    }) : api.make({ ...options, overrideTargets: ['@electron-forge/maker-squirrel'] });
    build.then(() => clearInterval(keepAlive), (error) => { console.error(error); clearInterval(keepAlive); process.exitCode = 1; });
} else {
try {
    const baseline = make('baseline');
    const withSpeakers = make('with-speakers');
    if (baseline.asarHash !== withSpeakers.asarHash) throw new Error('Application changed between paired builds; repeat from a stable checkout');
    const additionBytes = withSpeakers.bytes - baseline.bytes;
    const component = JSON.parse(fs.readFileSync(path.join(speakerResource, 'component.json'), 'utf8'));
    console.log(JSON.stringify({ variant, baselineBytes: baseline.bytes, withSpeakersBytes: withSpeakers.bytes,
        additionBytes, bundledBytes: directoryBytes(speakerResource),
        componentInstalledBytes: Object.values(component.files).reduce((sum, file) => sum + file.bytes, 0),
        componentDownloadBytes: component.bytes, withinLimit: additionBytes <= 200_000_000 }, null, 2));
    if (additionBytes > 200_000_000) process.exitCode = 1;
} catch (error) { console.error(error); process.exitCode = 1; }
}
