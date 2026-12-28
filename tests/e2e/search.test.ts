import {mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'node-html-parser';
import {describe, expect, it, onTestFinished} from 'vitest';

import {TestAdapter, compareDirectories, getTestPaths} from '../fixtures';
import {hasNoIndex} from '../fixtures/article';

describe('Local search', () => {
    it('internal', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/search');

        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: false,
            md2html: true,
            args: '-j2 --search --interface-toc',
        });

        const searchDir = join(outputPath, '_search', 'en');
        const resource = (await readdir(searchDir)).find((file) => file.endsWith('-resources.js'));
        expect(resource).toBeDefined();

        for (const dir of [outputPath, searchDir]) {
            const html = await readFile(join(dir, 'index.html'), 'utf8');
            const scripts = [...html.matchAll(/<script[^>]+src="([^"]+-resources\.js)"/g)];

            expect(scripts.map((match) => match[1])).toEqual([`_search/en/${resource}`]);
        }

        await compareDirectories(outputPath);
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
            const homeUrl = `${directory}/index.html`;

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
  logo: {text: Docs}
  header:
    leftItems:
      - {type: link, text: Home, url: '${homeUrl}'}
      - {type: link, text: Hidden, url: './hidden.html', when: false}
    rightItems:
      - {type: search}
  footer: {copyright: Example}
`,
            );

            await TestAdapter.testBuildPass(input, output, {md2md: false, args: '-j2'});
            const html = await readFile(join(output, '_search/en/index.html'), 'utf8');
            const page = parse(html);
            const payload = page.querySelector('script#diplodoc-app-state')?.rawText;
            if (!payload) throw new Error('Missing shared search state');
            const state = JSON.parse(payload)['cli.document'];

            expect(state.searchPage).toBe(true);
            expect(state.search).not.toHaveProperty('showPageNavigation');
            expect(state.search).not.toHaveProperty('navigation');
            expect(page.querySelectorAll('form[role="search"]')).toHaveLength(1);
            const menu = page.querySelector('[data-site-navigation]');
            if (enabled) {
                expect(state.navigation.logo.text).toBe('Docs');
                expect(state.navigation.header.leftItems).toEqual([
                    {type: 'link', text: 'Home', url: homeUrl},
                ]);
                expect(state.navigation).not.toHaveProperty('footer');
                expect(menu?.querySelector('[data-site-logo]')?.getAttribute('href')).toBe('./');
                expect(menu?.querySelector(`a[href="${homeUrl}"]`)?.text).toBe('Home');
            } else {
                expect(state).not.toHaveProperty('navigation');
                expect(menu).toBeNull();
            }
        },
    );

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
            const payload =
                suffix === '-resources.js'
                    ? script.match(/(?:^|\n)window\.__DATA__\.search\.resources = (.+);$/u)?.[1]
                    : script.match(/^self\.registry=(.+?);?$/u)?.[1];
            if (!payload) throw new Error('Missing search data in ' + file);
            return JSON.parse(payload);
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

        expect(hasNoIndex(index)).toBe(false);
        expect(hasNoIndex(publicPage)).toBe(false);
        expect(hasNoIndex(hidden)).toBe(true);
        expect(hasNoIndex(section)).toBe(true);
        expect(hasNoIndex(nested)).toBe(true);
        expect(hasNoIndex(indexed)).toBe(false);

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
