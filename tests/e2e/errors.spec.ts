import type {Report} from '../fixtures/runner';

import {describe, expect, it} from 'vitest';

import {TestAdapter, getTestPaths} from '../fixtures';

type TestResult = {
    md: Report;
    html: Report;
};

function test(path: string, expect: Function, additionalArgs: string[] = []) {
    it(path, async () => {
        const {inputPath, outputPath} = getTestPaths(path);

        const md = await TestAdapter.build.run(inputPath, outputPath, [
            '-j2',
            '-f',
            'md',
            ...additionalArgs,
        ]);
        const html = await TestAdapter.build.run(inputPath, outputPath + '-html', [
            '-j2',
            '-f',
            'html',
            ...additionalArgs,
        ]);
        return expect({md, html});
    });
}

describe('Errors', () => {
    test('mocks/errors/unreachable-link', ({html}: TestResult) => {
        expectErrors(html, [
            'ERR index.md: 1: YFM003 / unreachable-link Link is unreachable [Context: "Unreachable link: "exists.html"; Reason: File is not declared in toc; Line: 1"]',
            'ERR index.md: 2: YFM003 / unreachable-link Link is unreachable [Context: "Unreachable link: "missed.html"; Reason: File is not declared in toc; Line: 2"]',
        ]);
    });

    it('reports missing local images in the HTML build', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/errors/missing-images');
        const html = await TestAdapter.build.run(inputPath, outputPath, ['-f', 'html']);

        expect(html.code).toBe(1);
        expect(html.errors.sort()).toEqual([
            'ERR _includes/images.md:4: Image file not found: ../_images/test.png',
            'ERR pages/test.md:3: Image file not found: ../_images/test.jpg',
            'ERR pages/test.md:5: Image file not found: ../_images/test.svg',
        ]);
    });

    test('mocks/errors/object-validation', ({html}: TestResult) => {
        expectErrors(html, [
            'ERR Invalid toc structure in toc.yaml -> toc.yaml at items[1].name: found [object Object] value',
            'ERR Invalid toc structure in toc.yaml -> toc.yaml at items[2].href: found [object Object] value',
            'ERR Invalid toc structure in toc.yaml -> toc.yaml at items[3].items[0].name: found [object Object] value',
            'ERR Invalid toc structure in toc.yaml -> toc.yaml at items[4].title: found [object Object] value',
            'ERR Invalid toc structure in toc.yaml -> toc.yaml at items[5].label: found [object Object] value',
            'ERR Invalid toc structure in toc.yaml -> toc.yaml at items[6].navigation: found [object Object] value',
        ]);
    });

    test(
        'mocks/errors/invalid-toc-root-array',
        ({md, html}: TestResult) => {
            expectErrors(md, [
                'ERR Invalid TOC format in ru/toc.yaml: root value must be an object, got array. Wrap items into an object with the items field.',
            ]);
            expectErrors(html, [
                'ERR Invalid TOC format in ru/toc.yaml: root value must be an object, got array. Wrap items into an object with the items field.',
            ]);
        },
        ['-j1'],
    );

    test('mocks/errors/invalid-toc-root-array', ({md, html}: TestResult) => {
        expectErrors(md, [
            'ERR Invalid TOC format in ru/toc.yaml: root value must be an object, got array. Wrap items into an object with the items field.',
        ]);
        expectErrors(html, [
            'ERR Invalid TOC format in ru/toc.yaml: root value must be an object, got array. Wrap items into an object with the items field.',
        ]);
    });

    test(
        'mocks/errors/max-asset-size',
        ({md, html}: TestResult) => {
            expectErrors(md, [
                'ERR YFM013 _images/large-image.png: YFM013 / File asset limit exceeded: 3057 (limit is 2048)',
            ]);
            expectErrors(html, [
                'ERR YFM013 _images/large-image.png: YFM013 / File asset limit exceeded: 3057 (limit is 2048)',
            ]);
        },
        ['--max-asset-size', '2K'],
    );

    test('mocks/errors/invalid-frontmatter', ({md, html}: TestResult) => {
        expectErrors(md, [
            'ERR index.md: 2: YFM017 / invalid front matter format [Reason: "duplicated mapping key"; Line: 2; Key: "title"]',
        ]);
        expectErrors(html, [
            'ERR index.md: 2: YFM017 / invalid front matter format [Reason: "duplicated mapping key"; Line: 2; Key: "title"]',
        ]);
    });

    test('mocks/errors/invalid-visibility', ({md, html}: TestResult) => {
        expectErrors(md, [
            'ERR index.md: 3: YFM023 / invalid-visibility-audience Visibility audience is missing or invalid [Expected: :::visibility human or :::visibility agent] [Context: ":::visibility robots"]',
        ]);
        expectErrors(html, [
            'ERR index.md: 3: YFM023 / invalid-visibility-audience Visibility audience is missing or invalid [Expected: :::visibility human or :::visibility agent] [Context: ":::visibility robots"]',
        ]);
    });

    test('mocks/errors/lint-loglevel', ({md, html}: TestResult) => {
        expect(md.errors).toEqual([]);
        expect(md.warns).toEqual([]);
        expectErrors(html, [
            'ERR index.md: 5: MD010 / no-hard-tabs Hard tabs [Column: 1]',
            'ERR index.md: 1: MD018 / no-missing-space-atx No space after hash on atx style heading [Context: "#Heading without a space after..."]',
        ]);
    });

    test('mocks/errors/independent-anchor-rules', ({html}: TestResult) => {
        expectWarnings(html, [
            'WARN index.md: 3: YFM024 / empty-custom-heading-anchor Custom shorthand heading anchor is empty [Specify a nonempty ID, for example {#section-id}; an empty ID falls back to an automatic anchor] [Context: "## Empty heading ID {# broken}"]',
            'WARN index.md: 5: YFM025 / missing-local-anchor Local link anchor is missing in the target document [Context: "index.html#does-not-exist"]',
        ]);
        expect(html.code).toBe(0);
        expect(html.errors).toEqual([]);
    });

    test('mocks/errors/anchor-validation', ({html}: TestResult) => {
        expectWarnings(html, [
            'WARN index.md: 1: YFM025 / missing-local-anchor Local link anchor is missing in the target document [Context: "architecture.html#over-plutonium09128129387192837"]',
            'WARN index.md: 4: YFM025 / missing-local-anchor Local link anchor is missing in the target document [Context: "architecture.html#missing-automatic"]',
            'WARN index.md: 7: YFM025 / missing-local-anchor Local link anchor is missing in the target document [Context: "index.html#missing-local"]',
            'WARN index.md: 10: YFM025 / missing-local-anchor Local link anchor is missing in the target document [Context: "architecture.html#missing-autotitle"]',
            'WARN index.md: 12: YFM025 / missing-local-anchor Local link anchor is missing in the target document [Context: "architecture.html#missing-from-include"]',
        ]);

        expect(html.code).toBe(0);
        expect(html.warns.filter((warning) => warning.includes('YFM025'))).toHaveLength(5);
        expect(html.errors).toEqual([]);
        expect(html.warns.filter((warning) => warning.includes('YFM010'))).toEqual([]);
        expect(html.errors.filter((error) => error.includes('YFM003'))).toEqual([]);
    });

    it('fails on missing local anchor warnings when strict mode is enabled', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/errors/anchor-validation');
        const html = await TestAdapter.build.run(inputPath, outputPath + '-strict', [
            '-j2',
            '-f',
            'html',
            '--strict',
        ]);

        expect(html.code).toBe(1);
        expect(html.warns.filter((warning) => warning.includes('YFM025'))).toHaveLength(5);
        expect(html.errors).toEqual([]);
    });

    it('accepts browser fragment directives in strict HTML builds', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/errors/text-fragments');
        const html = await TestAdapter.build.run(inputPath, outputPath, [
            '-j2',
            '-f',
            'html',
            '--strict',
        ]);

        expect(html.code).toBe(0);
        expect(html.warns).toEqual([]);
        expect(html.errors).toEqual([]);
    });

    it('translate extract with filtered links', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/errors/extract-filtered-link');

        const result = await TestAdapter.extract.run(inputPath, outputPath, [
            '--source',
            'ru-RU',
            '--target',
            'es-ES',
            '--filter',
        ]);

        expect(result.code).toEqual(1);

        expect(result.errors).toEqual([
            "ERR File index.md contains link to filtered.md, which was filtered from toc.yaml or it's not been included initially",
            "ERR File index.md contains link to filtered2.md, which was filtered from toc.yaml or it's not been included initially",
            "ERR File index.md contains link to filtered2.md, which was filtered from toc.yaml or it's not been included initially",
            "ERR File index.md contains link to filtered3.md, which was filtered from toc.yaml or it's not been included initially",
        ]);
    });
});

describe('Include chain errors', () => {
    test('mocks/errors/unreachable-link-in-include', ({html}: TestResult) => {
        expectErrors(html, [
            'ERR index.md: 5: YFM003 / unreachable-link Link is unreachable [Context: "index.md:5 → _includes/chapter.md:1 ↛ _includes/nonexistent.html; Reason: File is not declared in toc"]',
        ]);
    });

    test('mocks/errors/unreachable-link-in-nested-include', ({html}: TestResult) => {
        expectErrors(html, [
            'ERR index.md: 3: YFM003 / unreachable-link Link is unreachable [Context: "index.md:3 → _includes/chapter.md:3 → _includes/details.md:1 ↛ _includes/nonexistent.html; Reason: File is not declared in toc"]',
        ]);
    });

    test('mocks/errors/valid-link-in-include', ({html}: TestResult) => {
        const yfm003 = html.errors.filter((e: string) => e.includes('YFM003'));
        expect(yfm003).toEqual([]);
    });
});

describe('Warnings', () => {
    test('mocks/warning/unreachable-autotitle', ({html}: TestResult) => {
        expectWarnings(html, [
            'WARN index.md: 1: YFM025 / missing-local-anchor Local link anchor is missing in the target document [Context: "link.html#unknown_yfm010"]',
        ]);
        expect(html.warns.filter((warning) => warning.includes('YFM010'))).toEqual([]);
    });
});

function expectErrors(report: Report, errors: string[]) {
    expect(report.code).toEqual(1);

    for (const error of errors) {
        expect(report.errors).toContain(error);
    }
}

function expectWarnings(report: Report, warnings: string[]) {
    expect(report.warns.length).toEqual(warnings.length);

    for (const warn of warnings) {
        expect(report.warns).toContain(warn);
    }
}
