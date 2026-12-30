import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const configDir = path.dirname(fileURLToPath(import.meta.url));
const featuresRoot = path.resolve(configDir, 'renderer/src/features');

export default defineConfig({
    root: path.resolve(configDir, 'renderer'),
    base: './',
    resolve: {
        alias: {
            '@~': featuresRoot,
            renderer: path.resolve(configDir, 'renderer'),
        },
    },
    build: {
        outDir: path.resolve(configDir, 'dist/renderer')
    },
    server: {
        host: '127.0.0.1',
        port: 5173,
        strictPort: true,
    },
    plugins: [react()]
});
