const {join, resolve, dirname} = require('node:path');
const {rmSync, mkdirSync, copyFileSync, writeFileSync} = require('node:fs');
const {sync: glob} = require('glob');

const ASSETS_PATH = resolve(__dirname, '..', 'assets');
const CLIENT_MANIFEST = require.resolve('@diplodoc/client/manifest');
const HIGHLIGHT_STYLES_PATH = dirname(require.resolve('highlight.js/styles/github.css'));
const MERMAID_PATH = dirname(require.resolve('@diplodoc/mermaid-extension/runtime'));
const LATEX_PATH = dirname(require.resolve('@diplodoc/latex-extension/runtime'));
const SEARCH_WORKER = require.resolve('@diplodoc/client/search-worker');
const SEARCH_PATH = dirname(require.resolve('@diplodoc/search-extension/worker'));
const PAGE_CONSTRUCTOR_PATH = dirname(
    require.resolve('@diplodoc/page-constructor-extension/runtime'),
);

const langs = glob('langs/*.js', {cwd: SEARCH_PATH});

rmSync(ASSETS_PATH, {recursive: true, force: true});
mkdirSync(ASSETS_PATH, {recursive: true});
mkdirSync(join(ASSETS_PATH, 'search-extension'), {recursive: true});
mkdirSync(join(ASSETS_PATH, 'search-extension/langs'), {recursive: true});

copyFileSync(join(MERMAID_PATH, 'index-node.js'), join(ASSETS_PATH, 'mermaid-extension.js'));
copyFileSync(join(LATEX_PATH, 'index.js'), join(ASSETS_PATH, 'latex-extension.js'));
copyFileSync(join(LATEX_PATH, 'index.css'), join(ASSETS_PATH, 'latex-extension.css'));
for (const font of glob('KaTeX_*.{woff2,woff,ttf}', {cwd: LATEX_PATH})) {
    copyFileSync(join(LATEX_PATH, font), join(ASSETS_PATH, font));
}
copyFileSync(SEARCH_WORKER, join(ASSETS_PATH, 'search-extension/worker.js'));
copyFileSync(join(SEARCH_PATH, 'index.js'), join(ASSETS_PATH, 'search-extension/api.js'));
copyFileSync(
    join(PAGE_CONSTRUCTOR_PATH, 'index.js'),
    join(ASSETS_PATH, 'page-constructor-extension.js'),
);
copyFileSync(
    join(PAGE_CONSTRUCTOR_PATH, '../', 'index.css'),
    join(ASSETS_PATH, 'page-constructor-extension.css'),
);

for (const lang of langs) {
    copyFileSync(join(SEARCH_PATH, lang), join(ASSETS_PATH, 'search-extension', lang));
}

// Publish the ready-made bundle unchanged. The renderer is copied alongside
// the CLI for both the npm distribution and the standalone executable.
const browserPath = join(ASSETS_PATH, 'new-client');
const buildPath = resolve(__dirname, '../build');
const manifest = require('@diplodoc/client/manifest');
mkdirSync(buildPath, {recursive: true});
mkdirSync(browserPath, {recursive: true});
copyFileSync(
    require.resolve('@diplodoc/client/static'),
    join(buildPath, 'shared-client-server.js'),
);
copyFileSync(CLIENT_MANIFEST, join(ASSETS_PATH, 'shared-client-manifest.json'));
for (const name of [manifest.entry, ...manifest.css, ...manifest.async]) {
    copyFileSync(join(dirname(CLIENT_MANIFEST), name), join(browserPath, name));
}

// The CLI's public manifest uses paths relative to _bundle.
const asset = (file) => `new-client/${file}`;
const reader = {
    js: [asset(manifest.entry)],
    css: manifest.css.map(asset),
    async: manifest.async.map(asset),
};
writeFileSync(join(buildPath, 'manifest.json'), JSON.stringify({app: reader, search: reader}));

// Bundle highlight.js theme styles so the CLI ships them itself (see themer/constants.ts).
// Subdirectories (e.g. base16/) are preserved because theme names may contain a slash.
const highlightStyles = glob('**/*.css', {
    cwd: HIGHLIGHT_STYLES_PATH,
    ignore: ['**/*.min.css'],
});

for (const file of highlightStyles) {
    const dest = join(ASSETS_PATH, 'highlight-styles', file);
    mkdirSync(dirname(dest), {recursive: true});
    copyFileSync(join(HIGHLIGHT_STYLES_PATH, file), dest);
}

require('esbuild').buildSync({
    entryPoints: [resolve(__dirname, '../src/commands/build/services/search/external/worker.ts')],
    outfile: join(ASSETS_PATH, 'external-search/api.js'),
    bundle: true,
    platform: 'browser',
    target: 'es2019',
});
