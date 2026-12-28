import type {StaticResources} from '@diplodoc/client/static';
import type {Template} from '~/core/template';
import type {EntryData, Run} from '~/commands/build';
import type {Toc} from '~/core/toc';
import type {PageState} from '../../../services/entry/types';

import {join} from 'node:path';

import {shortLink} from '~/core/utils';
import {THEME_ASSETS_PATH} from '~/constants';

import {getHooks as getSearchHooks} from '../../../services/search';

import {
    articleSource,
    articleStyles,
    assertSupportedResources,
    documentBaseHref,
    watchUrl,
} from './adapter';
import {loadRuntime} from './runtime';
import {readCliDocumentHead} from './document-head';
import {readCliHostFeatures} from './host-features';
import {prepareLeadingPage} from './leading-page';
import {configureAlgoliaWorker, searchOptions} from './local-search';
import {readPublishedMarkdownHref} from './markdown-companion';
import {assertProjectStyleFiles, readProjectStyles} from './project-styles';
import {UnsupportedPageError} from './unsupported-page';

const scriptPositions = {leading: 'head', state: 'beforeClient', trailing: 'afterClient'} as const;
const pageConstructorScript = '_bundle/page-constructor-extension.js';

const renderers = new WeakMap<Run, ReturnType<typeof createClientAdapter>>();

export function getClientAdapter(run: Run) {
    let renderer = renderers.get(run);
    if (!renderer) {
        renderer = createClientAdapter(run);
        renderers.set(run, renderer);
    }

    return renderer;
}

function pageScripts(template: Template, worker?: unknown): StaticResources['scripts'] {
    // Some search extensions also register the worker as a document script.
    return template
        .getScripts()
        .filter(({position, inline, value}) => inline || position !== 'state' || value !== worker)
        .map(({position, inline, attrs, value, nonce}) => ({
            position: scriptPositions[position],
            attrs,
            nonce,
            ...(inline ? {text: value} : {src: value}),
        }));
}

export function createClientAdapter(run: Run) {
    const {config} = run;
    let runtime: ReturnType<typeof loadRuntime> | undefined;
    let projectStylePaths: ReturnType<typeof loadProjectStyles> | undefined;

    async function loadProjectStyles() {
        const resources = config.allowCustomResources ? config.resources : undefined;
        const styles = readProjectStyles(
            resources?.style?.filter((href) => !/^https?:\/\//iu.test(href)),
        );

        assertSupportedResources(
            resources,
            'project configuration',
            undefined,
            styles,
            config.allowCustomResources,
        );
        const files = await assertProjectStyleFiles(styles, run.originalInput, run.fs, 'input');

        return {styles, files};
    }

    function markdownCompanion(entry: EntryData, state: PageState) {
        if (
            entry.type !== 'md' ||
            !config.ai?.mdCompanions ||
            state.viewerInterface?.markdownActions === 'none' ||
            !run.toc.isEntry(entry.path)
        ) {
            return undefined;
        }

        return readPublishedMarkdownHref(run.output, run.fs, entry.path);
    }

    function addProjectScripts(template: Template, entry: EntryData) {
        if (!config.allowCustomResources) return;

        for (const script of entry.meta.script ?? []) {
            if (!script.startsWith('_bundle/')) {
                template.addScript(script);
            }
        }
    }

    function pageResources(
        template: Template,
        searchScript?: string,
        article?: {entry: EntryData; projectStyles: readonly string[]; worker?: unknown},
    ): StaticResources {
        const theme = join(run.output, THEME_ASSETS_PATH);
        const styles: string[] = run.exists(theme) ? [THEME_ASSETS_PATH] : [];

        if (article) {
            styles.push(
                ...articleStyles(article.entry, article.projectStyles, config.allowCustomResources),
            );
        }

        return {
            styles,
            searchScript,
            scripts: pageScripts(template, article?.worker),
            pageConstructorScript: article?.entry.meta.script?.includes(pageConstructorScript)
                ? pageConstructorScript
                : undefined,
        };
    }

    function searchResources(search: ReturnType<typeof searchOptions>, lang: string) {
        if (!search || search.provider === 'external' || search.provider === 'algolia') {
            return undefined;
        }
        const resources = run.search.getResourcesLink(lang);
        if (!resources) {
            throw new Error(`Missing local search resources for ${lang}`);
        }
        return resources;
    }

    function navigationOptions(
        client: Awaited<ReturnType<typeof loadRuntime>>,
        entry: EntryData,
        state: PageState,
        toc: Toc,
        pdfPage: boolean,
    ) {
        if (!client.supportsNavigation({pdfPage})) {
            return {};
        }

        const search = searchOptions(state.search, state.lang, config.baseHref);
        if (state.search?.enabled && !search) {
            throw new UnsupportedPageError(`Invalid search configuration for ${entry.path}`);
        }

        const navigation = toc.navigation || undefined;
        if (navigation && !client.isStandardNavigation(navigation)) {
            throw new UnsupportedPageError(`Invalid navigation in ${entry.path}`);
        }

        return {navigation, search, searchScript: searchResources(search, state.lang)};
    }

    return {
        async articleStylesheets() {
            const {articleStylesheets} = await (runtime ??= loadRuntime(run));
            return [...articleStylesheets];
        },

        async render(
            entry: EntryData,
            state: PageState,
            toc: Toc,
            outputPath: NormalizedPath,
            prepareHead: () => Promise<Template>,
            {singlePage = false, pdfPage = false}: {singlePage?: boolean; pdfPage?: boolean} = {},
        ): Promise<string> {
            const client = await (runtime ??= loadRuntime(run));
            const {navigation, search, searchScript} = navigationOptions(
                client,
                entry,
                state,
                toc,
                pdfPage,
            );

            const template = await prepareHead();
            if (config.analytics?.metrika?.length) {
                configureAlgoliaWorker(template, search);
            }

            const {articleMetadata, ...head} = readCliDocumentHead(template);
            const {styles: projectStyles} = await (projectStylePaths ??= loadProjectStyles());

            assertSupportedResources(
                entry.meta,
                entry.path,
                entry.info.meta,
                projectStyles,
                config.allowCustomResources,
            );

            const structuredPage =
                entry.type === 'yaml'
                    ? client.prepareStructuredPage(
                          prepareLeadingPage(entry.content.data, entry.meta.title),
                          {allowFullScreen: true},
                      )
                    : undefined;
            if (entry.type === 'yaml' && !structuredPage) {
                throw new UnsupportedPageError(`Invalid structured page ${entry.path}`);
            }

            addProjectScripts(template, entry);
            const markdownHref = await markdownCompanion(entry, state);
            const path = config.skipHtmlExtension ? shortLink(outputPath) : outputPath;
            const resources = pageResources(template, searchScript, {
                entry,
                projectStyles,
                worker: state.search?.provider === 'algolia' ? state.search.api : undefined,
            });

            const bylineConfig = singlePage || pdfPage ? undefined : config;

            return client.render({
                nonce: template.getScriptNonce(),
                staticContent: config.staticContent,
                singlePage,
                source: {
                    ...articleSource(state, entry, toc, path, articleMetadata, bylineConfig),
                    structuredPage,
                    markdownHref,
                },
                document: {
                    lang: state.lang,
                    langs: state.langs,
                    baseHref: documentBaseHref(outputPath, config.baseHref),
                    ...head,
                    features: readCliHostFeatures(state, toc, config.neuroExpert),
                    pdfPage,
                    watchUrl: config.watch ? watchUrl(template.path) : undefined,
                    navigation,
                    search,
                    resources,
                },
            });
        },

        async renderSearch(template: Template) {
            const {lang} = template;
            const search = searchOptions(run.search.config(lang), lang, config.baseHref);
            if (!search) {
                throw new UnsupportedPageError(
                    `Invalid configuration for search page ${template.path}`,
                );
            }
            const searchScript = searchResources(search, lang);
            const client = await (runtime ??= loadRuntime(run));
            const navigation = run.search.getPageNavigation(lang);
            if (navigation && !client.isStandardNavigation(navigation)) {
                throw new UnsupportedPageError(`Invalid navigation in ${template.path}`);
            }

            await getSearchHooks(run.search).Page.promise(template);
            if (config.analytics?.metrika?.length) {
                configureAlgoliaWorker(template, search);
            }

            const {contentSecurityPolicies, extraMeta, extraLinks, direction} =
                readCliDocumentHead(template);

            return client.render({
                nonce: template.getScriptNonce(),
                document: {
                    lang,
                    direction,
                    baseHref: documentBaseHref(template.path, config.baseHref),
                    watchUrl: config.watch ? watchUrl(template.path) : undefined,
                    searchPage: true,
                    navigation,
                    search,
                    contentSecurityPolicies,
                    extraMeta,
                    extraLinks,
                    resources: pageResources(template, searchScript),
                },
            });
        },

        async checkPublishedStyles() {
            const {styles, files} = await (projectStylePaths ??= loadProjectStyles());
            await assertProjectStyleFiles(styles, run.output, run.fs, 'output', files);
        },
    };
}
