const {basename, dirname, join, relative, sep} = require('node:path');
const {chmod, copyFile, mkdir} = require('node:fs/promises');
const infra = require('@diplodoc/infra/esbuild');
const deps = require('./deps');
const alias = require('./alias');
const {sync: glob} = require('glob');

const {version, dependencies = {}} = require('../package.json');

require('./assets');

const baseConfig = {
    tsconfig: './tsconfig.json',
    platform: 'node',
    target: 'node24',
    sourcemap: true,
    bundle: true,
    logLevel: 'error',
    define: {
        'global.VERSION': JSON.stringify(version),
    },
    alias: {
        '~@diplodoc/transform/dist/css/yfm.css': '@diplodoc/transform/dist/css/yfm.css',
    },
};

const externals = new Set();
const privateMarkdownIt = (outputDirectory) => ({
    name: 'cli-private-markdown-it',
    setup(build) {
        build.onResolve({filter: /^markdown-it$/}, ({importer}) => {
            if (importer !== join(__dirname, '../src/core/markdown/parser.ts')) {
                return;
            }

            const runtime = relative(
                outputDirectory,
                join(__dirname, '../lib/markdown/markdown-it-runtime.cjs'),
            )
                .split(sep)
                .join('/');

            return {path: runtime.startsWith('.') ? runtime : './' + runtime, external: true};
        });
    },
});
const lib = (entry, format) =>
    infra.build({
        ...baseConfig,
        format,
        outfile: `lib/${basename(dirname(entry))}/index.${format === 'esm' ? 'mjs' : 'js'}`,
        entryPoints: [entry],
        packages: 'external',
        plugins: [
            privateMarkdownIt(join(__dirname, '../lib', basename(dirname(entry)))),
            deps(externals),
            alias({
                '~/core': ['@diplodoc/cli/lib', true],
            }),
        ],
    });
const build = async (entry, outfile, format) => {
    const file = `build/${outfile}.${format === 'esm' ? 'mjs' : 'js'}`;
    const config = {
        ...baseConfig,
        format,
        alias: {
            ...baseConfig.alias,
            '@diplodoc/cli/shared-client-server': join(
                __dirname,
                '../cache/shared-client/server/server.cjs',
            ),
        },
        plugins: [
            alias({
                '~/core': ['@diplodoc/cli/lib', true],
                // '@diplodoc/cli/lib': ['../lib', true],
                '@diplodoc/cli$': ['../build', true],
            }),
        ],
        banner: {
            js: '#!/usr/bin/env node',
        },
        entryPoints: [entry],
        outfile: file,
    };

    // We need these packages into the binary because they are required at runtime
    const bundledDeps = ['@gravity-ui/uikit-themer', 'chroma-js', '@inquirer/prompts'];

    config.external = [
        ...Object.keys(dependencies).filter((dep) => !bundledDeps.includes(dep)),
        '@diplodoc/cli',
        '@diplodoc/cli/lib',
        '@diplodoc/cli/package',
    ];

    await infra.build(config);

    await chmod(file, '755');
};

const extension = async (entry, outfile, format) => {
    const file = `build/${outfile}.${format === 'esm' ? 'mjs' : 'js'}`;
    const config = {
        ...baseConfig,
        format,
        plugins: [
            alias({
                '@diplodoc/cli/lib': ['../lib', true],
                '@diplodoc/cli$': ['../build', true],
            }),
        ],
        entryPoints: [entry],
        outfile: file,
    };

    config.external = ['@diplodoc/cli'];

    await infra.build(config);
};

const copy = async (from, to) => {
    await mkdir(dirname(join(__dirname, '../build', to)), {recursive: true});
    await copyFile(from, join(__dirname, '../build', to));
};

const builds = [['src/index.ts', 'index']];

const extensions = [
    ['src/extensions/mdit-plugins/index.ts', 'mdit-plugins'],
    ['src/extensions/github-vcs/index.ts', 'github-vcs'],
    ['src/extensions/arcadia-vcs/index.ts', 'arcadia-vcs'],
];

const libs = glob('./src/core/*/index.ts', {ignore: ['**/test/*']});

const files = [[require.resolve('@diplodoc/client/manifest'), 'manifest.json']];

import('./build-markdown-it.mjs')
    .then(({buildMarkdownItRuntime}) => buildMarkdownItRuntime())
    .then(() =>
        Promise.all([
            ...libs.map((entry) => lib(entry, 'esm')),
            ...libs.map((entry) => lib(entry, 'cjs')),
            ...builds.map(([entry, outfile]) => build(entry, outfile, 'esm')),
            ...builds.map(([entry, outfile]) => build(entry, outfile, 'cjs')),
            ...extensions.map(([entry, outfile]) => extension(entry, outfile, 'cjs')),
            ...files.map(([from, to]) => copy(from, to)),
        ]),
    )
    .then(() => {
        for (const dep of externals) {
            if (!dependencies[dep]) {
                throw new Error(`Dependency '${dep}' should be described in prod dependencies.`);
            }
        }
    });
