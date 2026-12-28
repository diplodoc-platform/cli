import type {ExternalSearchOptions, SearchOptions} from '@diplodoc/client/standard';
import type {Template} from '~/core/template';

import {METRIKA_CSP_RULES} from '../../analytics/constants';

type SearchState = Record<string, unknown>;

function isPublicationBase(base: string) {
    if (!base.endsWith('/') || base.startsWith('//') || /[\\?#\s]/u.test(base)) {
        return false;
    }

    if (!/^[a-z][a-z0-9+.-]*:/iu.test(base)) {
        return true;
    }

    if (!/^https?:\/\/[^/]/iu.test(base) || !URL.canParse(base)) {
        return false;
    }

    const url = new URL(base);
    return !url.username && !url.password;
}

/** Result pages are local even when queries are sent to an HTTP provider. */
export function readLocalSearchHref(
    search: SearchState | undefined,
    lang: string,
    baseHref?: string,
): string | undefined {
    // The Algolia extension registers its own State hook. It omits enabled on
    // article pages, while SearchService sets it on the results page.
    const extension = search?.provider === 'algolia';
    if (!search || (search.enabled === undefined ? !extension : search.enabled !== true)) {
        return undefined;
    }

    const external = search.provider === 'external' && search.api === '_search/external-api.js';
    if (search.provider !== 'local' && !extension && !external) {
        return undefined;
    }

    // The form uses the publication base. The SDK checks the actual origin of
    // the worker and its script against the document when the page loads.
    if (baseHref && !isPublicationBase(baseHref)) {
        return undefined;
    }

    if (!/^[a-z0-9][a-z0-9_-]*$/iu.test(lang)) {
        return undefined;
    }

    const root = `_search/${lang}/`;
    const link = typeof search.link === 'string' ? search.link.replaceAll('\\', '/') : undefined;
    return link === root || link === `${root}index.html` ? link : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWorkerPath(path: string | undefined): path is string {
    if (!path?.endsWith('.js') || !/^[\w./-]+$/u.test(path)) {
        return false;
    }

    return path.split('/').every((part) => part && part !== '..');
}

function isPublicOptions(value: unknown): value is NonNullable<ExternalSearchOptions['options']> {
    return (
        isRecord(value) &&
        Object.values(value).every(
            (item) =>
                typeof item === 'string' || typeof item === 'boolean' || Number.isFinite(item),
        )
    );
}

function algoliaSettings(search: SearchState, worker: string | undefined) {
    const {appId, indexName, querySettings, searchApiKey} = search;
    if (
        !isWorkerPath(worker) ||
        typeof appId !== 'string' ||
        !appId ||
        typeof indexName !== 'string' ||
        !indexName
    ) {
        return undefined;
    }

    return {
        worker,
        appId,
        indexName,
        ...(typeof searchApiKey === 'string' && {searchApiKey}),
        ...(isRecord(querySettings) && {querySettings}),
    };
}

/** Transfer only the provider's browser configuration, never the full build settings. */
export function searchOptions(
    search: SearchState | undefined,
    lang: string,
    baseHref?: string,
): SearchOptions | undefined {
    const link = readLocalSearchHref(search, lang, baseHref);
    if (!link || !search) {
        return undefined;
    }

    const {tags, tolerance, confidence, endpoint, options} = search;
    const api = typeof search.api === 'string' ? search.api.replaceAll('\\', '/') : undefined;
    const common = {
        link,
        ...(Array.isArray(tags) && tags.length && tags.every((tag) => typeof tag === 'string')
            ? {tags}
            : {}),
    };

    if (search.provider === 'algolia') {
        const settings = algoliaSettings(search, api);
        return settings && {...common, provider: 'algolia', ...settings};
    }

    const worker = '_search/worker.js';
    if (search.provider === 'external') {
        if (typeof endpoint !== 'string' || !endpoint.trim()) {
            return undefined;
        }
        if (options !== undefined && !isPublicOptions(options)) {
            return undefined;
        }

        return {
            ...common,
            worker,
            provider: 'external',
            api: '_search/external-api.js',
            lang,
            endpoint,
            options,
        };
    }

    if (api !== '_search/api.js') {
        return undefined;
    }

    return {
        ...common,
        worker,
        api,
        ...(typeof tolerance === 'number' && {tolerance}),
        ...(typeof confidence === 'string' && {confidence}),
    };
}

// Algolia runs its same-origin API as a worker. Metrika adds a child-src
// directive that otherwise also applies to workers. Keep project policies intact.
export function configureAlgoliaWorker(
    template: Pick<Template, 'getCspSources' | 'addCsp'>,
    search?: SearchOptions,
) {
    if (search?.provider !== 'algolia' || template.getCspSources('worker-src')) return;

    const children = template.getCspSources('child-src');
    const metrika = METRIKA_CSP_RULES['child-src'];
    if (
        !children ||
        children.length !== metrika.length ||
        !metrika.every((s) => children.includes(s))
    ) {
        return;
    }

    template.addCsp({'worker-src': ["'self'"]});
}
