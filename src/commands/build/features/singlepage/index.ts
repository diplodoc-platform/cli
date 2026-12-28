import type {Build, Run} from '~/commands/build';
import type {EntryTocItem} from '~/core/toc';
import type {Command} from '~/core/config';
import type {SinglePageResult} from './utils';

import {dirname, join} from 'node:path';

import {getHooks as getBaseHooks} from '~/core/program';
import {getHooks as getBuildHooks, getEntryHooks} from '~/commands/build';
import {defined} from '~/core/config';
import {getPublicState} from '~/core/meta';
import {Template} from '~/core/template';
import {normalizePath} from '~/core/utils';

import {SINGLE_PAGE_FILENAME, getSinglePageHref, indexPages, joinSinglePageResults} from './utils';
import {options} from './config';

const SINGLE_PAGE_DATA_FILENAME = 'single-page.json';

export type SinglePageArgs = {
    singlePage: boolean;
};

export type SinglePageConfig = {
    singlePage: boolean;
};

export class SinglePage {
    apply(program: Build) {
        getBaseHooks(program).Command.tap('SinglePage', (command: Command) => {
            command.addOption(options.singlePage);
        });

        getBaseHooks(program).Config.tap('SinglePage', (config, args) => {
            config.singlePage = defined('singlePage', args, config) || false;

            return config;
        });

        const results: Record<NormalizedPath, SinglePageResult> = {};

        getBuildHooks(program)
            .Entry.for('html')
            .tap('SinglePage', (run, entry, info) => {
                if (!run.config.singlePage) {
                    return;
                }
                if (!info.html) {
                    delete results[entry];
                    return;
                }

                const toc = run.toc.for(entry);
                const meta = info.meta || {};

                run.meta.addMetadata(toc.path, meta.metadata);
                run.meta.addResources(toc.path, meta);

                results[entry] = {
                    path: entry,
                    content: info.html,
                    title: info.title || '',
                };
            });

        const renderPages = async (run: Run) => {
            if (!run.config.singlePage) {
                return;
            }

            const pages = indexPages(Object.values(results));

            for (const toc of run.toc.tocs) {
                if (toc.visibility === 'agent') {
                    continue;
                }
                const entries: SinglePageResult[] = [];
                await run.toc.walkEntries([toc as unknown as EntryTocItem], (item) => {
                    const rebasedItemHref = normalizePath(join(dirname(toc.path), item.href));

                    const entry = results[rebasedItemHref];
                    if (entry && run.toc.audience(rebasedItemHref) !== 'agent') {
                        entries.push(entry);
                    }

                    return item;
                });

                if (!entries.length) {
                    continue;
                }

                const tocDir = dirname(toc.path);
                const htmlPath = normalizePath(join(tocDir, SINGLE_PAGE_FILENAME));
                const dataPath = join(tocDir, SINGLE_PAGE_DATA_FILENAME);

                try {
                    const singlePageBody = joinSinglePageResults(
                        entries,
                        normalizePath(tocDir),
                        run.config.skipHtmlExtension,
                        pages,
                    );

                    const source = await run.toc.dump(toc.path, toc);
                    // The data export keeps its regular page URLs. Only the aggregate
                    // document navigates to the matching sections of this same file.
                    const navigation = source.copy().data;
                    await run.toc.walkEntries([navigation as unknown as EntryTocItem], (item) => {
                        item.href = getSinglePageHref(
                            tocDir,
                            item.href,
                            run.config.skipHtmlExtension,
                        );
                        return item;
                    });

                    run.meta.addResources(toc.path, run.config.resources);

                    const data = {
                        leading: false as const,
                        html: singlePageBody,
                        headings: [],
                        meta: await run.meta.dump(toc.path),
                        title: toc.title || '',
                    };

                    const state = await run.entry.state(htmlPath, data);
                    const template = new Template(htmlPath, state.lang);
                    template.setCspDisabled(Boolean(run.config.disableCsp));
                    const page = await getEntryHooks(run.entry).Aggregate.promise(
                        htmlPath,
                        data,
                        state,
                        navigation,
                        template,
                        {singlePage: true},
                    );

                    if (page === undefined) {
                        throw new Error(`Missing HTML renderer for ${htmlPath}`);
                    }

                    state.data.toc = source.data;

                    await run.write(
                        join(run.output, dataPath),
                        JSON.stringify(getPublicState(state)),
                        true,
                    );
                    await run.write(join(run.output, htmlPath), page, true);
                } catch (error) {
                    run.logger.error(error);
                }
            }
        };

        getBuildHooks(program).AfterRun.for('html').tapPromise('SinglePage', renderPages);
        getBuildHooks(program).AfterRebuild.tapPromise('SinglePage', async (run, changes) => {
            if (run.config.outputFormat === 'html' && (changes.entries.size || changes.tocs.size)) {
                await renderPages(run);
            }
        });
    }
}
