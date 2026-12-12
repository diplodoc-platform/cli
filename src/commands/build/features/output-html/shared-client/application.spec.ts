import type {CliPage} from './types';

import {describe, expect, it} from 'vitest';
import {parse} from 'parse5';
import {parse as parseHtml} from 'node-html-parser';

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

describe('CLI host document metadata', () => {
    it('transfers browser assets only through the SDK manifest', async () => {
        const pageData = page('en');
        pageData.document.manifest.bodyScripts.push({type: 'module', src: 'article.js'});
        const html = await renderCliPage(pageData);

        const payload = parseHtml(html).querySelector('script#diplodoc-app-state')?.rawText;
        if (!payload) throw new Error('Missing transferred application state');

        const state = JSON.parse(payload);
        expect(state['application.manifest']).toEqual(pageData.document.manifest);
        expect(state['cli.document']).toMatchObject({baseHref: './', lang: 'en'});
        expect(state['cli.document']).not.toHaveProperty('manifest');
    });

    it('drops title formatting without decoding literal tags a second time', () => {
        const html = '<!DOCTYPE html><title><samp>x</samp> &lt;T&gt; &amp;copy; | Docs</title>';
        expect(readCliDocumentHead(html).documentTitle).toBe('x <T> &copy; | Docs');
    });

    it('renders article metadata in the head of the static document', async () => {
        const pageData = page('en');
        const metadata = {
            title: 'Prepared article',
            robots: 'noindex',
            canonical: 'https://docs.example.com/article.html',
        };
        const html = await renderCliPage({
            ...pageData,
            document: {
                ...pageData.document,
                extraMeta: [{property: 'article:modified_time', content: '2026-11-12'}],
                extraLinks: [{rel: 'describedby', href: 'https://docs.example.com/llms.txt'}],
            },
            data: {...pageData.data, article: {...pageData.data.article, metadata}},
        });

        const head = html.slice(html.indexOf('<head'), html.indexOf('</head>'));
        expect(head).toContain('<title>Prepared article</title>');
        expect(head).toContain('<meta name="robots" content="noindex"');
        expect(head).toContain(
            '<link rel="canonical" href="https://docs.example.com/article.html"',
        );
        expect(head).toContain('<meta property="article:modified_time" content="2026-11-12"');
        expect(head).toContain('<link rel="describedby" href="https://docs.example.com/llms.txt"');
    });
});
