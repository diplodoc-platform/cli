import {win32} from 'node:path';
import {describe, expect, it, vi} from 'vitest';

import {resolvePageResources} from '../../../../../tests/fixtures/html';
import {setupRun} from '../../__tests__';
import {getClientAdapter} from '../../features/output-html/client-adapter/render';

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
