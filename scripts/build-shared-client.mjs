import {build as bundle} from 'esbuild';
import {build} from 'vite';

const source = 'src/commands/build/features/output-html/shared-client';
const buildDirectory = 'cache/shared-client';
const resolve = {
    alias: [
        {find: /^~/, replacement: ''},
        {find: /^lodash\/([a-z][A-Za-z0-9]*)$/, replacement: 'lodash/$1.js'},
    ],
    dedupe: ['react', 'react-dom', '@gravity-ui/uikit'],
};

await build({
    configFile: false,
    publicDir: false,
    base: './',
    resolve,
    esbuild: {jsx: 'automatic'},
    build: {
        outDir: `${buildDirectory}/browser`,
        manifest: 'shared-client-manifest.json',
        rollupOptions: {
            input: `${source}/browser.tsx`,
            output: {
                entryFileNames: 'shared-client-[name]-[hash].js',
                chunkFileNames: 'shared-client-[name]-[hash].js',
                assetFileNames: 'shared-client-[name]-[hash][extname]',
            },
        },
    },
});

await build({
    configFile: false,
    publicDir: false,
    resolve,
    esbuild: {jsx: 'automatic'},
    ssr: {
        noExternal: true,
        external: ['react', 'react-dom', '@gravity-ui/date-utils'],
    },
    build: {
        ssr: `${source}/server.tsx`,
        outDir: `${buildDirectory}/server`,
        minify: 'esbuild',
        rollupOptions: {
            output: {
                format: 'cjs',
                entryFileNames: 'server.cjs',
            },
        },
    },
});

// Keep one lazy SSR entry for both CLI formats. A standalone executable packages
// build/*.js, so the renderer and its deferred chunks must be reachable there.
await bundle({
    entryPoints: [`${buildDirectory}/server/server.cjs`],
    outfile: 'build/shared-client-server.js',
    bundle: true,
    platform: 'node',
    target: 'node24',
    external: ['react', 'react-dom', '@gravity-ui/date-utils'],
    loader: {'.css': 'empty'},
    minify: true,
});
