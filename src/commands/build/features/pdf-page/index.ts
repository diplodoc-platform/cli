import type {Build} from '~/commands/build';
import type {EntryTocItem, Toc} from '~/core/toc';
import type {PdfPageResult} from './utils';
import type {Command} from '~/core/config';
import type {PageContent} from '@diplodoc/page-constructor-extension';

import {dirname, join} from 'node:path';
import parse from 'node-html-parser';
import {createServerPageConstructorContent} from '@diplodoc/page-constructor-extension/renderer';

import {getHooks as getBuildHooks, getEntryHooks} from '~/commands/build';
import {getHooks as getBaseHooks} from '~/core/program';
import {getPublicState} from '~/core/meta';
import {getHooks as getTocHooks} from '~/core/toc';
import {getHooks as getLeadingHook} from '~/core/leading';
import {isExternalHref, normalizePath} from '~/core/utils';
import {Template} from '~/core/template';

import {
    PDF_PAGE_FILENAME,
    findCssDependencies,
    getPdfUrl,
    isEntryHidden,
    joinPdfPageResults,
    pdfPreviewHtml,
    rebaseImgSrc,
    replacePCNestedLinks,
    ssrPageConstructorBlocks,
} from './utils';
import {copyPdfIconAsset} from './copy-pdf-icon-asset';
import {options} from './config';

export type PdfPageArgs = {
    pdf: boolean;
};

const PDF_DIRNAME = 'pdf';
const PDF_PAGE_DATA_FILENAME = 'pdf-page.json';
const PDF_TOC_FILENAME = 'pdf-page-toc.js';

export class PdfPage {
    apply(program: Build) {
        const results: Record<NormalizedPath, PdfPageResult> = {};

        getBaseHooks(program).Command.tap('Pdf', (command: Command) => {
            command.addOption(options.pdf);
        });

        getBaseHooks(program).Config.tap('Pdf', (config, args) => {
            const pdfArg = args.pdf || false;
            const pdfEnabled = config?.pdf?.enabled || false;
            const hiddenPolicy = config?.pdf?.hiddenPolicy ?? true;

            config.pdf = {
                ...(typeof config.pdf === 'object' ? config.pdf : {}),
                enabled: pdfArg || pdfEnabled,
                hiddenPolicy,
            };

            return config;
        });

        getBuildHooks(program)
            .Entry.for('html')
            .tap('PdfPage', (run, entry, info) => {
                if (!run.config.pdf.enabled || !info.html) {
                    return;
                }

                const isHiddenPolicy = run.config.pdf.hiddenPolicy;

                const toc = run.toc.for(entry);
                const meta = info.meta || {};

                // Removing all hidden items, including child ones
                if (isHiddenPolicy && isEntryHidden(toc, entry)) {
                    return;
                }

                run.meta.addMetadata(toc.path, meta.metadata);
                run.meta.addResources(toc.path, meta);

                results[entry] = results[entry] || [];
                results[entry] = {
                    path: entry,
                    content: ssrPageConstructorBlocks(info.html),
                    title: info.title || '',
                };
            });

        getBuildHooks(program)
            .BeforeRun.for('md')
            .tapPromise('PdfTitlePage', async (run) => {
                if (!run.config.pdf.enabled) {
                    return;
                }

                getTocHooks(run.toc).Loaded.tapPromise({name: 'pdfTitle'}, async (loadedToc) => {
                    const pdfStartPages = loadedToc?.pdf?.startPages;
                    const pdfEndPages = loadedToc?.pdf?.endPages;

                    if (pdfStartPages) {
                        const tocLikeEntries = pdfStartPages.map((page) => ({href: page}));

                        // We want to treat pdf start pages as regular entries for arc CI
                        run.toc.pushAdditionalEntries(loadedToc.path, {
                            items: tocLikeEntries,
                            path: loadedToc.path,
                        } as Toc);
                    }

                    if (pdfEndPages) {
                        const tocLikeEntries = pdfEndPages.map((page) => ({href: page}));

                        // We want to treat pdf end pages as regular entries for arc CI
                        run.toc.pushAdditionalEntries(loadedToc.path, {
                            items: tocLikeEntries,
                            path: loadedToc.path,
                        } as Toc);
                    }
                });
            });

        getBuildHooks(program)
            .BeforeRun.for('html')
            .tap('PdfPage', (run) => {
                if (!run.config.pdf.enabled) {
                    return;
                }

                getLeadingHook(run.leading).Resolved.tapPromise(
                    'pdf',
                    async (content, _meta, file) => {
                        const html = createServerPageConstructorContent(content as PageContent);
                        const root = parse(html);
                        rebaseImgSrc(root, dirname(file));

                        results[file] = {
                            path: file,
                            content: replacePCNestedLinks(root.toString()),
                            title: '',
                        };
                    },
                );
            });

        getBuildHooks(program)
            .AfterRun.for('html')
            .tapPromise('PdfPage', async (run) => {
                if (!run.config.pdf.enabled) {
                    return;
                }

                for (const toc of run.toc.tocs) {
                    if (toc.visibility === 'agent') {
                        continue;
                    }

                    const entries: PdfPageResult[] = [];
                    const pdfStartPages: PdfPageResult[] = [];
                    const pdfEndPages: PdfPageResult[] = [];

                    // First we want to process pdf title pages
                    for (const page of toc.pdf?.startPages || []) {
                        const normalizedPath = normalizePath(join(dirname(toc.path), page));
                        const mdPage = await run.markdown.dump(normalizedPath);
                        pdfStartPages.push({
                            path: page,
                            content: mdPage.data,
                        });
                    }

                    // Second we want to process pdf ending pages
                    for (const page of toc.pdf?.endPages || []) {
                        const normalizedPath = normalizePath(join(dirname(toc.path), page));
                        const mdPage = await run.markdown.dump(normalizedPath);
                        pdfEndPages.push({
                            path: page,
                            content: mdPage.data,
                        });
                    }

                    await run.toc.walkEntries([toc as unknown as EntryTocItem], (item) => {
                        const rebasedItemHref = normalizePath(join(dirname(toc.path), item.href));

                        // Results have already been filtered
                        const entry = results[rebasedItemHref];

                        if (entry) {
                            entries.push(entry);
                        }

                        return item;
                    });

                    if (!entries.length) {
                        continue;
                    }

                    // A link may become a fragment only when its target is in this PDF.
                    const pdfLinks = entries.map(({path}) => normalizePath(path));
                    const tocDir = normalizePath(dirname(toc.path));
                    const htmlPath = normalizePath(join(tocDir, PDF_DIRNAME, PDF_PAGE_FILENAME));
                    const pdfDataPath = join(tocDir, PDF_DIRNAME, PDF_PAGE_DATA_FILENAME);

                    try {
                        const pdfStartPagesContent = joinPdfPageResults(
                            pdfStartPages.filter(Boolean),
                            tocDir,
                            pdfLinks,
                        );

                        const pdfEndPagesContent = joinPdfPageResults(
                            pdfEndPages.filter(Boolean),
                            tocDir,
                            pdfLinks,
                        );

                        const pdfPageBody = joinPdfPageResults(
                            entries.filter(Boolean),
                            tocDir,
                            pdfLinks,
                        );

                        const source = await run.toc.dump(toc.path, toc);
                        const pdfToc = source.copy(join(tocDir, PDF_DIRNAME, PDF_TOC_FILENAME));
                        await run.toc.walkEntries(
                            [pdfToc.data as {href: NormalizedPath}],
                            (item) => {
                                if (!isExternalHref(item.href)) {
                                    item.href = getPdfUrl('.', item.href);
                                }
                                return item;
                            },
                        );

                        run.meta.addResources(toc.path, run.config.resources);

                        const data = {
                            leading: false as const,
                            pdfTitlePages: {
                                content: pdfStartPagesContent,
                                pageCount: pdfStartPages.length,
                            },
                            pdfEndingPages: {
                                content: pdfEndPagesContent,
                                pageCount: pdfEndPages.length,
                            },
                            showAbsoluteUrls: run.config.pdf.showAbsoluteUrls,
                            html: pdfPageBody,
                            headings: [],
                            meta: await run.meta.dump(toc.path),
                            title: toc.title || '',
                        };

                        const state = await run.entry.state(htmlPath, data);
                        const template = new Template(htmlPath, state.lang);
                        template.setCspDisabled(Boolean(run.config.disableCsp));

                        // The generator consumes the three sections separately. The HTML
                        // preview renders them in print order in one shared-client document.
                        const html = pdfPreviewHtml(
                            pdfStartPagesContent,
                            pdfPageBody,
                            pdfEndPagesContent,
                        );
                        const page = await getEntryHooks(run.entry).Aggregate.promise(
                            htmlPath,
                            {...data, html},
                            state,
                            pdfToc.data,
                            template,
                            {pdfPage: true},
                        );
                        if (page === undefined) {
                            throw new Error(`Missing PDF renderer for ${htmlPath}`);
                        }

                        state.data.toc = source.data;
                        await run.write(join(run.output, pdfToc.path), pdfToc.toString(), true);
                        await run.write(
                            join(run.output, pdfDataPath),
                            JSON.stringify(getPublicState(state)),
                            true,
                        );
                        await run.write(join(run.output, htmlPath), page, true);
                    } catch (error) {
                        run.logger.error(error);
                    }
                }
            });

        getBuildHooks(program)
            .AfterRun.for('md')
            .tapPromise('PdfPageIcon', async (run) => {
                await copyPdfIconAsset(run);
            });

        getBuildHooks(program)
            .AfterRun.for('md')
            .tapPromise('PdfPageCssDependencies', async (run) => {
                if (!run.config.pdf.enabled) {
                    return;
                }

                const {resources} = run.config;
                const cssFiles = resources.style || [];

                for (const file of cssFiles) {
                    try {
                        const cssContent = await run.read(join(run.input, file));
                        const cssDependencies = findCssDependencies(
                            cssContent,
                            file as RelativePath,
                        );

                        for (const cssDep of cssDependencies) {
                            const depPath = cssDep.path;
                            try {
                                await run.copy(join(run.input, depPath), join(run.output, depPath));
                            } catch (depError) {
                                run.logger.warn(
                                    `Unable to copy CSS dependency ${depPath}: ${depError}`,
                                );
                            }
                        }
                    } catch (cssError) {
                        run.logger.warn(
                            `Failed to process CSS dependencies for ${file}: ${cssError}`,
                        );
                    }
                }
            });
    }
}
