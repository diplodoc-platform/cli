import type {prepareStructuredPage} from '@diplodoc/client-next/ui';
import type {CliPage} from './types';

import {cp, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {getBuildHooks, getEntryHooks} from '@diplodoc/cli';

import {
    adaptCliArticle,
    articleStyles,
    assertSupportedResources,
    documentBaseHref,
} from './adapter';
import {createCliManifest} from './assets';
import {cliDocumentDirection} from './direction';
import {readCliDocumentHead} from './legacy-csp';
import {assertProjectStyleFiles, readProjectStyles} from './project-styles';
import {readLocalSearchHref} from './local-search';
import {readPublishedMarkdownHref} from './markdown-companion';

interface Renderer {
    prepareStructuredPage: typeof prepareStructuredPage;
    renderCliPage(page: CliPage): Promise<string>;
}

const NAME = 'NewClientArticle';

export class Extension {
    apply(program: {readonly name: string}) {
        if (program.name !== 'Build') {
            return;
        }

        getBuildHooks(program)
            .BeforeRun.for('html')
            .tapPromise(NAME, async (run) => {
                const {resources, allowCustomResources} = run.config;
                const configuredStyles = readProjectStyles(resources?.style);
                assertSupportedResources(
                    resources,
                    'project configuration',
                    undefined,
                    configuredStyles,
                );

                const projectStyles = allowCustomResources ? configuredStyles : [];
                await assertProjectStyleFiles(projectStyles, run.originalInput, run.fs, 'input');

                const buildRoot = __dirname;
                // These artifacts are generated beside this extension by its own CSS-aware build.
                const {prepareStructuredPage, renderCliPage} = (await import(
                    pathToFileURL(join(buildRoot, 'server/server.js')).href
                )) as Renderer;
                const chunks: Parameters<typeof createCliManifest>[0] = JSON.parse(
                    await readFile(join(buildRoot, 'client/.vite/manifest.json'), 'utf8'),
                );
                const manifests = {
                    article: createCliManifest(chunks),
                    leading: createCliManifest(chunks, 'leading'),
                    constructor: createCliManifest(chunks, 'constructor'),
                };

                getEntryHooks(run.entry).Dump.tapPromise(
                    {name: NAME, stage: Infinity},
                    async (vfile) => {
                        const entry = vfile.data;
                        const structuredPage =
                            entry.type === 'yaml'
                                ? prepareStructuredPage(entry.content.data)
                                : undefined;
                        if (entry.type !== 'md' && !structuredPage) {
                            run.logger.info(
                                `new-client-cli: keeping legacy renderer for unsupported ${entry.type} page ${entry.path}`,
                            );
                            return;
                        }

                        // CLI's earlier Dump formatter already applied the project, article and
                        // plugin policies, including disableCsp. Preserve its complete head policy.
                        const {contentSecurityPolicies, documentTitle} = readCliDocumentHead(
                            vfile.toString(),
                        );
                        const toc = await run.toc.dump(entry.path);
                        const state = await run.entry.state(
                            entry.path,
                            entry.type === 'yaml'
                                ? {
                                      leading: true,
                                      data: entry.content.data,
                                      title: entry.content.data.title || '',
                                      meta: entry.meta,
                                  }
                                : {
                                      leading: false,
                                      html: entry.content.toString(),
                                      title: entry.info.title || '',
                                      headings: entry.info.headings,
                                      meta: entry.meta,
                                  },
                        );

                        // CLI's Markdown.Dump has already emitted the companion, if enabled.
                        const markdownHref =
                            entry.type === 'md' &&
                            run.config.ai?.mdCompanions &&
                            state.viewerInterface?.markdownActions !== 'none' &&
                            run.toc.isEntry(entry.path)
                                ? await readPublishedMarkdownHref(run.output, run.fs, entry.path)
                                : undefined;
                        const manifest = manifests[structuredPage?.kind ?? 'article'];
                        const page: CliPage = {
                            data: adaptCliArticle(entry, toc.data, {
                                outputPath: vfile.path,
                                structuredPage,
                                documentTitle,
                                projectStyles,
                                showToc: run.config.interface?.toc,
                                galleryEnabled: run.config.interface?.gallery,
                            }),
                            document: {
                                localSearchHref: readLocalSearchHref(
                                    state.search,
                                    state.lang,
                                    run.config.baseHref,
                                ),
                                lang: state.lang,
                                direction: cliDocumentDirection(state.lang),
                                baseHref: documentBaseHref(vfile.path, run.config.baseHref),
                                ...(contentSecurityPolicies.length && {contentSecurityPolicies}),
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

                        const {data} = page;
                        const html = await renderCliPage(
                            markdownHref
                                ? {
                                      ...page,
                                      data: {...data, article: {...data.article, markdownHref}},
                                  }
                                : page,
                        );
                        vfile.format(() => html);
                    },
                );
            });

        getBuildHooks(program)
            .AfterRun.for('html')
            .tapPromise({name: NAME, stage: Infinity}, async (run) => {
                if (run.config.allowCustomResources) {
                    const styles = readProjectStyles(run.config.resources?.style);
                    await assertProjectStyleFiles(styles, run.output, run.fs, 'output');
                }

                await cp(join(__dirname, 'client'), join(run.bundlePath, 'new-client'), {
                    recursive: true,
                });
            });
    }
}
