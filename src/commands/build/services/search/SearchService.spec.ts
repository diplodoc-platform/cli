import type {Run} from '~/commands/build';
import type {Toc} from '~/core/toc';

import {join} from 'node:path';
import {parse} from 'node-html-parser';
import {describe, expect, it} from 'vitest';

import {resolvePageResources} from '../../../../../tests/fixtures/html';

import {SearchService} from './SearchService';
import {getHooks} from './hooks';

type RootTocs = Record<string, Pick<Toc, 'navigation' | 'visibility'>>;

type PageOptions = {
    baseHref?: string;
    withResources?: boolean;
    showPageNavigation?: boolean;
    tocs?: RootTocs;
};

async function renderPage(lang: string, options: PageOptions = {}) {
    const {baseHref, withResources = true, showPageNavigation = false, tocs} = options;

    const service = new SearchService({
        config: {
            outputFormat: 'html',
            search: {enabled: true, provider: 'local', showPageNavigation},
            interface: {'favicon-src': '_assets/favicon.ico'},
        },
        toc: tocs && {
            isToc: (path: string) => Boolean(tocs[path]),
            for: (path: string) => tocs[path],
        },
        output: '/output',
        manifest: {
            search: {
                css: ['search.css', 'search.rtl.css'],
                js: ['vendor.js', 'search.js'],
            },
        },
        exists: () => true,
    } as unknown as Run);

    getHooks(service)
        .Provider.for('local')
        .tap('Test', () => ({
            add: async () => {},
            release: async () => {},
            config: () => ({enabled: true}),
            ...(withResources && {
                resourcesLink: (locale: string) => join('_search', locale, 'resources.js'),
            }),
        }));
    getHooks(service).Page.tap('Test.BaseHref', (template) => {
        template.setBaseHref(baseHref);
    });
    await service.init();

    return service.page(lang);
}

describe('SearchService results navigation', () => {
    const logo = {url: './'};
    const header = {leftItems: [{type: 'link', text: 'Guide', url: 'guide/'}]};
    const footer = {menuItems: []};

    async function pageState(options: PageOptions) {
        const html = await renderPage('en', options);
        const state = parse(html).querySelector('#diplodoc-state');

        return JSON.parse(state?.text ?? '');
    }

    it('does not require a TOC or emit navigation by default', async () => {
        const state = await pageState({});

        expect(state).not.toHaveProperty('showPageNavigation');
        expect(state).not.toHaveProperty('navigation');
    });

    it('prefers the language root and includes only its logo and header', async () => {
        const state = await pageState({
            showPageNavigation: true,
            tocs: {
                'toc.yaml': {navigation: {logo: {url: 'other/'}}},
                'en/toc.yaml': {navigation: {logo, header, footer}},
            },
        });

        expect(state.showPageNavigation).toBe(true);
        expect(state.navigation).toEqual({logo, header});
    });

    it.each([{logo}, {header}])('falls back to the project root for %j', async (navigation) => {
        const state = await pageState({
            showPageNavigation: true,
            tocs: {'toc.yaml': {navigation}},
        });

        expect(state.navigation).toEqual(navigation);
    });

    it.each<RootTocs>([
        {},
        {'en/toc.yaml': {}},
        {'en/toc.yaml': {navigation: true}},
        {'en/toc.yaml': {navigation: {footer}}},
        {'en/toc.yaml': {visibility: 'agent', navigation: {header}}},
    ])('omits unavailable or private navigation for %j', async (tocs) => {
        const state = await pageState({showPageNavigation: true, tocs});

        expect(state).not.toHaveProperty('navigation');
    });
});

describe('SearchService page resources', () => {
    const deployments = [
        {name: 'absolute base', baseHref: 'https://example.com/help/docs/'},
        {name: 'relative base under a prefix', baseHref: undefined},
        {
            name: 'relative base at the origin root',
            baseHref: undefined,
            root: 'https://example.com/',
        },
    ];

    for (const lang of ['en', 'ar']) {
        it.each(deployments)(`resolves resources with $name (${lang})`, async (deployment) => {
            const root = deployment.root || 'https://example.com/help/docs/';
            const html = await renderPage(lang, {baseHref: deployment.baseHref});
            const pageUrl = new URL(`_search/${lang}/index.html`, root);
            const {scripts, links} = resolvePageResources(html, pageUrl);

            expect(scripts.map((url) => url.href)).toEqual([
                new URL(`_search/${lang}/resources.js`, root).href,
                new URL('_bundle/vendor.js', root).href,
                new URL('_bundle/search.js', root).href,
            ]);
            expect(links.map((url) => url.href)).toEqual([
                new URL('_assets/favicon.ico', root).href,
                new URL(`_bundle/search${lang === 'ar' ? '.rtl' : ''}.css`, root).href,
                new URL('_assets/style/theme.css', root).href,
            ]);
        });
    }

    it('supports providers without a resources script', async () => {
        const html = await renderPage('en', {withResources: false});
        const pageUrl = 'https://example.com/help/docs/_search/en/index.html';
        const {scripts} = resolvePageResources(html, pageUrl);

        expect(scripts.map((url) => url.href)).toEqual([
            'https://example.com/help/docs/_bundle/vendor.js',
            'https://example.com/help/docs/_bundle/search.js',
        ]);
    });
});
