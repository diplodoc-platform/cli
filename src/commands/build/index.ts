import type {Meta} from '~/core/meta';
import type {EntryTocItem, Toc, GraphData as TocGraphData} from '~/core/toc';
import type {SyncData as VcsSyncData} from '~/core/vcs';
import type {Graph} from '~/core/utils';
import type {BuildArgs, BuildConfig, EntryInfo} from './types';

import {basename, dirname, join, relative} from 'node:path';
import {isMainThread} from 'node:worker_threads';
import pmap from 'p-map';

import {bounded, console, isSubPath, normalizePath, own, setExt} from '~/core/utils';
import {getHooks as getTocHooks} from '~/core/toc';
import * as threads from '~/commands/threads';
import {Extension as OpenapiIncluderExtension} from '~/extensions/openapi';
import {Extension as GenericIncluderExtension} from '~/extensions/generic-includer';
import {Extension as LocalSearchExtension} from '~/extensions/local-search';
import {Command} from '~/core/config';
import {PAGE_PROCESS_CONCURRENCY, YFM_CONFIG_FILENAME} from '~/constants';
import {
    BaseProgram,
    getHooks as getBaseHooks,
    withConfigDefaults,
    withConfigScope,
} from '~/core/program';

import {getHooks, withHooks} from './hooks';
import {
    OutputFormat,
    buildConfigDefaults,
    createInputFilter,
    normalize,
    options,
    validate,
} from './config';
import {Run} from './run';
import {handler} from './handler';
import {Templating} from './features/templating';
import {CustomResources} from './features/custom-resources';
import {Contributors} from './features/contributors';
import {SinglePage} from './features/singlepage';
import {PdfPage} from './features/pdf-page';
import {Lint} from './features/linter';
import {BuildManifest} from './features/build-manifest';
import {BuildStats} from './features/build-stats';
import {BuildContentMap} from './features/build-content-map';
import {CrawlerManifest} from './features/crawler-manifest';
import {SkipHtml} from './features/skip-html';
import {Changelogs} from './features/changelogs';
import {OutputMd} from './features/output-md';
import {OutputHtml} from './features/output-html';
import {Search} from './features/search';
import {SearchIndex} from './features/search-index';
import {Watch} from './features/watch';
import {YaMake} from './features/ya-make';
import {Legacy} from './features/legacy';
import {TocFiltering} from './features/toc-filtering';
import {NeuroExpert} from './features/neuro-expert';
import {Themer} from './features/themer';
import {Analytics} from './features/analytics';
import {Llms} from './features/llms';
import {Sitemap} from './features/sitemap';
import {Companions} from './features/companions';
import {CodeIncluder} from './features/code-includer';

export type * from './types';

export {Run, getHooks};

export {getHooks as getEntryHooks} from './services/entry';
export {getHooks as getSearchHooks} from './services/search';
export {getHooks as getRedirectsHooks} from './services/redirects';

const command = 'Build';

type MTimeSyncData = Pick<VcsSyncData, 'mtimes' | 'mtimeKnownPaths'>;

@withHooks
@withConfigScope('build')
@withConfigDefaults(buildConfigDefaults)
export class Build extends BaseProgram<BuildConfig, BuildArgs> {
    readonly name = command;

    readonly templating = new Templating();

    readonly resources = new CustomResources();

    readonly contributors = new Contributors();

    readonly singlepage = new SinglePage();

    readonly pdfPage = new PdfPage();

    readonly linter = new Lint();

    readonly buildManifest = new BuildManifest();

    readonly buildStats = new BuildStats();

    readonly buildContentMap = new BuildContentMap();

    readonly crawlerManifest = new CrawlerManifest();

    readonly changelogs = new Changelogs();

    readonly md = new OutputMd();

    readonly companions = new Companions();

    readonly html = new OutputHtml();

    readonly search = new Search();

    readonly searchIndex = new SearchIndex();

    readonly watch = new Watch();

    readonly yaMake = new YaMake();

    readonly legacy = new Legacy();

    readonly themer = new Themer();

    readonly tocFiltering = new TocFiltering();

    readonly command = new Command('build').description('Build documentation in target directory');

    readonly skipHtml = new SkipHtml();

    readonly neuroExpert = new NeuroExpert();

    readonly analytics = new Analytics();

    readonly llms = new Llms();

    readonly sitemap = new Sitemap();

    readonly codeIncluder = new CodeIncluder();

    readonly options = [
        options.input('./'),
        options.output({required: true}),
        options.baseHref,
        options.langs,
        options.outputFormat,
        options.varsPreset,
        options.vars,
        options.allowHtml,
        options.sanitizeHtml,
        options.addMapFile,
        options.staticContent,
        options.addSystemMeta,
        options.addAlternateMeta,
        options.allow,
        options.ignore,
        options.ignoreStage,
        options.vcs,
        options.vcsToken,
        options.config(YFM_CONFIG_FILENAME),
        options.interfaceToc,
        options.interfaceSearch,
        options.interfaceFeedback,
        options.interfaceGallery,
        options.pdfDebug,
        options.disableCsp,
        options.maxInlineSvgSize,
        options.svgMaxEntityCount,
        options.maxHtmlSize,
        options.maxAssetSize,
        options.maxOpenapiIncludeSize,
        options.maxOpenapiIncludeInlineSize,
        options.aiOpenapiCompanions,
        options.multilineTermDefinitions,
        options.idGenerator,
        options.strict,
        options.deprecationWarnings,
        options.originAsInput,
        options.copyOnWrite,
        options.workerMaxOldSpace,
    ];

    readonly modules = [
        this.templating,
        this.resources,
        this.contributors,
        this.singlepage,
        this.pdfPage,
        this.linter,
        this.buildManifest,
        this.buildStats,
        this.buildContentMap,
        this.crawlerManifest,
        this.changelogs,
        this.search,
        this.searchIndex,
        this.watch,
        this.yaMake,
        this.md,
        this.companions,
        this.html,
        this.themer,
        this.legacy,
        this.tocFiltering,
        this.skipHtml,
        this.neuroExpert,
        this.analytics,
        this.llms,
        this.sitemap,
        this.codeIncluder,
        new GenericIncluderExtension(),
        new OpenapiIncluderExtension(),
        new LocalSearchExtension(),
    ];

    /**
     * IMPORTANT:
     * Run should always be private.
     * This is a main principe of build process isolation.
     * Any access to run should be defined with help of hooks.
     */
    private run!: Run;

    private readonly entryMetaRetries = new Set<NormalizedPath>();

    apply(program?: BaseProgram) {
        getBaseHooks(this).RawConfig.tap('Build', validate);
        getBaseHooks(this).Config.tap({name: 'Build', stage: -1}, (config, args) =>
            normalize(config, args, isMainThread ? this.logger.warn : undefined),
        );

        super.apply(program);
    }

    async action() {
        const {outputFormat} = this.config;

        this.run = new Run(this.config, threads.sendPageDeprecation, threads.sendPageInfo);

        this.run.logger.pipe(this.logger);

        await getBaseHooks(this).BeforeAnyRun.promise(this.run);
        await getHooks(this).BeforeRun.for(outputFormat).promise(this.run);

        if (isMainThread) {
            console.log('Prepare build input');
            await this.prepareInput();
        }

        console.log('Prepare build runtime');
        await this.prepareRun();

        if (!isMainThread) {
            return;
        }

        await threads.setup({
            deprecation: (message) => this.run.reportPageDeprecation(message),
            info: (message) => this.run.reportPageInfo(message),
        });

        console.log('Collect project files info');
        const paths = await this.collectInputFiles('**/toc.yaml');

        // Regenerate toc entry names from md titles
        getTocHooks(this.run.toc).Loaded.tapPromise('Build', async (toc) => {
            await this.run.toc.walkEntries(
                toc?.items as EntryTocItem[],
                async (item: EntryTocItem) => {
                    if (typeof item.href !== 'string' || !item.href) {
                        const itemName = typeof item.name === 'string' ? item.name : '<unnamed>';
                        throw new Error(
                            `Invalid TOC entry href in ${toc.path}: expected non-empty string, got ${String(item.href)} for item ${itemName}`,
                        );
                    }

                    if (!item.name || item.name === '{#T}') {
                        const entry = normalizePath(join(dirname(toc.path), item.href));
                        const titles = await this.run.markdown.titles(entry);
                        item.name = titles['#'] || setExt(basename(entry), '');
                    }

                    return item;
                },
            );
        });

        await this.run.toc.init(paths);

        const {toc, vcs} = this.run;
        const entries = toc.entries;
        const needsMTimePaths = !this.config.watch && vcs.needsMTimePaths();
        const forEachEntry = (
            process: (entry: NormalizedPath, workerIndex?: number) => Promise<void>,
        ) =>
            needsMTimePaths
                ? threads.concurrentlyWithAffinity(entries, PAGE_PROCESS_CONCURRENCY, process)
                : this.concurrently(entries, (entry) => process(entry));

        if (!needsMTimePaths) {
            await vcs.prepareMTimes();
        }

        console.log('Sync project data');
        await this.sync(toc.relations, vcs.getData());

        if (needsMTimePaths) {
            const sourcePaths = new Set<NormalizedPath>();
            let complete = true;
            await forEachEntry(async (entry, workerIndex) => {
                if (!this.shouldProcessEntry(entry)) {
                    return;
                }

                const paths = await this.collectMTimePaths(
                    entry,
                    this.run.meta.get(entry),
                    workerIndex,
                );
                if (!paths) {
                    complete = false;
                    return;
                }

                for (const path of paths) {
                    sourcePaths.add(path);
                }
            });
            // A page can still render when dependency discovery fails. Search the full
            // configured history in that case so its sources can still get dates.
            await vcs.prepareMTimes(complete ? sourcePaths : undefined);
            const {mtimes, mtimeKnownPaths} = vcs.getData();
            await this.syncMTimes({mtimes, mtimeKnownPaths});
        }

        await this.concurrently(toc.tocs, this.processToc);

        console.log('Process project files');
        await forEachEntry(async (entry, workerIndex) => {
            try {
                await this.processEntry(entry, workerIndex);
            } catch (error) {
                if (own<string>(error, 'code') && error.code === 'ENOENT') {
                    const path = normalizePath(relative(this.run.input, error.path));
                    if (path !== entry) {
                        this.run.entry.relations.addNode(entry, {type: 'entry'});
                        this.run.entry.relations.addNode(path, {type: 'missed'});
                    }
                }

                console.error(error);
                this.run.logger.error(`${entry}: ${error}`);
            }
        });

        await handler(this.run);

        console.log('Aggregate build artifacts');
        await this.releaseRun();

        await getHooks(this).AfterRun.for(outputFormat).promise(this.run);
        await getBaseHooks(this).AfterAnyRun.promise(this.run);

        console.log('Cleanup build results');
        await this.cleanup();
    }

    async concurrently<T>(items: T[], iterator: (item: T, index: number) => Promise<void>) {
        await pmap(items, iterator, {
            concurrency: PAGE_PROCESS_CONCURRENCY,
        });
    }

    @threads.multicast('build.sync')
    async sync(tocs: Graph<TocGraphData>, vcs: VcsSyncData) {
        this.run.vcs.setData(vcs);
        this.run.toc.relations.consume(tocs);
    }

    @threads.multicast('build.syncMTimes')
    async syncMTimes(mtimes: MTimeSyncData) {
        const {vcs} = this.run;
        vcs.setData({...vcs.getData(), ...mtimes});
    }

    @bounded async processToc(raw: Toc) {
        const toc = await this.run.toc.dump(raw.path, raw);

        await this.run.write(join(this.run.output, toc.path), toc.toString(), true);
    }

    @bounded async processEntry(entry: NormalizedPath, workerIndex?: number) {
        const {outputFormat} = this.config;

        if (!this.shouldProcessEntry(entry)) {
            return;
        }

        const startTime = Date.now();
        this.run.logger.proc(entry);

        this.run.entry.relations.addNode(entry);

        const meta = this.run.meta.get(entry);

        const info = await this.process(entry, meta, workerIndex);

        this.run.vars.relations.consume(info.varsGraph);
        this.run.entry.relations.consume(info.entryGraph);

        await getHooks(this).Entry.for(outputFormat).promise(this.run, entry, info);

        const time = ((Date.now() - startTime) / 1000).toPrecision(3);
        this.run.logger.info(`${time}: Processing finished:`, entry);
    }

    @threads.threaded('build.collectMTimePaths', 2)
    async collectMTimePaths(file: NormalizedPath, meta: Meta, _workerIndex?: number) {
        try {
            this.mergeEntryMeta(file, meta);
        } catch {
            // Retry on the same worker during rendering, where page errors are reported.
            this.entryMetaRetries.add(file);
            return undefined;
        }

        try {
            return await this.run.markdown.withContext(file, async () => {
                const {leading, markdown, vcs} = this.run;
                const isLeading = file.endsWith('.yaml');
                if (isLeading) {
                    await leading.load(file);
                }
                const deps = await (isLeading ? leading : markdown).deps(file);
                return vcs.resolveMTimePaths([...new Set([file, ...deps.map(({path}) => path)])]);
            });
        } catch {
            // The normal rendering pass still handles and reports any page errors.
            return undefined;
        }
    }

    @threads.threaded('build.process', 2)
    async process(file: NormalizedPath, meta: Meta, workerIndex?: number): Promise<EntryInfo> {
        return this.run.markdown.withContext(file, () => {
            // Reuse a successful transfer on the assigned worker to preserve parsed
            // metadata in rawAddMeta mode.
            if (workerIndex === undefined || this.entryMetaRetries.has(file)) {
                this.mergeEntryMeta(file, meta);
                this.entryMetaRetries.delete(file);
            }
            return this.processInContext(file);
        });
    }

    private shouldProcessEntry(entry: NormalizedPath) {
        const agentOnly = this.run.toc.audience(entry) === 'agent';
        return !agentOnly || this.config.outputFormat !== OutputFormat.html;
    }

    private mergeEntryMeta(file: NormalizedPath, meta: Meta) {
        if (this.run.meta.get(file) !== meta) {
            // Merge by default; keep the previous replacement behavior in rawAddMeta mode.
            // Without isRaw=true, that mode would ignore the incoming metadata.
            this.run.meta.add(file, meta, true);
            this.run.meta.addResources(file, meta);
        }
    }

    private async processInContext(file: NormalizedPath): Promise<EntryInfo> {
        const result = await this.run.entry.dump(file);

        await this.run.write(join(this.run.output, result.path), result.toString(), true);

        return {
            ...result.info,
            entryGraph: result.info.entryGraph,
            varsGraph: result.info.varsGraph,
        };
    }

    private async prepareInput() {
        const {originalInput, input, output} = this.run;
        await this.cleanup();
        const ignore = ['node_modules/**', '*/node_modules/**'];
        if (isSubPath(originalInput, output)) {
            ignore.push(`${relative(originalInput, output)}/**`);
        }
        await this.run.copy(originalInput, input, ignore);
    }

    private async collectInputFiles(pattern: string) {
        const {allow, ignore} = this.run.config;
        const paths = await this.run.glob(pattern, {cwd: this.run.input, ignore});

        return allow.length ? paths.filter(createInputFilter(allow)) : paths;
    }

    private async prepareRun() {
        const presets = await this.collectInputFiles('**/presets.yaml');

        await this.run.vars.init(presets);
        await this.run.leading.init();
        await this.run.markdown.init();
        await this.run.vcs.init();
        await this.run.search.init();
        await this.run.redirects.init();
    }

    private async releaseRun() {
        await this.run.search.release();
        await this.run.redirects.release();
    }

    private async cleanup() {
        if (this.run.input !== this.run.originalInput) {
            await this.run.remove(this.run.input);
        }
    }
}
