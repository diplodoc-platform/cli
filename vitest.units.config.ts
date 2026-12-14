import {coverageConfigDefaults, defineConfig} from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
    plugins: [
        tsconfigPaths({
            root: './',
        }),
    ],
    resolve: {
        // The CommonJS entry requires CSS directly, which bypasses Vite's CSS transform.
        alias: [{find: /^@gravity-ui\/navigation$/, replacement: '@gravity-ui/navigation/build/esm/index.js'}],
    },
    test: {
        setupFiles: ['./src/test-setup.ts', './src/require.ts'],
        environment: 'node',
        include: ['src/**/*.{test,spec}.ts'],
        exclude: ['node_modules'],
        server: {
            deps: {
                inline: [
                    /@diplodoc\/(?:client|components)(?:$|\/)/,
                    // Keep nested CommonJS dependencies (e.g. uuid in page-constructor)
                    // under Node's own module interop.
                    /@gravity-ui\/(?!date-utils(?:$|\/)|[^/]+\/node_modules\/)/,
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
