import {describe, expect, it, vi} from 'vitest';

import {configureAlgoliaWorker, searchOptions} from './local-search';

const external = {
    enabled: true,
    provider: 'external',
    link: '_search/en/index.html',
    api: '_search/external-api.js',
    endpoint: 'query',
    options: {version: 'v1', public: false, number: 42},
    tags: ['api'],
};

describe('shared client search configuration', () => {
    it.each([undefined, true])(
        'uses the Algolia worker with public settings only (enabled=%s)',
        (enabled) => {
            const search = {
                enabled,
                provider: 'algolia',
                link: '_search/en/index.html',
                api: '_search/algolia.js',
                appId: 'DEMO',
                indexName: 'docs-en',
                apiKey: 'private-test-value',
                index: true,
                indexSettings: {replicas: ['private-replica']},
                searchApiKey: 'public-test-value',
                querySettings: {filters: 'published', facetFilters: ['public']},
                tags: ['api'],
            };

            expect(searchOptions(search, 'en')).toEqual({
                provider: 'algolia',
                link: search.link,
                worker: search.api,
                appId: search.appId,
                indexName: search.indexName,
                searchApiKey: search.searchApiKey,
                querySettings: search.querySettings,
                tags: ['api'],
            });
            expect(searchOptions({...search, enabled: false}, 'en')).toBeUndefined();
            expect(searchOptions({...search, api: '../worker.js'}, 'en')).toBeUndefined();
            expect(searchOptions({...search, api: '//example.test/api.js'}, 'en')).toBeUndefined();
        },
    );

    it('transfers only public HTTP options and does not require an index', () => {
        const search = {...external, secret: 'private', tolerance: 42, lang: 'other'};

        expect(searchOptions(search, 'en', '../../')).toEqual({
            provider: 'external',
            link: external.link,
            worker: '_search/worker.js',
            api: external.api,
            endpoint: external.endpoint,
            lang: 'en',
            options: external.options,
            tags: ['api'],
        });
    });

    it('supports a directory result link and an endpoint without extra options', () => {
        const search = {...external, link: '_search/en/', endpoint: '/query', options: undefined};
        expect(searchOptions(search, 'en')).toMatchObject({
            provider: 'external',
            link: '_search/en/',
            endpoint: '/query',
        });
    });

    it.each([
        {enabled: false},
        {provider: 'custom'},
        {link: '_search/ru/'},
        {api: '_search/api.js'},
        {api: 'https://other.example.test/api.js'},
        {endpoint: ''},
        {options: {nested: {secret: 1}}},
        {options: ['value']},
    ])('declines incomplete or unsupported providers (%o)', (override) => {
        expect(searchOptions({...external, ...override}, 'en')).toBeUndefined();
    });

    it('keeps the existing local index options separate from HTTP settings', () => {
        const search = {
            ...external,
            provider: 'local',
            api: '_search/api.js',
            tolerance: 0,
            confidence: 'sparsed',
        };
        expect(searchOptions(search, 'en')).toEqual({
            link: external.link,
            worker: '_search/worker.js',
            api: '_search/api.js',
            tags: ['api'],
            tolerance: 0,
            confidence: 'sparsed',
        });
    });
});

describe('Algolia worker CSP', () => {
    const search = searchOptions(
        {
            provider: 'algolia',
            appId: 'DEMO',
            indexName: 'docs-en',
            api: '_search/api.js',
            link: '_search/en/index.html',
        },
        'en',
    );
    const metrics = ['blob:', 'https://mc.yandex.ru'];

    function page(policy: Record<string, string[]>) {
        return {getCspSources: (name: string) => policy[name], addCsp: vi.fn()};
    }

    it('allows the publication worker when Metrika supplied child-src', () => {
        const template = page({'child-src': metrics});
        configureAlgoliaWorker(template, search);
        expect(template.addCsp).toHaveBeenCalledWith({'worker-src': ["'self'"]});
    });

    it.each([
        {},
        {'worker-src': ["'none'"], 'child-src': metrics},
        {'worker-src': ['blob:'], 'child-src': metrics},
        {'child-src': ["'none'"]},
        {'child-src': ["'none'", ...metrics]},
    ] as Record<string, string[]>[])('preserves project restrictions %j', (policy) => {
        const template = page(policy);
        configureAlgoliaWorker(template, search);
        expect(template.addCsp).not.toHaveBeenCalled();
    });

    it('does not add workers for a document without Algolia', () => {
        const template = page({'child-src': metrics});
        configureAlgoliaWorker(template);
        expect(template.addCsp).not.toHaveBeenCalled();
    });
});
