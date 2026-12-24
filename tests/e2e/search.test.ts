import {mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, expect, it, onTestFinished} from 'vitest';

import {TestAdapter, compareDirectories, getTestPaths} from '../fixtures';

describe('Local search', () => {
    it('internal', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/search');

        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: false,
            md2html: true,
            args: '-j2 --search --interface-toc',
        });
        await compareDirectories(outputPath);
    });

    it('emits a flat list of indexed groups in resolved TOC order, without labeled headings', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/search-groups');
        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: false,
            md2html: true,
            args: '-j2',
        });

        const dir = join(outputPath, '_search', 'en');
        const files = await readdir(dir);
        const resource = async (suffix: string) => {
            const file = files.find((name) => name.endsWith(suffix));
            if (!file) {
                throw new Error('Missing ' + suffix);
            }
            const script = await readFile(join(dir, file), 'utf8');
            return JSON.parse(script.slice(script.indexOf('=') + 1).replace(/;$/, ''));
        };
        const {groups} = await resource('-resources.js');
        expect(groups).toEqual([
            {value: expect.any(String), title: 'Disk'},
            {value: expect.any(String), title: 'Disk API'},
            {value: expect.any(String), title: 'Mail support'},
            {value: expect.any(String), title: 'Updates'},
        ]);
        const registry = await resource('-registry.js');
        expect(registry['index.html']).not.toHaveProperty('searchGroup');
        expect(registry['hidden.html']).toBeUndefined();
        expect(registry['disk/first.html'].searchGroup).toBe(groups[0].value);
        expect(registry['disk/last.html'].searchGroup).toBe(groups[0].value);
        expect(registry['disk/api.html'].searchGroup).toBe(groups[1].value);
        expect(registry['support/article.html'].searchGroup).toBe(groups[2].value);
        expect(registry['faq/article.html'].searchGroup).toBe(groups[2].value);
        expect(registry['news/news.html'].searchGroup).toBe(groups[3].value);
    });

    it.each([
        {directory: 'en', enabled: true},
        {directory: '.', enabled: true},
        {directory: 'en', enabled: false},
    ])(
        'includes resolved root navigation only when requested ($directory, enabled=$enabled)',
        async ({directory, enabled}) => {
            const root = await realpath(await mkdtemp(join(tmpdir(), 'search-navigation-')));
            onTestFinished(() => rm(root, {recursive: true, force: true}));
            const input = join(root, 'input');
            const output = join(root, 'output');
            const docs = join(input, directory);

            await mkdir(docs, {recursive: true});
            await writeFile(
                join(input, '.yfm'),
                `langs: [en]\nsearch:\n  provider: local\n  showPageNavigation: ${enabled}\n`,
            );
            await writeFile(join(docs, 'index.md'), '# Home\n\nSearchable content.\n');
            await writeFile(
                join(docs, 'toc.yaml'),
                `href: index.md
navigation:
  logo: {url: './'}
  header:
    leftItems:
      - {type: link, text: Home, url: './'}
      - {type: link, text: Hidden, url: './', when: false}
  footer: {copyright: Example}
`,
            );

            await TestAdapter.testBuildPass(input, output, {md2md: false, args: '-j2'});
            const html = await readFile(join(output, '_search/en/index.html'), 'utf8');
            const state = JSON.parse(
                /id="diplodoc-state"[^>]*>(.*?)<\/script>/s.exec(html)?.[1] || '',
            );

            if (enabled) {
                expect(state.showPageNavigation).toBe(true);
                expect(state.navigation).toEqual({
                    logo: {url: './'},
                    header: {leftItems: [{type: 'link', text: 'Home', url: './'}]},
                });
            } else {
                expect(state).not.toHaveProperty('showPageNavigation');
                expect(state).not.toHaveProperty('navigation');
            }
        },
    );

    it('excludes hidden pages with search.hiddenPolicy', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/search-hidden-policy');

        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: false,
            md2html: true,
            args: '',
        });

        const read = (file: string) => readFile(join(outputPath, file), 'utf8');
        const [index, publicPage, hidden, section, nested, indexed] = await Promise.all([
            read('index.html'),
            read('public.html'),
            read('hidden.html'),
            read('section.html'),
            read('nested.html'),
            read('indexed.html'),
        ]);

        expect(index).not.toContain('"noIndex":true');
        expect(publicPage).not.toContain('"noIndex":true');
        expect(hidden).toContain('"noIndex":true');
        expect(section).toContain('"noIndex":true');
        expect(nested).toContain('"noIndex":true');
        expect(indexed).not.toContain('"noIndex":true');

        const searchDir = join(outputPath, '_search', 'en');
        const registry = (await readdir(searchDir)).find((file) => file.includes('registry'));

        expect(registry).toBeDefined();

        const registryContent = await read(join('_search', 'en', registry as string));

        expect(registryContent).toContain('Public content');
        expect(registryContent).toContain('Indexed content');
        expect(registryContent).not.toContain('Hidden content');
        expect(registryContent).not.toContain('Section content');
        expect(registryContent).not.toContain('Nested content');
    });
});
