const {join, resolve, dirname} = require('node:path');
const {rmSync, mkdirSync, copyFileSync, readdirSync} = require('node:fs');
const {sync: glob} = require('glob');

const ASSETS_PATH = resolve(__dirname, '..', 'assets');
const SHARED_CLIENT_PATH = resolve(__dirname, '../cache/shared-client/browser');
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

// Mirror the published layout so the normal asset copy includes the client once.
const browserPath = join(ASSETS_PATH, 'new-client');
mkdirSync(browserPath, {recursive: true});
for (const file of readdirSync(SHARED_CLIENT_PATH)) {
    const destination = file === 'shared-client-manifest.json' ? ASSETS_PATH : browserPath;
    copyFileSync(join(SHARED_CLIENT_PATH, file), join(destination, file));
}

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
