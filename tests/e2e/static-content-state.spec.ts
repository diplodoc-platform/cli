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
    return pageQuery.state.data;
}

describe('Static content state', () => {
    it.each(['', '--static-content'])(
        'hydrates from the rendered article without duplicating HTML in state (args="%s")',
        async (args) => {
            const {inputPath, outputPath} = getTestPaths('mocks/bundles');
            const target = args ? `${outputPath}-static-content` : `${outputPath}-default`;

            await TestAdapter.testBuildPass(inputPath, target, {
                md2md: false,
                md2html: true,
                args,
            });

            const html = readFileSync(resolve(target, 'index.html'), 'utf8');
            const state = readState(html);

            expect(state.staticContent).toBe(true);
            expect(state.data.article).not.toHaveProperty('html');
            expect(state.data.article).not.toHaveProperty('headingHtml');
            expect(readArticle(html).html).toContain('<p>Content</p>');
        },
    );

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

        expect(state.data.structuredPage).toMatchObject({
            kind: 'leading',
            data: {title: 'Leading page'},
        });
    });
});
