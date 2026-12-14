import type {Manifest} from '@diplodoc/client';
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
import {searchOptions} from './local-search';
import {readPublishedMarkdownHref} from './markdown-companion';
import {assertProjectStyleFiles, readProjectStyles} from './project-styles';
import {UnsupportedPageError} from './unsupported-page';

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

function applyPageScripts(manifest: Manifest, template: Template, worker?: unknown): Manifest {
    const headScripts = [...manifest.headScripts];
    const stateScripts: Manifest['bodyScripts'] = [];
    const trailing: Manifest['bodyScripts'] = [];

    for (const {position, inline, attrs, value, nonce} of template.getScripts()) {
        // Older search extensions register the worker as a state script as well.
        // Run it only in its worker context, never in the document.
        if (!inline && position === 'state' && value === worker) {
            continue;
        }

        const scripts = {leading: headScripts, state: stateScripts, trailing}[position];
        scripts.push({
            ...attrs,
            nonce,
            ...(inline
                ? {dangerouslySetInnerHTML: {__html: value.replace(/<\/script/gi, '<\\/script')}}
                : {src: value}),
        });
    }

    return {
        ...manifest,
        headScripts,
        bodyScripts: [...stateScripts, ...manifest.bodyScripts, ...trailing],
    };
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
        await assertProjectStyleFiles(styles, run.originalInput, run.fs, 'input');

        return styles;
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

    function pageManifest(
        template: Template,
        manifest: Manifest,
        resources?: string,
        {
            styles = [],
            pageConstructor,
            worker,
        }: {
            styles?: readonly string[];
            pageConstructor?: boolean;
            worker?: unknown;
        } = {},
    ): Manifest {
        const theme = run.exists(join(run.output, THEME_ASSETS_PATH)) ? [THEME_ASSETS_PATH] : [];

        return applyPageScripts(
            {
                ...manifest,
                styles: [
                    ...manifest.styles,
                    ...[...theme, ...styles].map((href) => ({rel: 'stylesheet', href})),
                ],
                headScripts: resources
                    ? [{src: resources}, ...manifest.headScripts]
                    : manifest.headScripts,
                bodyScripts: pageConstructor
                    ? [...manifest.bodyScripts, {src: pageConstructorScript, defer: true}]
                    : manifest.bodyScripts,
            },
            template,
            worker,
        );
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

    return {
        async articleStylesheets() {
            const {manifests} = await (runtime ??= loadRuntime(run));
            return manifests.article.styles.flatMap(({href}) => (href ? [href] : []));
        },

        async render(
            entry: EntryData,
            state: PageState,
            toc: Toc,
            outputPath: NormalizedPath,
            prepareHead: () => Promise<Template>,
            {singlePage = false, pdfPage = false}: {singlePage?: boolean; pdfPage?: boolean} = {},
        ): Promise<string> {
            const search = pdfPage
                ? undefined
                : searchOptions(state.search, state.lang, config.baseHref);
            if (!pdfPage && state.search?.enabled && !search) {
                throw new UnsupportedPageError(`Invalid search configuration for ${entry.path}`);
            }

            const resources = searchResources(search, state.lang);
            const template = await prepareHead();
            const {articleMetadata, ...head} = readCliDocumentHead(template);
            const projectStyles = await (projectStylePaths ??= loadProjectStyles());

            assertSupportedResources(
                entry.meta,
                entry.path,
                entry.info.meta,
                projectStyles,
                config.allowCustomResources,
            );

            const client = await (runtime ??= loadRuntime(run));
            const navigation = (!pdfPage && toc.navigation) || undefined;
            if (navigation && !client.isStandardNavigation(navigation)) {
                throw new UnsupportedPageError(`Invalid navigation in ${entry.path}`);
            }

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
            const pageConstructor = entry.meta.script?.includes(pageConstructorScript);
            const manifest = pageManifest(
                template,
                client.manifests[structuredPage?.kind ?? 'article'],
                resources,
                {
                    styles: articleStyles(entry, projectStyles, config.allowCustomResources),
                    pageConstructor,
                    worker: state.search?.provider === 'algolia' ? state.search.api : undefined,
                },
            );

            return client.renderStaticPage({
                nonce: template.getScriptNonce(),
                staticContent: config.staticContent,
                singlePage,
                source: {
                    ...articleSource(state, entry, toc, path, articleMetadata),
                    structuredPage,
                    markdownHref,
                },
                document: {
                    lang: state.lang,
                    baseHref: documentBaseHref(outputPath, config.baseHref),
                    ...head,
                    features: readCliHostFeatures(state, toc, config.neuroExpert),
                    pdfPage,
                    watchUrl: config.watch ? watchUrl(template.path) : undefined,
                    navigation,
                    ...(pageConstructor && {pageConstructor}),
                    search,
                    manifest,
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
            const resources = searchResources(search, lang);

            const {manifests, renderStaticPage} = await (runtime ??= loadRuntime(run));
            await getSearchHooks(run.search).Page.promise(template);
            const {contentSecurityPolicies, extraMeta, extraLinks, direction} = readCliDocumentHead(
                template,
                true,
            );
            return renderStaticPage({
                nonce: template.getScriptNonce(),
                document: {
                    lang,
                    direction,
                    baseHref: documentBaseHref(template.path, config.baseHref),
                    watchUrl: config.watch ? watchUrl(template.path) : undefined,
                    searchPage: true,
                    search,
                    contentSecurityPolicies,
                    extraMeta,
                    extraLinks,
                    manifest: pageManifest(template, manifests.article, resources),
                },
            });
        },

        async checkPublishedStyles() {
            const styles = await (projectStylePaths ??= loadProjectStyles());
            await assertProjectStyleFiles(styles, run.output, run.fs, 'output');
        },
    };
}
