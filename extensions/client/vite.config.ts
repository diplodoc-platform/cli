import react from '@vitejs/plugin-react';
import {defineConfig} from 'vite';

export default defineConfig({
    // The publication can live below any static prefix.
    base: './',
    plugins: [react()],
    resolve: {
        alias: [
            {find: /^~/, replacement: ''},
            {find: /^lodash\/([a-z][A-Za-z0-9]*)$/, replacement: 'lodash/$1.js'},
        ],
        dedupe: ['react', 'react-dom', '@gravity-ui/uikit'],
    },
    environments: {
        ssr: {
            optimizeDeps: {include: ['lodash', 'lodash/**/*']},
            resolve: {
                // Bundle SDK/UI dependencies, including CSS, against this host's React.
                // Keep the host's runtime singleton and date-utils' native CommonJS wrapper.
                noExternal: true,
                external: ['react', 'react-dom', '@gravity-ui/date-utils'],
            },
        },
    },
    build: {
        outDir: 'build/client',
        license: {fileName: 'THIRD-PARTY-NOTICES.md'},
        manifest: true,
        cssCodeSplit: true,
        rolldownOptions: {input: 'src/browser.tsx'},
    },
});
