import {coverageConfigDefaults, defineConfig} from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
    plugins: [
        tsconfigPaths({
            root: './',
        }),
    ],
    test: {
        setupFiles: ['./src/test-setup.ts', './src/require.ts'],
        environment: 'node',
        include: ['src/**/*.{test,spec}.ts'],
        exclude: ['node_modules'],
        server: {
            deps: {
                inline: [
                    /@diplodoc\/(?:client-next|components)(?:$|\/)/,
                    /@gravity-ui\/(?!date-utils(?:$|\/))/,
                ],
            },
        },
        coverage: {
            all: true,
            provider: 'v8',
            include: ['src/**'],
            exclude: ['assets/**', 'tests/**', ...coverageConfigDefaults.exclude],
            excludeAfterRemap: true,
            reporter: ['text', 'json', 'html', 'lcov'],
        },
        testTimeout: 60000,
    },
});
