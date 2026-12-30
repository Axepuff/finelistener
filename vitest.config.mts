import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const configDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
    resolve: {
        alias: {
            '@~': path.resolve(configDir, 'renderer/src/features'),
            renderer: path.resolve(configDir, 'renderer'),
        },
    },
    test: {
        projects: [
            {
                extends: true,
                test: {
                    name: 'unit',
                    environment: 'node',
                    include: ['electron/src/**/*.test.ts', 'renderer/src/**/*.test.ts'],
                    restoreMocks: true,
                },
            },
            '.storybook/vitest.config.mts',
        ],
    },
});
