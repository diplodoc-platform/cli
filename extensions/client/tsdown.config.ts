import {defineConfig} from 'tsdown';

export default defineConfig({
    entry: {extension: 'src/extension.ts'},
    format: ['cjs'],
    platform: 'node',
    target: 'node24',
    outDir: 'build',
    clean: false,
    dts: false,
    deps: {neverBundle: ['@diplodoc/cli']},
});
