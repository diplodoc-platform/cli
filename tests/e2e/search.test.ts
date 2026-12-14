import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';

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
