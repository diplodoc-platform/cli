import type {Run} from '~/commands/build';

import {describe, expect, it} from 'vitest';
import {renderStaticPage} from '@diplodoc/client/static';
import {parse} from 'node-html-parser';

import {Template} from '~/core/template';
import {normalizePath} from '~/core/utils';

import {EntryService} from '../../../services/entry';

import {readCliDocumentHead} from './document-head';

describe('static document favicon', () => {
    async function renderIcons(projectIcon?: string, pageIcon?: string) {
        const config = {
            langs: ['en'],
            interface: projectIcon ? {'favicon-src': projectIcon} : {},
        };
        const entry = new EntryService({config} as Run);
        const path = normalizePath('en/guide.md');
        const html = '<p>Guide</p>';
        const state = await entry.state(path, {
            leading: false,
            title: 'Guide',
            html,
            headings: [],
            meta: pageIcon === undefined ? {} : {interface: {'favicon-src': pageIcon}},
        });
        const template = new Template(path, state.lang);

        entry.prepareHead(template, state, {id: 'book', path: normalizePath('en/toc.yaml')});
        const {articleMetadata, ...head} = readCliDocumentHead(template);
        const document = await renderStaticPage({
            source: {path: 'en/guide.html', html, metadata: articleMetadata},
            document: {
                ...head,
                lang: state.lang,
                baseHref: '../',
                manifest: {styles: [], headScripts: [], bodyScripts: [], preload: []},
            },
        });

        return parse(document)
            .querySelectorAll('head link[rel~="icon"]')
            .map((link) => link.attributes);
    }

    it('leaves icon discovery to the browser by default', async () => {
        expect(await renderIcons()).toEqual([]);
    });

    it('keeps the project icon relative to the publication root', async () => {
        const href = '_assets/brand.ico';

        expect(await renderIcons(href)).toEqual([{rel: 'icon', href, type: 'image/x-icon'}]);
    });

    it('replaces the project icon with the page icon exactly once', async () => {
        const href = '/guide.svg?v=2#logo';

        expect(await renderIcons('_assets/brand.ico', href)).toEqual([
            {rel: 'icon', href, type: 'image/svg+xml'},
        ]);
    });

    it('omits the project icon when the page explicitly clears favicon-src', async () => {
        expect(await renderIcons('_assets/brand.ico', '')).toEqual([]);
    });
});

describe('CLI host document metadata', () => {
    it('leaves title decoding to the static renderer', () => {
        const template = new Template('page.md' as NormalizedPath, 'en');
        template.setTitle('<samp>x</samp> &lt;T&gt; &amp;copy; | Docs');

        expect(readCliDocumentHead(template).articleMetadata.title).toBe(
            '<samp>x</samp> &lt;T&gt; &amp;copy; | Docs',
        );
    });

    it('passes public tag fields once for the reader to interpret', () => {
        const template = new Template('page.md' as NormalizedPath, 'en');
        template.addMeta({name: 'Robots', content: 'noindex', private: 'do not transfer'});
        template.addMeta({property: 'og:description', content: 'Guide'});
        template.addMeta({'http-equiv': 'last-modified', content: '2026-10-01'});
        template.addMeta({name: 'custom', content: 'one'});
        template.addMeta({name: 'custom', content: 'two'});
        template.addMeta({name: 'empty'});

        const {articleMetadata, extraMeta} = readCliDocumentHead(template);

        expect(articleMetadata).not.toHaveProperty('meta');
        expect(extraMeta).toEqual([
            {name: 'Robots', content: 'noindex'},
            {property: 'og:description', content: 'Guide'},
            {httpEquiv: 'last-modified', content: '2026-10-01'},
            {name: 'custom', content: 'one'},
            {name: 'custom', content: 'two'},
        ]);
    });

    it('passes both explicit and generated policies to the renderer exactly once', () => {
        const template = new Template('page.md' as NormalizedPath, 'en');
        const policy = "img-src 'self' https://images.example.com?size=4&format=webp;";
        template.addMeta({'http-equiv': 'Content-Security-Policy', content: policy});
        template.addCsp({'connect-src': ['http://localhost:3000']});

        const head = readCliDocumentHead(template);

        expect(head.contentSecurityPolicies).toEqual([policy, template.getHead().policy]);
        expect(head.extraMeta).toEqual([]);
    });
});
