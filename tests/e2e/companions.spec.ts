import {access, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {describe, expect, test} from 'vitest';
import {parse} from 'node-html-parser';
import {extractFrontMatter} from '@diplodoc/transform/frontmatter';

import {TestAdapter, cleanupDirectory, getTestPaths} from '../fixtures';
import {readArticle} from '../fixtures/article';

const PAGE_PATHS = ['index.md', 'nested/article.md', 'landing.yaml'];

describe('static Markdown companions', () => {
    test('renders md2md content without HTML resource metadata during one HTML build', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/companions');

        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: true,
            md2html: true,
            args: '--llms --base-href https://example.com/docs/ --allow-custom-resources',
        });

        for (const path of PAGE_PATHS) {
            const expected = await readFile(join(outputPath, path), 'utf8');
            const actual = await readFile(join(`${outputPath}-html`, path), 'utf8');

            if (path === 'index.md') {
                const [metadata, body] = extractFrontMatter(actual);
                const [sourceMetadata, sourceBody] = extractFrontMatter(expected);
                const {style, script, csp, ...contentMetadata} = sourceMetadata;

                expect(style).toContain('https://example.com/custom.css');
                expect(script).toContain('https://example.com/custom.js');
                expect(csp).toContainEqual({'connect-src': ['https://api.example.com']});
                expect(metadata).not.toHaveProperty('style');
                expect(metadata).not.toHaveProperty('script');
                expect(metadata).not.toHaveProperty('csp');
                expect(metadata).toEqual(contentMetadata);
                expect(body).toBe(sourceBody);
            } else {
                expect(actual).toBe(expected);
            }
        }

        await expect(access(join(`${outputPath}-html`, '_includes/shared.md'))).rejects.toThrow();

        const html = await readFile(join(`${outputPath}-html`, 'index.html'), 'utf8');
        expect(html).toContain('https://example.com/custom.css');
        expect(html).toContain('https://example.com/custom.js');
        expect(html).toContain('https://api.example.com');
        const document = parse(html);
        const alternate = document.querySelectorAll(
            'head link[rel="alternate"][type="text/markdown"]',
        );
        expect(alternate).toHaveLength(1);
        expect(alternate[0].attributes).toMatchObject({
            href: 'https://example.com/docs/index.md',
            title: 'Markdown version',
        });
        expect(
            document.querySelectorAll('link[href="https://example.com/custom.css"]'),
        ).toHaveLength(1);
        expect(
            document.querySelectorAll('script[src="https://example.com/custom.js"]'),
        ).toHaveLength(1);

        const nested = await readFile(join(`${outputPath}-html`, 'nested/article.html'), 'utf8');
        const article = readArticle(nested);
        expect(article.markdownHref).toBe('nested/article.md');
        expect(nested).toMatch(/<a\b[^>]*href="nested\/article\.md"/);

        const llms = await readFile(join(`${outputPath}-html`, 'llms.txt'), 'utf8');
        expect(llms).toContain('(https://example.com/docs/index.md)');
        expect(llms).toContain('(https://example.com/docs/nested/article.md)');
        expect(llms).toContain('(https://example.com/docs/landing.yaml)');
        expect(llms).not.toContain('.html)');

        const audience = await readFile(join(`${outputPath}-html`, 'audience.md'), 'utf8');
        expect(audience).toContain('Visible to a human reader.');
        expect(audience).not.toContain('Visible to an autonomous agent.');

        const fallback = await readFile(join(`${outputPath}-html`, 'fallback.md'), 'utf8');
        expect(fallback).toContain('Public page content.');
        expect(fallback).toContain('{% include [Agent secret](_includes/agent-secret.md) %}');
        expect(fallback).not.toContain('Agent-only fallback secret');
        expect(fallback).not.toContain('{% included (_includes/agent-secret.md) %}');

        const terms = await readFile(join(`${outputPath}-html`, 'terms.md'), 'utf8');
        expect(terms).toContain('Public term page content.');
        expect(terms).not.toContain('Agent-only multiline term definition.');
        expect(terms).not.toContain('[*agent-only]:');

        const recollected = await readFile(join(`${outputPath}-html`, 'recollected.md'), 'utf8');
        expect(recollected).toContain('Valid cached content without a live include directive.');

        const llmsFull = await readFile(join(`${outputPath}-html`, 'llms-full.txt'), 'utf8');
        expect(llmsFull).not.toContain('Agent-only fallback secret');
        expect(llmsFull).not.toContain('Agent-only multiline term definition.');
        expect(llmsFull).toContain('Valid cached content without a live include directive.');
    });

    test('keeps includes internal when mergeIncludes is disabled for the HTML build', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/companions-unmerged');
        await cleanupDirectory(outputPath);

        const report = await TestAdapter.build.run(inputPath, outputPath, ['-f', 'html']);
        expect(report.code).toBe(0);

        const companion = await readFile(join(outputPath, 'index.md'), 'utf8');
        expect(companion).toContain('Include stays internal to the companion.');
        await expect(access(join(outputPath, '_includes/shared.md'))).rejects.toThrow();
    });

    test('does not emit companions unless explicitly enabled', async () => {
        const {outputPath} = getTestPaths('mocks/companions-disabled');
        await cleanupDirectory(outputPath);

        const sourcePath = getTestPaths('mocks/companions').inputPath;
        const report = await TestAdapter.build.run(sourcePath, outputPath, [
            '-f',
            'html',
            '--no-ai-md-companions',
        ]);
        expect(report.code).toBe(0);

        for (const path of PAGE_PATHS) {
            await expect(access(join(outputPath, path))).rejects.toThrow();
        }
        await expect(access(join(outputPath, 'audience.md'))).rejects.toThrow();

        const html = await readFile(join(outputPath, 'index.html'), 'utf8');
        const article = readArticle(html);

        expect(html).not.toContain('type="text/markdown"');
        expect(article).not.toHaveProperty('markdownHref');
        expect(html).not.toMatch(/<a\b[^>]*href="index\.md"/);
    });
});
