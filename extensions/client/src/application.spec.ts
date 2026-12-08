import type {CliPage} from './types';

import {describe, expect, it} from 'vitest';
import {parse} from 'parse5';

import {readCliDocumentHead} from './legacy-csp';
import {renderCliPage} from './server';

function page(lang: string): CliPage {
    return {
        document: {
            baseHref: './',
            lang,
            direction: lang === 'ar' ? 'rtl' : 'ltr',
            manifest: {styles: [], preload: [], headScripts: [], bodyScripts: []},
        },
        data: {
            article: {
                id: `${lang}/article.html`,
                title: 'Prepared article',
                html: '<h1>Prepared article</h1><h2 id="section">Section</h2>',
                headings: [{id: 'section', text: 'Section', href: '#section', level: 2}],
                metadata: {title: 'Prepared article'},
            },
            navigation: {
                items: [{id: 'article', text: 'Prepared article', href: 'article.html'}],
            },
        },
    };
}

describe('CLI host interface language', () => {
    it.each([
        {lang: 'ru', toc: 'Документация', miniToc: 'Навигация по статье'},
        {lang: 'en', toc: 'Documentation', miniToc: 'Article navigation'},
    ])('renders both actual navigation landmarks in $lang', async ({lang, toc, miniToc}) => {
        const html = await renderCliPage(page(lang));

        expect(html).toContain(`<nav aria-label="${toc}"`);
        expect(html).toContain(`<nav aria-label="${miniToc}"`);
        expect(parse(html).childNodes.find((node) => node.nodeName === 'html')).toMatchObject({
            attrs: expect.arrayContaining([{name: 'lang', value: lang}]),
        });
    });

    it('keeps the existing English UI fallback separate from document language and RTL', async () => {
        const html = await renderCliPage(page('ar'));

        expect(parse(html).childNodes.find((node) => node.nodeName === 'html')).toMatchObject({
            attrs: expect.arrayContaining([
                {name: 'lang', value: 'ar'},
                {name: 'dir', value: 'rtl'},
            ]),
        });
        expect(html).toContain('<nav aria-label="Documentation"');
        expect(html).toContain('<nav aria-label="Article navigation"');
    });
});

describe('CLI host content security policy', () => {
    it('emits every policy before the base and head resources without changing its value', async () => {
        const pageData = page('en');
        const policies = [
            "default-src 'self';  font-src 'self';",
            "img-src 'self' https://images.example.com?size=4&format=webp;",
        ];
        const html = await renderCliPage({
            ...pageData,
            document: {
                ...pageData.document,
                contentSecurityPolicies: policies,
                manifest: {
                    ...pageData.document.manifest,
                    styles: [{rel: 'stylesheet', href: 'main.css'}],
                },
            },
        });

        expect(readCliDocumentHead(html).contentSecurityPolicies).toEqual(policies);
        const policy = html.lastIndexOf('http-equiv="Content-Security-Policy"');
        expect(policy).toBeGreaterThan(0);
        expect(policy).toBeLessThan(html.indexOf('<base'));
        expect(policy).toBeLessThan(html.indexOf('href="main.css"'));
    });
});
