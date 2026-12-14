import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {afterAll, beforeAll, describe, expect, it, vi} from 'vitest';

import {readLocalSearchHref} from './local-search';
import {readPublishedMarkdownHref} from './markdown-companion';
import {assertProjectStyleFiles, projectStylesheetHref, readProjectStyles} from './project-styles';
import {UnsupportedPageError} from './unsupported-page';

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
