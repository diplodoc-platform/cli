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
    adaptCliArticle,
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

    function withSearch(manifest: Manifest, resources?: string): Manifest {
        return resources
            ? {...manifest, headScripts: [{src: resources}, ...manifest.headScripts]}
            : manifest;
    }

    async function prepareArticle(
        entry: EntryData,
        state: PageState,
        toc: Toc,
        outputPath: NormalizedPath,
        pdfPage: boolean,
        {articleMetadata, documentTitle}: ReturnType<typeof readCliDocumentHead>,
    ) {
        const projectStyles = await (projectStylePaths ??= loadProjectStyles());
        const baseHref = documentBaseHref(outputPath, config.baseHref);
        const {prepareStructuredPage, renderStaticPage, manifests, isStandardNavigation} =
            await (runtime ??= loadRuntime(run));

        const navigation = (!pdfPage && toc.navigation) || undefined;
        if (navigation && !isStandardNavigation(navigation)) {
            throw new UnsupportedPageError(`Invalid navigation in ${entry.path}`);
        }

        const structuredPage =
            entry.type === 'yaml'
                ? prepareStructuredPage(prepareLeadingPage(entry.content.data, entry.meta.title), {
                      allowFullScreen: true,
                  })
                : undefined;
        if (entry.type === 'yaml' && !structuredPage) {
            throw new UnsupportedPageError(`Invalid structured page ${entry.path}`);
        }

        const data = adaptCliArticle({...entry, meta: {...entry.meta, ...articleMetadata}}, toc, {
            documentTitle,
            outputPath: config.skipHtmlExtension ? shortLink(outputPath) : outputPath,
            headings: state.data.headings,
            allowCustomResources: config.allowCustomResources,
            structuredPage,
            projectStyles,
            showToc: pdfPage ? false : config.interface?.toc,
            galleryEnabled: config.interface?.gallery,
        });
        const manifest = manifests[structuredPage?.kind ?? 'article'];
        const styles = [
            ...manifest.styles,
            ...(run.exists(join(run.output, THEME_ASSETS_PATH))
                ? [{rel: 'stylesheet', href: THEME_ASSETS_PATH}]
                : []),
            ...articleStyles(entry, projectStyles, config.allowCustomResources).map((href) => ({
                rel: 'stylesheet',
                href,
            })),
        ];

        const pageConstructor = entry.meta.script?.includes(pageConstructorScript);
        const bodyScripts = pageConstructor
            ? [...manifest.bodyScripts, {src: pageConstructorScript, defer: true}]
            : manifest.bodyScripts;

        return {
            data,
            navigation:
                navigation && structuredPage?.kind === 'constructor' && structuredPage.fullScreen
                    ? {header: navigation.header, logo: navigation.logo}
                    : navigation,
            baseHref,
            pageConstructor,
            manifest: {...manifest, styles, bodyScripts},
            renderStaticPage,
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
            const head = readCliDocumentHead(template);
            const {data, manifest, navigation, baseHref, pageConstructor, renderStaticPage} =
                await prepareArticle(entry, state, toc, outputPath, pdfPage, head);

            const features = pdfPage
                ? undefined
                : readCliHostFeatures(state, toc, singlePage, config.neuroExpert);
            if (config.allowCustomResources) {
                for (const script of entry.meta.script ?? []) {
                    if (!script.startsWith('_bundle/')) {
                        template.addScript(script);
                    }
                }
            }

            const markdownHref =
                entry.type === 'md' &&
                config.ai?.mdCompanions &&
                state.viewerInterface?.markdownActions !== 'none' &&
                run.toc.isEntry(entry.path)
                    ? await readPublishedMarkdownHref(run.output, run.fs, entry.path)
                    : undefined;

            return renderStaticPage({
                nonce: template.getScriptNonce(),
                staticContent: config.staticContent,
                data: {
                    ...data,
                    article: {
                        ...data.article,
                        ...(markdownHref && {markdownHref}),
                    },
                },
                document: {
                    lang: state.lang,
                    baseHref,
                    contentSecurityPolicies: head.contentSecurityPolicies,
                    extraMeta: head.extraMeta,
                    extraLinks: head.extraLinks,
                    direction: head.direction,
                    features,
                    pdfPage,
                    watchUrl: config.watch ? watchUrl(template.path) : undefined,
                    navigation,
                    ...(pageConstructor && {pageConstructor}),
                    search,
                    manifest: applyPageScripts(
                        withSearch(manifest, resources),
                        template,
                        state.search?.provider === 'algolia' ? state.search.api : undefined,
                    ),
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
            const manifest = withSearch(manifests.article, resources);
            const styles = [...manifest.styles];
            if (run.exists(join(run.output, THEME_ASSETS_PATH))) {
                styles.push({rel: 'stylesheet', href: THEME_ASSETS_PATH});
            }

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
                    manifest: applyPageScripts({...manifest, styles}, template),
                },
            });
        },

        async checkPublishedStyles() {
            const styles = await (projectStylePaths ??= loadProjectStyles());
            await assertProjectStyleFiles(styles, run.output, run.fs, 'output');
        },
    };
}
