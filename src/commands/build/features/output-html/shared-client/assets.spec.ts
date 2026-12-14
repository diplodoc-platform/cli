import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';

import {createCliManifest} from './assets';
import {readLocalSearchHref} from './local-search';
import {readPublishedMarkdownHref} from './markdown-companion';
import {collectPageStyles} from './page-styles';
import {assertProjectStyleFiles, projectStylesheetHref, readProjectStyles} from './project-styles';
import {UnsupportedPageError} from './unsupported-page';

describe('browser assets for static pages', () => {
    const chunks = {
        'style.css': {file: 'base.css'},
        browser: {
            isEntry: true,
            file: 'browser.js',
            imports: ['layout'],
            css: ['layout.css', 'browser.css'],
            dynamicImports: ['leading', 'constructorPage', 'mermaid', 'gallery'],
        },
        layout: {file: 'layout.js', imports: ['browser'], css: ['layout.css']},
        gallery: {file: 'gallery.js', imports: ['layout'], css: ['gallery.css']},
        mermaid: {name: 'render-mermaid', file: 'mermaid.js', css: ['diagram.css']},
        leading: {name: 'leading-content', file: 'leading.js', css: ['leading.css']},
        constructorPage: {
            name: 'constructor-content',
            file: 'constructor.js',
            imports: ['blocks'],
            css: ['constructor.css'],
        },
        blocks: {file: 'blocks.js', css: ['blocks.css']},
    };
    const common = ['base.css', 'layout.css', 'browser.css', 'gallery.css'];

    it('keeps CSS in cascade order across cycles and leaves diagrams to the lazy renderer', () => {
        expect(createCliManifest(chunks)).toEqual({
            styles: common.map((file) => ({rel: 'stylesheet', href: `_bundle/new-client/${file}`})),
            preload: [],
            headScripts: [],
            bodyScripts: [{type: 'module', src: '_bundle/new-client/browser.js'}],
        });
    });

    it('appends only the selected renderer after the lazy article styles', () => {
        expect(collectPageStyles(chunks, 'browser', 'leading')).toEqual([...common, 'leading.css']);
        expect(collectPageStyles(chunks, 'browser', 'constructor')).toEqual([
            ...common,
            'blocks.css',
            'constructor.css',
        ]);
    });

    it('requires both a JS entry and a stylesheet', () => {
        expect(() => createCliManifest({style: {isEntry: true, file: 'style.css'}})).toThrow(
            'no entry',
        );
        expect(() => createCliManifest({app: {isEntry: true, file: 'app.js'}})).toThrow(
            'no stylesheet',
        );
    });

    it.each(['/app', '../app', 'dist/../app', 'dist\\app', 'app?x', 'app#x'])(
        'rejects invalid bundle paths for scripts and styles (%s)',
        (path) => {
            const entry = {isEntry: true, file: 'app.js', css: ['app.css']};
            expect(() => createCliManifest({app: {...entry, file: path + '.js'}})).toThrow(
                'invalid browser asset path',
            );
            expect(() => createCliManifest({app: {...entry, css: [path + '.css']}})).toThrow(
                'invalid browser asset path',
            );
        },
    );
});

describe('project files exposed by the static client', () => {
    let workspace: string;
    let root: AbsolutePath;

    beforeAll(async () => {
        workspace = await fs.mkdtemp(join(tmpdir(), 'cli-publication-'));
        root = resolve(workspace, 'site');
        const sibling = resolve(workspace, 'site-other');

        await fs.mkdir(join(root, 'docs'), {recursive: true});
        await fs.writeFile(join(root, 'docs', 'project 100%.css'), '');
        await fs.writeFile(join(root, 'docs', 'part #1.md'), '# One');
        await fs.mkdir(join(root, 'dir.css'));
        await fs.mkdir(join(root, 'dir.md'));
        await fs.mkdir(sibling);
        await fs.writeFile(join(sibling, 'private.css'), '');
        await fs.writeFile(join(sibling, 'private.md'), '# Private');
        await fs.symlink(sibling, join(root, 'linked'), 'junction');
    });

    afterAll(async () => {
        await fs.rm(workspace, {recursive: true, force: true});
    });

    it('does not require an output directory before a project with no styles is built', async () => {
        const styles = readProjectStyles(undefined);
        expect(styles).toEqual([]);

        const output = resolve(workspace, 'not-built');
        await expect(
            assertProjectStyleFiles(styles, output, fs, 'output'),
        ).resolves.toBeUndefined();
    });

    it('keeps the first occurrence of project styles and encodes each URL segment once', async () => {
        const path = 'docs/project 100%.css';
        expect(readProjectStyles([path, 'last.css', path])).toEqual([path, 'last.css']);
        expect(projectStylesheetHref(path)).toBe('docs/project%20100%25.css');

        await assertProjectStyleFiles([path], root, fs, 'input');
        await assertProjectStyleFiles([path], root, fs, 'output');
    });

    it.each([
        '../x.css',
        './x.css',
        '/x.css',
        'a//x.css',
        'a\\x.css',
        '_bundle/x.css',
        'x.js',
        'https://example.org/x.css',
        'a?x.css',
    ])('rejects non-project CSS (%s)', (path) => {
        expect(() => readProjectStyles(['valid.css', path])).toThrow(UnsupportedPageError);
    });

    it.each(['missing.css', 'dir.css', 'linked/private.css'])(
        'refuses a stylesheet that is not a regular file inside the publication (%s)',
        async (path) => {
            await expect(assertProjectStyleFiles([path], root, fs, 'output')).rejects.toThrow(
                `project stylesheet unavailable in output (${path})`,
            );
        },
    );

    it('links only the published Markdown file and preserves its directory', async () => {
        await expect(readPublishedMarkdownHref(root, fs, 'docs/part #1.md')).resolves.toBe(
            'docs/part%20%231.md',
        );
    });

    it.each([
        'missing.md',
        'docs/part #1.md/child.md',
        'dir.md',
        'linked/private.md',
        '../site-other/private.md',
        'docs/../docs/part #1.md',
        'docs\\part #1.md',
        'docs/project 100%.css',
    ])('omits missing or invalid Markdown companions (%s)', async (path) => {
        await expect(readPublishedMarkdownHref(root, fs, path)).resolves.toBeUndefined();
    });

    it('does not silently hide a companion on unexpected file system errors', async () => {
        const error = Object.assign(new Error('Permission denied'), {code: 'EACCES'});
        const files = {realpath: fs.realpath, stat: vi.fn().mockRejectedValue(error)};
        await expect(readPublishedMarkdownHref(root, files, 'docs/part #1.md')).rejects.toBe(error);
    });
});

describe('local search publication paths', () => {
    const search = {enabled: true, provider: 'local', link: '_search/en-US/index.html'};

    it('accepts both forms of the emitted page under a relative publication base', () => {
        const directory = '_search/en-US/';
        expect(readLocalSearchHref(search, 'en-US', '../../')).toBe(search.link);
        expect(readLocalSearchHref({...search, link: directory}, 'en-US')).toBe(directory);
    });

    it('does not claim disabled, incomplete or mismatched search routes', () => {
        expect(readLocalSearchHref(undefined, 'en-US')).toBeUndefined();
        expect(readLocalSearchHref({...search, enabled: false}, 'en-US')).toBeUndefined();
        expect(readLocalSearchHref({...search, provider: 'external'}, 'en-US')).toBeUndefined();
        expect(readLocalSearchHref(search, 'de')).toBeUndefined();
        expect(readLocalSearchHref({...search, link: '_search/../'}, '..')).toBeUndefined();
    });

    it.each(['https://example.org/docs/', 'http://localhost:3000/', '/help/'])(
        'supports an explicit publication root (%s)',
        (base) => {
            expect(readLocalSearchHref(search, 'en-US', base)).toBe(search.link);
        },
    );

    it.each([
        'https://example.org',
        'https://user:password@example.org/',
        'https:///',
        'https:/example.org/',
        'file:///docs/',
        '//example.org/',
        '/docs?lang=en/',
        '/docs#section/',
        'a\\b/',
    ])('rejects unsafe or ambiguous form bases (%s)', (base) => {
        expect(readLocalSearchHref(search, 'en-US', base)).toBeUndefined();
    });
});
