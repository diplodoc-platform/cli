import type {EntryInfo, OutputFormat, Run} from '~/commands/build';
import type {SearchProvider} from './types';

import {join} from 'node:path';

import {bounded, normalizePath} from '~/core/utils';
import {Template} from '~/core/template';

import {getHooks, withHooks} from './hooks';
import {DefaultSearchProvider} from './provider';

export type SearchServiceConfig = {
    outputFormat: `${OutputFormat}`;
    search: {
        enabled: boolean;
        provider: string;
    } & Hash<unknown>;
};

@withHooks
export class SearchService implements SearchProvider<RelativePath> {
    readonly name = 'Search';

    readonly run: Run;

    readonly logger: Run['logger'];

    private provider: SearchProvider;

    get enabled() {
        return this.run.config.outputFormat === 'html' && this.run.config.search.enabled !== false;
    }

    get connected() {
        const isDefault = this.provider instanceof DefaultSearchProvider;

        return this.enabled && !isDefault;
    }

    constructor(run: Run) {
        this.run = run;
        this.logger = run.logger;
        this.provider = new DefaultSearchProvider();
    }

    async init() {
        const enabled = this.run.config.search.enabled;
        const type = this.run.config.search.provider;
        if (!type || !enabled) {
            return;
        }

        const hook = getHooks(this).Provider.get(type);

        if (!hook) {
            this.logger.warn(`Search provider for '${type}' is not registered.`);
            return;
        }

        // Providers can forward their options to every article and the search worker.
        const {showPageNavigation: _showPageNavigation, ...providerConfig} = this.run.config.search;
        this.provider = await hook.promise(this.provider, providerConfig);
    }

    @bounded config(lang: string) {
        if (!this.enabled) {
            return undefined;
        }

        return {
            enabled: this.enabled,
            ...this.provider.config(lang),
        };
    }

    @bounded async add(path: RelativePath, lang: string, info: EntryInfo) {
        if (!this.enabled) {
            return;
        }

        const file = normalizePath(path);

        await this.provider.add(file, lang, info);
    }

    @bounded async release() {
        if (!this.enabled) {
            return;
        }

        await this.provider.release();
    }

    getResourcesLink(lang: string) {
        const link = this.provider.resourcesLink?.(lang);

        return link ? normalizePath(link) : link;
    }

    /** Read the results page header from the resolved root TOC for this language. */
    getPageNavigation(lang: string) {
        const {config, toc} = this.run;
        if (!config.search.showPageNavigation) {
            return undefined;
        }

        const path = [normalizePath(join(lang, 'toc.yaml')), normalizePath('toc.yaml')].find(
            toc.isToc,
        );
        if (!path) {
            return undefined;
        }

        const {navigation, visibility} = toc.for(path);
        if (visibility === 'agent' || !navigation || typeof navigation !== 'object') {
            return undefined;
        }

        const {logo, header} = navigation;
        // A footer can keep the TOC navigation alive after conditions remove every header item.
        if (!logo && !header?.leftItems?.length && !header?.rightItems?.length) {
            return undefined;
        }

        return {logo, header};
    }

    @bounded async page(lang: string) {
        const template = new Template(normalizePath(join('_search', lang, 'index.html')), lang);
        const config = this.run.config;
        const baseInterface = config.interface;
        const faviconSrc =
            (typeof baseInterface?.['favicon-src'] === 'string'
                ? baseInterface['favicon-src']
                : '') || '';

        const title = lang === 'ru' ? 'Поиск' : 'Search';

        template.setTitle(title);
        template.setFaviconSrc(faviconSrc);
        template.addMeta({name: 'robots', content: 'noindex'});

        template.setCspDisabled(Boolean(config.disableCsp));
        const rendered = await getHooks(this).Render.promise(template);
        if (rendered === undefined) {
            throw new Error(`No HTML renderer registered for search page ${template.path}`);
        }

        return rendered;
    }
}
