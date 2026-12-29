import type {EntryInfo, OutputFormat, Run} from '~/commands/build';
import type {SearchProvider} from './types';

import {join} from 'node:path';
import dedent from 'ts-dedent';

import {bounded, normalizePath} from '~/core/utils';
import {Template} from '~/core/template';
import {BUNDLE_FOLDER, THEME_ASSETS_PATH} from '~/constants';

import {getHooks, withHooks} from './hooks';
import {resolveSearchPageMeta} from './page-meta';
import {DefaultSearchProvider} from './provider';

// Template's <base> already resolves relative resources from the documentation root.
const rebase = (url: string) => join(BUNDLE_FOLDER, url);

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

        // Providers can forward their options to every article, but navigation belongs to the results page.
        const {showPageNavigation: _showPageNavigation, ...providerConfig} = this.run.config.search;
        this.provider = await getHooks(this)
            .Provider.for(type)
            .promise(this.provider, providerConfig);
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

    @bounded async page(lang: string) {
        const template = new Template(normalizePath(join('_search', lang, 'index.html')), lang);
        const config = this.run.config;
        const baseInterface = config.interface;
        const faviconSrc =
            (typeof baseInterface?.['favicon-src'] === 'string'
                ? baseInterface['favicon-src']
                : '') || '';

        const state = {
            lang,
            ...this.config(lang),
            ...(config.search.showPageNavigation && {
                showPageNavigation: true,
                navigation: this.pageNavigation(lang),
            }),
        };

        const {title, description} = resolveSearchPageMeta(this.run.config.search, lang);

        template.setTitle(title);
        template.setFaviconSrc(faviconSrc);
        template.addMeta({robots: 'noindex'});

        if (description) {
            template.addMeta({description});
        }

        this.run.manifest.search.css
            .filter((file: string) => template.isRTL === file.includes('.rtl.css'))
            .map(rebase)
            .map(template.addStyle);

        if (this.run.exists(join(this.run.output, THEME_ASSETS_PATH))) {
            template.addStyle(THEME_ASSETS_PATH);
        }

        this.run.manifest.search.js.map(rebase).map(template.addScript);

        template.addScript(template.escape(JSON.stringify(state)), {
            inline: true,
            position: 'state',
            attrs: {
                type: 'application/json',
                id: 'diplodoc-state',
            },
        });
        template.addScript(
            dedent`
                const data = document.querySelector('script#diplodoc-state');
                window.__DATA__ = {
                    search: JSON.parse((function ${template.unescape.toString()})(data.innerText)),
                }
            `,
            {
                inline: true,
                position: 'state',
            },
        );

        const resourcesLink = this.provider.resourcesLink?.(lang);

        if (resourcesLink) {
            template.addScript(resourcesLink, {position: 'state'});
        }

        await getHooks(this).Page.promise(template);

        return template.dump();
    }

    private pageNavigation(lang: string) {
        const {toc} = this.run;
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

        return logo || header ? {logo, header} : undefined;
    }
}
