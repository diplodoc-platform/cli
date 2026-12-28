import {join, win32} from 'node:path';
import {parse} from 'node-html-parser';
import {describe, expect, it, vi} from 'vitest';
import {when} from 'vitest-when';

import {normalizePath} from '~/core/utils';

import {resolvePageResources} from '../../../../../tests/fixtures/html';
import {setupRun} from '../../__tests__';
import {getClientAdapter} from '../../features/output-html/client-adapter/render';

import {ExternalSearchProvider} from './external';
import {getHooks} from './hooks';

async function renderPage(lang: string, baseHref?: string, withResources = true) {
    const provider = withResources ? 'local' : 'external';
    const run = setupRun({
        outputFormat: 'html',
        search: {enabled: true, provider},
        interface: {'favicon-src': '_assets/favicon.ico'},
        baseHref,
    });
    vi.mocked(run.exists).mockReturnValue(true);
    const service = run.search;
    getHooks(service).Render.tapPromise('Html', getClientAdapter(run).renderSearch);

    getHooks(service)
        .Provider.for(provider)
        .tap('Test', () => ({
            add: async () => {},
            release: async () => {},
            config: () => ({
                provider,
                link: `_search/${lang}/index.html`,
                api: withResources ? '_search/api.js' : '_search/external-api.js',
                endpoint: 'https://example.com/search',
            }),
            ...(withResources && {
                resourcesLink: (locale: string) => win32.join('_search', locale, 'resources.js'),
            }),
        }));
    getHooks(service).Page.tap('Test.BaseHref', (template) => {
        template.setBaseHref(baseHref);
    });
    await service.init();

    return service.page(lang);
}

describe('SearchService page navigation', () => {
    async function setupNavigation(files: Record<string, string>, showPageNavigation = true) {
        const run = setupRun({
            outputFormat: 'html',
            search: {enabled: true, provider: 'external', endpoint: '/query', showPageNavigation},
            template: {features: {conditions: true}},
        });
        for (const [file, content] of Object.entries(files)) {
            when(run.read)
                .calledWith(normalizePath(join(run.input, file)) as AbsolutePath)
                .thenResolve(content);
        }
        await run.toc.init(Object.keys(files).map(normalizePath));

        return run;
    }

    const root = 'navigation: {logo: {text: Root}}';

    it('uses the language TOC first and keeps page settings out of the provider and worker', async () => {
        const run = await setupNavigation({
            'toc.yaml': root,
            'en/toc.yaml': `navigation:
  logo: {text: Docs}
  header:
    leftItems:
      - {type: link, text: Guide, url: guide.html}
      - {type: link, text: Hidden, url: hidden.html, when: false}
    rightItems: [{type: search}]
  footer: {copyright: Example}
`,
        });
        vi.mocked(run.exists).mockReturnValue(false);
        const hooks = getHooks(run.search);
        hooks.Render.tapPromise('Html', getClientAdapter(run).renderSearch);
        hooks.Provider.for('external').tap('Test', (_provider, config) => {
            expect(config).toEqual({enabled: true, provider: 'external', endpoint: '/query'});
            return new ExternalSearchProvider(run);
        });
        await run.search.init();

        const link = {type: 'link', text: 'Guide', url: 'guide.html'};
        expect(run.search.getPageNavigation('en')).toEqual({
            logo: {text: 'Docs'},
            header: {leftItems: [link], rightItems: [{type: 'search'}]},
        });
        expect(run.search.getPageNavigation('fr')).toEqual({logo: {text: 'Root'}});

        const html = await run.search.page('en');
        const payload = parse(html).querySelector('script#diplodoc-app-state')?.rawText;
        if (!payload) throw new Error('Missing shared search state');
        const document = JSON.parse(payload)['cli.document'];
        expect(document.navigation).toMatchObject({
            logo: {text: 'Docs'},
            header: {leftItems: [link]},
        });
        expect(document.navigation).not.toHaveProperty('footer');
        expect(document.search).not.toHaveProperty('navigation');
        expect(document.search).not.toHaveProperty('showPageNavigation');
    });

    it.each([
        'visibility: agent\nnavigation: {logo: {text: Private}}',
        'title: No menu',
        'navigation: true',
        'navigation: {footer: {copyright: Example}}',
        `navigation:
  header:
    leftItems: [{type: link, text: Hidden, url: hidden.html, when: false}]
  footer: {copyright: Example}`,
    ])('does not fall back when the language TOC has no public header (%s)', async (toc) => {
        const run = await setupNavigation({'toc.yaml': root, 'en/toc.yaml': toc});
        expect(run.search.getPageNavigation('en')).toBeUndefined();
    });

    it('ignores a nested TOC when neither root exists', async () => {
        const run = await setupNavigation({'en/guide/toc.yaml': root});
        expect(run.search.getPageNavigation('en')).toBeUndefined();
    });

    it('passes a header without a logo to Client unchanged', async () => {
        const run = await setupNavigation({
            'toc.yaml': 'navigation: {header: {rightItems: [{type: search}, {type: controls}]}}',
        });
        expect(run.search.getPageNavigation('en')).toEqual({
            header: {rightItems: [{type: 'search'}, {type: 'controls'}]},
        });
    });

    it('does not look up a TOC when navigation is off', async () => {
        const run = await setupNavigation({'toc.yaml': root}, false);
        const isToc = vi.spyOn(run.toc, 'isToc');
        expect(run.search.getPageNavigation('en')).toBeUndefined();
        expect(isToc).not.toHaveBeenCalled();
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
            const html = await renderPage(lang, deployment.baseHref);
            const pageUrl = new URL(`_search/${lang}/index.html`, root);
            const {scripts, links} = resolvePageResources(html, pageUrl);

            expect(html).toContain(`src="_search/${lang}/resources.js"`);
            expect(scripts.map((url) => url.href)).toEqual([
                new URL(`_search/${lang}/resources.js`, root).href,
                new URL('_bundle/new-client/shared-client-browser.js', root).href,
            ]);
            expect(html).toContain(`dir="${lang === 'ar' ? 'rtl' : 'ltr'}"`);
            expect(links.map((url) => url.href).sort()).toEqual(
                [
                    new URL('_assets/favicon.ico', root).href,
                    new URL('_bundle/new-client/shared-client-main.css', root).href,
                    new URL('_assets/style/theme.css', root).href,
                ].sort(),
            );
        });
    }

    it('supports providers without a resources script', async () => {
        const html = await renderPage('en', undefined, false);
        const pageUrl = 'https://example.com/help/docs/_search/en/index.html';
        const {scripts} = resolvePageResources(html, pageUrl);

        expect(scripts.map((url) => url.href)).toEqual([
            'https://example.com/help/docs/_bundle/new-client/shared-client-browser.js',
        ]);
    });
});
