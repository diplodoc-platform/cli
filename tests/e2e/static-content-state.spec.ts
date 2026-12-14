import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {parse} from 'node-html-parser';
import {describe, expect, it} from 'vitest';

import {TestAdapter, getTestPaths} from '../fixtures';
import {readArticle} from '../fixtures/article';

function readState(html: string) {
    const page = parse(html);
    const script = page.querySelector('script#diplodoc-app-state');
    if (!script) {
        throw new Error('Shared client state not found');
    }

    const {queries} = JSON.parse(script.rawText)['application.queries'];
    const pageQuery = queries.find(
        ({queryKey}: {queryKey: string[]}) => queryKey[1] === 'cli-article',
    );
    return pageQuery.state.data.data;
}

describe('Static content state', () => {
    it('uses the rendered main HTML instead of duplicating it in state', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/bundles');
        const staticOutputPath = `${outputPath}-static-content`;

        await TestAdapter.testBuildPass(inputPath, staticOutputPath, {
            md2md: false,
            md2html: true,
            args: '--static-content',
        });

        const html = readFileSync(resolve(staticOutputPath, 'index.html'), 'utf8');
        const state = readState(html);

        const content = parse(html).querySelectorAll('article > [data-article-content]');
        expect(content).toHaveLength(1);
        expect(content[0].innerHTML).toContain('<p>Content</p>');
        expect(state.article).not.toHaveProperty('html');
        expect(state.article).not.toHaveProperty('headingHtml');
    });

    it('keeps HTML in state without static content', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/bundles');
        const dynamicOutputPath = `${outputPath}-dynamic-content`;

        await TestAdapter.testBuildPass(inputPath, dynamicOutputPath, {
            md2md: false,
            md2html: true,
        });

        const html = readFileSync(resolve(dynamicOutputPath, 'index.html'), 'utf8');
        expect(readState(html).article.html).toContain('<p>Content</p>');
        expect(readArticle(html).html).toContain('<p>Content</p>');
    });

    it('keeps structured data for a static leading page', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/static-leading');
        const staticOutputPath = `${outputPath}-static-leading`;

        await TestAdapter.testBuildPass(inputPath, staticOutputPath, {
            md2md: false,
            md2html: true,
            args: '--static-content',
        });

        const html = readFileSync(resolve(staticOutputPath, 'index.html'), 'utf8');
        const state = readState(html);

        expect(state.structuredPage).toMatchObject({
            kind: 'leading',
            data: {title: 'Leading page'},
        });
    });
});
