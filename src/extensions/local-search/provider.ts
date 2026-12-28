import type {WorkerConfig} from '@diplodoc/search-extension';
import type {BuildRun, EntryInfo, SearchProvider} from '@diplodoc/cli';

import {Indexer, langs} from '@diplodoc/search-extension';
import {extname, join, posix} from 'node:path';
import {createHash} from 'node:crypto';

import {shortLink} from '@diplodoc/cli/lib/utils';

import {collectSearchGroups} from './groups';

export type ProviderConfig = Pick<WorkerConfig, 'tolerance' | 'confidence'> & {
    enabled: boolean;
};

export class LocalSearchProvider implements SearchProvider {
    private run: BuildRun;

    private _config: ProviderConfig;

    private indexer: Indexer;

    private scope?: ReturnType<typeof collectSearchGroups>;

    private outputDir: string;

    private apiLink: string;

    private nocache: string;

    constructor(run: BuildRun, config: ProviderConfig) {
        this.run = run;
        this._config = config;
        this.indexer = new Indexer();

        this.outputDir = '_search';
        this.apiLink = posix.join(this.outputDir, 'api.js');
        this.nocache = String(Math.round(global.performance.timeOrigin));
    }

    async add(path: string, lang: string, info: EntryInfo) {
        if (!info.html) {
            return;
        }

        const skipHtmlExtension = this.run.config.skipHtmlExtension;

        const url = path.replace(extname(path), '') + '.html';
        const prettyUrl = skipHtmlExtension ? shortLink(url) : url;

        this.scope ??= collectSearchGroups(this.run.toc.tocs);
        const searchGroup = this.scope.pages.get(path);

        this.indexer.add(lang, prettyUrl, searchGroup ? {...info, searchGroup} : info);
    }

    async release() {
        await this.run.copy(
            join(this.run.assetsPath, 'search-extension', 'api.js'),
            join(this.run.output, this.apiLink),
        );

        await this.run.copy(
            join(this.run.assetsPath, 'search-extension', 'worker.js'),
            join(this.run.output, this.outputDir, 'worker.js'),
        );

        for (const lang of this.indexer.langs) {
            const {index, registry} = await this.indexer.release(lang);

            const indexHash = hash(index as string);
            const registryHash = hash(registry as string);
            const indexLink = this.indexLink(lang, indexHash);
            const registryLink = this.registryLink(lang, registryHash);
            const languageLink = this.languageLink(lang);
            const resourcesLink = this.resourcesLink(lang);
            const pageLink = this.pageLink(lang);

            await this.run.write(join(this.run.output, indexLink), index as string, true);
            await this.run.write(join(this.run.output, registryLink), registry as string, true);
            await this.run.write(
                join(this.run.output, resourcesLink),
                this.resources(lang, indexLink, registryLink, languageLink),
                true,
            );
            await this.run.write(
                join(this.run.output, pageLink),
                await this.run.search.page(lang),
                true,
            );

            if (languageLink) {
                await this.run.copy(
                    join(this.run.assetsPath, 'search-extension', 'langs', lang + '.js'),
                    join(this.run.output, languageLink),
                );
            }
        }
    }

    config(
        lang: string,
        includeTags = true,
    ): ProviderConfig & {api: string; provider: 'local'; link: string; tags: string[]} {
        const skipHtmlExtension = this.run.config.skipHtmlExtension;

        const link = this.pageLink(lang);
        const prettyLink = skipHtmlExtension ? shortLink(link) : link;
        const tags = includeTags ? this.indexer.getTags(lang) : [];

        return {
            ...this._config,
            api: this.apiLink,
            provider: 'local',
            link: prettyLink,
            tags,
        };
    }

    resourcesLink(lang: string) {
        return posix.join(this.outputDir, lang, `${this.nocache}-resources.js`);
    }

    private resources(lang: string, indexLink: string, registryLink: string, languageLink: string) {
        // Header pages share the same resource script as the results page.
        const ids = this.scope?.groups.length ? this.indexer.getGroupIds(lang) : undefined;
        const groups = this.scope?.groups.filter(({value}) => ids?.has(value));

        const resources = {
            groups: groups?.length ? groups : undefined,
            index: indexLink,
            registry: registryLink,
            language: languageLink || undefined,
        };

        return `window.__DATA__ = window.__DATA__ || {};
window.__DATA__.search = window.__DATA__.search || {};
window.__DATA__.search.resources = ${JSON.stringify(resources)};`;
    }

    private indexLink(lang: string, hash: string) {
        return posix.join(this.outputDir, lang, `${hash}-index.js`);
    }

    private registryLink(lang: string, hash: string) {
        return posix.join(this.outputDir, lang, `${hash}-registry.js`);
    }

    private languageLink(lang: string) {
        if (!langs[lang]) {
            return '';
        }

        return posix.join(this.outputDir, lang, `language.js`);
    }

    private pageLink(lang: string) {
        return posix.join(this.outputDir, lang, 'index.html');
    }
}

function hash(content: string) {
    const hash = createHash('sha256');

    hash.update(content);

    return hash.digest('hex').slice(0, 12);
}
