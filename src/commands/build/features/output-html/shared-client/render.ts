import type {EntryData, Run} from '~/commands/build';
import type {Toc} from '~/core/toc';
import type {PageState} from '../../../services/entry/types';
import type * as SharedServer from './server';
import type {CliPage} from './types';

import {join} from 'node:path';
import pmap from 'p-map';

import {ASSETS_FOLDER} from '~/constants';

import {
    adaptCliArticle,
    articleStyles,
    assertSupportedResources,
    documentBaseHref,
} from './adapter';
import {createCliManifest} from './assets';
import {cliDocumentDirection} from './direction';
import {readCliDocumentHead} from './legacy-csp';
import {readLocalSearchHref} from './local-search';
import {readPublishedMarkdownHref} from './markdown-companion';
import {assertProjectStyleFiles, readProjectStyles} from './project-styles';
import {UnsupportedPageError} from './unsupported-page';

const browserManifest = 'shared-client-manifest.json';

function hasAnalytics(analytics: PageState['analytics']): boolean {
    return Object.values(analytics ?? {}).some((value) =>
        Array.isArray(value) ? value.length > 0 : Boolean(value),
    );
}

function requiresLegacy(
    config: Run['config'],
    state: PageState,
    toc: Toc,
    localSearchHref: string | undefined,
) {
    return (
        // This mode promises a single copy of the article recovered from the main element.
        // The current SDK transfers HTML in its query cache as well as rendering the article.
        config.staticContent ||
        config.watch ||
        config.singlePage ||
        config.skipHtmlExtension ||
        toc.navigation ||
        toc.label ||
        state.data.pdfLink ||
        state.data.pdfIconConfig ||
        state.feedback?.url ||
        state.neuroExpert ||
        state.data.meta.neuroExpert ||
        (!config.neuroExpert?.disabled && config.neuroExpert?.projectId) ||
        hasAnalytics(state.analytics) ||
        (state.search?.enabled && !localSearchHref)
    );
}

export function createSharedClientRenderer(run: Run) {
    const {config} = run;
    let runtime: ReturnType<typeof loadRuntime> | undefined;
    let projectStylePaths: ReturnType<typeof loadProjectStyles> | undefined;
    let hasSharedPages = false;

    async function loadRuntime() {
        const renderer = require(join(__dirname, 'shared-client-server.js')) as typeof SharedServer;
        const chunks = await run.fs.readFile(join(ASSETS_FOLDER, browserManifest), 'utf8');
        const manifest: Parameters<typeof createCliManifest>[0] = JSON.parse(chunks);

        return {
            ...renderer,
            manifests: {
                article: createCliManifest(manifest),
                leading: createCliManifest(manifest, 'leading'),
                constructor: createCliManifest(manifest, 'constructor'),
            },
        };
    }

    async function loadProjectStyles() {
        const resources = config.allowCustomResources ? config.resources : undefined;
        const styles = readProjectStyles(resources?.style);

        assertSupportedResources(resources, 'project configuration', undefined, styles);
        await assertProjectStyleFiles(styles, run.originalInput, run.fs, 'input');

        return styles;
    }

    return {
        async render(
            entry: EntryData,
            state: PageState,
            toc: Toc,
            outputPath: NormalizedPath,
            legacyHtml: string,
        ): Promise<string | undefined> {
            const localSearchHref = readLocalSearchHref(state.search, state.lang, config.baseHref);
            if (requiresLegacy(config, state, toc, localSearchHref)) {
                return undefined;
            }

            try {
                const projectStyles = await (projectStylePaths ??= loadProjectStyles());
                const baseHref = documentBaseHref(outputPath, config.baseHref);
                const {prepareStructuredPage, renderCliPage, manifests} = await (runtime ??=
                    loadRuntime());
                const structuredPage =
                    entry.type === 'yaml' ? prepareStructuredPage(entry.content.data) : undefined;
                if (entry.type === 'yaml' && !structuredPage) {
                    return undefined;
                }

                const {contentSecurityPolicies, documentTitle, extraMeta, extraLinks} =
                    readCliDocumentHead(legacyHtml);
                const sharedPage = adaptCliArticle(entry, toc, {
                    outputPath,
                    structuredPage,
                    documentTitle,
                    projectStyles,
                    showToc: config.interface?.toc,
                    galleryEnabled: config.interface?.gallery,
                });
                const markdownHref =
                    entry.type === 'md' &&
                    config.ai?.mdCompanions &&
                    state.viewerInterface?.markdownActions !== 'none' &&
                    run.toc.isEntry(entry.path)
                        ? await readPublishedMarkdownHref(run.output, run.fs, entry.path)
                        : undefined;
                const manifest = manifests[structuredPage?.kind ?? 'article'];
                const page: CliPage = {
                    data: {
                        ...sharedPage,
                        article: {
                            ...sharedPage.article,
                            ...(markdownHref && {markdownHref}),
                        },
                    },
                    document: {
                        localSearchHref,
                        lang: state.lang,
                        direction: cliDocumentDirection(state.lang),
                        baseHref,
                        contentSecurityPolicies,
                        extraMeta,
                        extraLinks,
                        manifest: {
                            ...manifest,
                            styles: [
                                ...manifest.styles,
                                ...articleStyles(entry, projectStyles).map((href) => ({
                                    rel: 'stylesheet',
                                    href,
                                })),
                            ],
                        },
                    },
                };
                return await renderCliPage(page);
            } catch (error) {
                if (!(error instanceof UnsupportedPageError)) {
                    throw error;
                }
                return undefined;
            }
        },

        markSharedPage() {
            hasSharedPages = true;
        },

        async copyAssets() {
            if (!hasSharedPages) {
                return;
            }
            const styles = await (projectStylePaths ??= loadProjectStyles());
            await assertProjectStyleFiles(styles, run.output, run.fs, 'output');

            const files = await run.glob('shared-client-*', {cwd: ASSETS_FOLDER});
            await pmap(
                files.filter((file) => file !== browserManifest),
                (file) =>
                    run.copy(join(ASSETS_FOLDER, file), join(run.bundlePath, 'new-client', file)),
                {concurrency: 30},
            );
        },
    };
}
