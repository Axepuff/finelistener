import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const version = '9.1';
const checksum = 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd';
const name = `ffmpeg-${version}-essentials_build`;
const url = `https://github.com/GyanD/codexffmpeg/releases/download/${version}/${name}.zip`;

// Keep the path shared by AudioPreprocessor and Forge's ASAR unpack rules.
const target = fileURLToPath(new URL('../node_modules/ffmpeg-static/', import.meta.url));

async function installWindowsFfmpeg() {
    const temp = await mkdtemp(join(target, 'staging-'));
    try {
        const archive = join(temp, 'ffmpeg.zip');
        execFileSync('curl.exe', ['-fsSL', '--retry', '3', '-o', archive, url], { windowsHide: true });
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(archive)) hash.update(chunk);
        if (hash.digest('hex') !== checksum) throw new Error('FFmpeg archive checksum mismatch');

        execFileSync('tar.exe', ['-xf', archive, '-C', temp,
            `${name}/bin/ffmpeg.exe`, `${name}/LICENSE`, `${name}/README.txt`], { windowsHide: true });
        const source = join(temp, name);
        await rename(join(source, 'LICENSE'), join(target, 'ffmpeg.exe.LICENSE'));
        await rename(join(source, 'README.txt'), join(target, 'ffmpeg.exe.README'));
        await rename(join(source, 'bin', 'ffmpeg.exe'), join(target, 'ffmpeg.exe'));
    } finally {
        await rm(temp, { recursive: true, force: true });
    }
}

if (process.platform === 'win32' && process.arch === 'x64') await installWindowsFfmpeg();
