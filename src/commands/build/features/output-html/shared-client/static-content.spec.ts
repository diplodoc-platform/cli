import type {CliPage} from './types';

import {parse} from 'node-html-parser';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {renderCliPage} from './server';
import {browserArticleCache} from './static-content';

function article(staticContent: boolean): CliPage {
    return {
        staticContent,
        document: {
            baseHref: './',
            lang: 'en',
            direction: 'ltr',
            manifest: {styles: [], preload: [], headScripts: [], bodyScripts: []},
        },
        data: {
            article: {
                id: 'guide/article.html',
                title: 'Prepared article',
                headingHtml: 'Prepared <strong>title</strong>',
                html: '<p>Article body</p>',
                headings: [],
                metadata: {title: 'Prepared article'},
            },
            navigation: {items: []},
        },
    };
}

function readPage(html: string) {
    const page = parse(html);
    const payload = page.querySelector('script#diplodoc-app-state')?.rawText;
    if (!payload) throw new Error('Missing transferred application state');

    const result = JSON.parse(payload)['application.queries'].queries[0].state.data;
    const restore = browserArticleCache().getDefaultOptions().hydrate?.deserializeData;
    if (!restore) throw new Error('Missing article deserializer');

    return {page, result, restore};
}

describe('Static CLI content', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('transfers no second copy and restores both heading and body from the same DOM node', async () => {
        const input = article(true);
        const html = await renderCliPage(input);
        const {page, result, restore} = readPage(html);
        vi.stubGlobal('document', page);

        expect(html.match(/Article body/g)).toHaveLength(1);
        expect(result.data.article).not.toHaveProperty('html');
        expect(result.data.article).not.toHaveProperty('headingHtml');
        expect(input.data?.article.html).toBe('<p>Article body</p>');

        const restored = restore(result);
        expect(restored.data.article.html).toBe(
            '<h1 class="dc-doc-page__title">Prepared <strong>title</strong></h1>\n<p>Article body</p>',
        );
        expect(restored.data.article).not.toHaveProperty('headingHtml');
        expect(restored.data.article.metadata).toEqual(input.data?.article.metadata);
    });

    it('does not hydrate a mismatched document', async () => {
        const {result, restore} = readPage(await renderCliPage(article(true)));
        vi.stubGlobal(
            'document',
            parse('<article><div data-article-content data-article-id="other"></div></article>'),
        );
        expect(() => restore(result)).toThrow('does not match');
    });

    it('retains the original data for ordinary pages and unrelated queries', async () => {
        const input = article(false);
        const {result, restore} = readPage(await renderCliPage(input));
        expect(result.data).toEqual(input.data);
        expect(restore(result)).toBe(result);
        expect(restore(null)).toBeNull();
    });
});
