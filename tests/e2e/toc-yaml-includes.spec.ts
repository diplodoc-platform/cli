import {cpSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {load} from 'js-yaml';
import {parse} from 'node-html-parser';
import {describe, expect, it} from 'vitest';

import {TestAdapter, cleanupDirectory, getTestPaths} from '../fixtures';

const shared = getTestPaths('mocks/toc-yaml-includes/shared');

function expectNavigation(output: string, dir: string, expectedFile: string) {
    const expected = load(readFileSync(expectedFile, 'utf8'));
    const markdown = load(readFileSync(join(output, dir, 'toc.yaml'), 'utf8'));
    const script = readFileSync(join(output + '-html', dir, 'toc.js'), 'utf8');
    const prefix = 'window.__DATA__.data.toc = ';
    expect(script.startsWith(prefix)).toBe(true);
    const htmlToc = JSON.parse(script.trimEnd().slice(prefix.length, -1));

    expect(markdown).toHaveProperty('navigation', expected);
    expect(htmlToc.navigation).toEqual(expected);
}

function expectMenuLink(output: string, page: string, mount: string, label: string) {
    const document = parse(readFileSync(join(output, page), 'utf8'));
    const base = new URL(
        document.querySelector('base')?.getAttribute('href') ?? '',
        new URL(page, mount),
    );
    const link = document.querySelectorAll('a').find((anchor) => anchor.text.trim() === label);
    expect(new URL(link?.getAttribute('href') ?? '', base).href).toBe(
        mount + 'ru/help/?source=menu#start',
    );
}

describe('TOC navigation from YAML fragments', () => {
    it('renders the article when all items in a shared header are filtered out', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/toc-yaml-includes/conditional');
        await TestAdapter.testBuildPass(inputPath, outputPath, {md2md: false});

        const page = parse(readFileSync(join(outputPath, 'index.html'), 'utf8'));
        expect(page.querySelector('h1')?.text.trim()).toBe('Public article');
        expect(page.querySelector('a[href="private/"]')).toBeNull();
    });

    it('expands one header and footer with the presets of each TOC', async () => {
        await TestAdapter.testBuildPass(shared.inputPath, shared.outputPath, {
            args: '--static-content',
        });

        for (const [dir, name] of [
            ['ru', 'overview'],
            ['ru/guide', 'guide'],
        ]) {
            expectNavigation(
                shared.outputPath,
                dir,
                join(shared.inputPath, '../expected', name + '.yaml'),
            );
            expectMenuLink(
                shared.outputPath + '-html',
                dir + '/index.html',
                'https://example.org/docs/',
                name === 'guide' ? 'Guide' : 'Overview',
            );
        }
    });

    it('uses the same shared header in a separately built project with a local footer', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/toc-yaml-includes/second-project');
        const staged = outputPath + '-input';
        await cleanupDirectory(staged);
        try {
            cpSync(inputPath, staged, {recursive: true});
            cpSync(join(shared.inputPath, 'shared'), join(staged, 'shared'), {recursive: true});
            await TestAdapter.testBuildPass(staged, outputPath, {args: '--static-content'});
            expectNavigation(outputPath, '.', join(inputPath, '../expected.yaml'));
            expectMenuLink(
                outputPath + '-html',
                'index.html',
                'https://example.org/handbook/',
                'Handbook',
            );
        } finally {
            await cleanupDirectory(staged);
        }
    });

    it('expands fragments with templating disabled and keeps the original expressions', async () => {
        const output = shared.outputPath + '-no-template';
        await TestAdapter.testBuildPass(shared.inputPath, output, {args: '--no-template'});

        const expected = join(shared.inputPath, '../expected/no-template.yaml');
        for (const dir of ['ru', 'ru/guide']) {
            expectNavigation(output, dir, expected);
        }
    });

    it('reuses an approved translation of a nested header fragment', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/toc-yaml-includes/translation');
        await cleanupDirectory(outputPath);
        const args = [
            '-i',
            inputPath,
            '--source',
            'ru-RU',
            '--target',
            'en-US',
            '--cache-dir',
            join(outputPath, 'cache'),
        ];
        const seed = await TestAdapter.runner.runRaw(['translate', 'seed', ...args]);
        expect(seed.code, seed.stderr).toBe(0);
        expect(seed.stdout).toContain('seeded-files: 2');
        expect(seed.stdout).toContain('failed: 0');

        const translation = await TestAdapter.runner.runRaw([
            'translate',
            ...args,
            '-o',
            outputPath,
            '--provider',
            'openai',
            '--model',
            'test',
            '--api-base',
            'http://127.0.0.1:9/v1',
            '--auth',
            'dummy',
            '--dry-run',
        ]);
        expect(translation.code, translation.stderr).toBe(0);
        expect(load(readFileSync(join(outputPath, 'en/toc.yaml'), 'utf8'))).toMatchObject({
            navigation: {header: {leftItems: [{type: 'link', text: 'Overview', url: 'help/'}]}},
            items: [{name: 'Home', href: 'index.md'}],
        });
    });

    it.each([
        ['outside', /outside the project directory.*outside\.yaml/],
        ['missing', /ENOENT.*absent\.yaml/],
        [
            'cycle',
            /Circular !include: .*toc\.yaml -> .*header\.yaml -> .*items\.yaml -> .*header\.yaml/,
        ],
        ['directory', /Expected a file for !include: .*partials/],
        ['malformed', /unexpected end[^\n]*header\.yaml/i],
        ['wrong-header', /navigation\.header must be a YAML mapping/],
        ['wrong-footer', /navigation\.footer must be a YAML mapping/],
    ] as const)('reports the %s fragment error against the owning TOC', async (name, error) => {
        const {inputPath, outputPath} = getTestPaths('mocks/toc-yaml-includes/errors/' + name);
        const result = await TestAdapter.runner.runRaw(['-i', inputPath, '-o', outputPath]);
        expect(result.code).not.toBe(0);
        expect(result.stderr).toContain('Unable to resolve toc.yaml');
        expect(result.stderr).toMatch(error);
    });
});
