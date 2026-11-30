import type {Run as BaseRun} from '~/core/run';
import type {VarsService} from '~/core/vars';
import type {MetaService} from '~/core/meta';
import type {
    EntryTocItem,
    GraphData,
    GraphTocData,
    IncludeInfo,
    PageAudience,
    RawToc,
    RawTocItem,
    Toc,
    WithItems,
} from './types';
import type {LoaderContext} from './loader';

import {basename, dirname, join, relative} from 'node:path';
import {dump} from 'js-yaml';
import {isPlainObject} from 'lodash';
import {dedent} from 'ts-dedent';

import {
    Defer,
    Graph,
    VFile,
    bounded,
    copyJson,
    errorMessage,
    memoize,
    normalizePath,
    own,
} from '~/core/utils';

import {parseYamlWithIncludes} from '../utils/yaml-includes';

import {getHooks, withHooks} from './hooks';
import {isEntryItem, resolveNoIndex} from './utils';
import {isMergeMode, loader} from './loader';
import {applyPageAudiences} from './audience';

export type TocServiceConfig = {
    ignore: string[];
    ignoreStage: string[];
    template: {
        enabled: boolean;
        keepNotVar: boolean;
        features: {
            conditions: boolean | string;
            substitutions: boolean;
            cycles?: boolean;
        };
        scopes: {
            code: boolean;
            text: boolean;
        };
    };
    removeHiddenTocItems: boolean;
    removeEmptyTocItems: boolean;
    search?: {
        hiddenPolicy?: boolean;
    };
    watch?: boolean;
};

type WalkStepResult<I> = I | I[] | null | undefined;

export type WalkStepContext<T extends object = {}> = Hash<unknown> & T;

type RestrictedAccessContext = WalkStepContext<{
    'restricted-access'?: string[][];
}>;

type NoIndexContext = WalkStepContext<{
    noIndex?: boolean;
    hidden?: boolean;
    indexHidden?: boolean;
}>;

type WalkOptions<T> = {
    accept: (item: T) => boolean;
};

type Run = BaseRun<TocServiceConfig> & {
    vars: VarsService;
    meta: MetaService;
};

type Options = Partial<{
    skipMissingVars: boolean;
    mode: 'translate' | 'build';
    pdfDebug: boolean;
}>;

@withHooks
export class TocService {
    readonly name = 'Toc';

    readonly relations = new Graph<GraphData>();

    get tocs() {
        return (this.relations.overallOrder() as NormalizedPath[]).filter(this.isToc).map(this.for);
    }

    get entries() {
        return [...this.entrySet];
    }

    /** Reachable entries shared by link validators until the TOC graph changes. */
    get entrySet(): ReadonlySet<NormalizedPath> {
        if (this.entryIndex?.revision === this.relations.revision) {
            return this.entryIndex.value;
        }

        const paths = this.relations.overallOrder() as NormalizedPath[];
        const allEntries = paths.filter(this.isEntry);
        const entries = paths.some(this.isToc)
            ? allEntries.filter((entry) => {
                  const dependents = this.relations.dependantsOf(entry) as NormalizedPath[];

                  return dependents.some(this.isToc);
              })
            : allEntries;

        this.entryIndex = {revision: this.relations.revision, value: new Set(entries)};
        return this.entryIndex.value;
    }

    // Track YAML value dependencies separately: a fragment may itself be a page or a TOC.
    private readonly yamlFragments = new Map<NormalizedPath, Set<NormalizedPath>>();

    private entryIndex?: {revision: number; value: ReadonlySet<NormalizedPath>};

    private audienceIndex?: {
        revision: number;
        value: ReadonlyMap<NormalizedPath, PageAudience>;
        hasAgentPages: boolean;
    };

    private run: Run;

    private logger: Run['logger'];

    private config: TocServiceConfig;

    private options;

    private get vars() {
        return this.run.vars;
    }

    private get meta() {
        return this.run.meta;
    }

    constructor(run: Run, options: Options) {
        this.run = run;
        this.logger = run.logger;
        this.config = run.config;
        this.options = {
            skipMissingVars: false,
            mode: 'build',
            pdfDebug: false,
            ...options,
        };
    }

    getFragmentOwners(file: NormalizedPath) {
        return [...this.yamlFragments]
            .filter(([owner, fragments]) => this.relations.hasNode(owner) && fragments.has(file))
            .map(([owner]) => owner);
    }

    /** Returns the inherited page audience without scanning TOCs for each page or link. */
    audience(path: NormalizedPath): PageAudience | undefined {
        return this.getPageAudiences().get(path);
    }

    /** Returns the immutable audience index for the current TOC graph revision. */
    getPageAudiences(): ReadonlyMap<NormalizedPath, PageAudience> {
        return this.getAudienceIndex().value;
    }

    get hasAgentPages(): boolean {
        return this.getAudienceIndex().hasAgentPages;
    }

    async init(paths: NormalizedPath[]) {
        for (const path of paths) {
            await this.load(path);
        }

        // Validate conflicts before writing any audience-dependent build artifacts.
        this.getPageAudiences();

        return this.tocs.filter((toc) => paths.includes(toc.path));
    }

    async pushAdditionalEntries(path: NormalizedPath, toc: Toc) {
        await this.addEntries(path, toc);
    }

    async dump(file: NormalizedPath, toc?: Toc): Promise<VFile<Toc>> {
        toc = toc || this.for(file);

        return this._dump(toc.path, toc);
    }

    /**
     * Visits items which will be project entries. Applies actor to each item.
     * Then applies actor to each item in actor result.items.
     * Returns actor results.
     */
    async walkEntries<T extends WithItems<T> & {href: NormalizedPath}>(
        items: T[] | undefined,
        actor: (item: T) => Promise<WalkStepResult<T>> | WalkStepResult<T>,
    ): Promise<T[] | undefined> {
        return this.walkItems(items, actor, {accept: isEntryItem});
    }

    /**
     * Visits all passed items. Applies actor to each item.
     * Then applies actor to each item in actor result.items.
     * Returns actor results.
     */
    async walkItems<T extends WithItems<T>>(
        items: T[] | undefined,
        actor: (
            item: T,
            context: WalkStepContext,
        ) => Promise<WalkStepResult<T>> | WalkStepResult<T>,
        options: WalkOptions<T> = {accept: () => true},
    ): Promise<T[] | undefined> {
        return this._walkItems(items, actor, options);
    }

    /**
     * Resolves toc path and data for any page path.
     * Expects what all paths are already loaded in service.
     */
    @bounded for(path: RelativePath): Toc {
        const file = normalizePath(path);

        if (this.isToc(file)) {
            return this.relations.getNodeData(file).data as Toc;
        }

        const tocPaths = (this.relations.dependantsOf(file) as NormalizedPath[]).filter(this.isToc);
        if (!tocPaths.length) {
            throw new Error('Error while finding toc dir.');
        }

        if (tocPaths.length === 1) {
            return this.relations.getNodeData(tocPaths[0]).data as Toc;
        }

        const fileParts = normalizePath(join(dirname(file), 'toc.yaml')).split('/');
        const toc = tocPaths.reduce(
            (result, path) => {
                const tocParts = path.split('/');

                let index = 0;
                let score = 0;
                while (tocParts.length > index && fileParts[index] === tocParts[index]) {
                    index++;
                    score++;
                }

                if (score > result.score) {
                    return {score, path};
                }

                return result;
            },
            {score: 0, path: null} as {score: number; path: null | NormalizedPath},
        );

        if (toc.path === null) {
            throw new Error('Error while finding toc dir.');
        }

        return this.relations.getNodeData(toc.path).data as Toc;
    }

    release(path: NormalizedPath) {
        memoize.release(this._dump, path);
    }

    @bounded isToc(path: NormalizedPath): boolean {
        if (!this.relations.hasNode(path)) {
            return false;
        }

        const data = this.relations.getNodeData(path);

        return data.type === 'toc' && data.data !== undefined;
    }

    @bounded isEntry(path: NormalizedPath) {
        if (!this.relations.hasNode(path)) {
            return false;
        }

        const data = this.relations.getNodeData(path);

        return data.type === 'entry';
    }

    @bounded isGenerator(path: NormalizedPath) {
        if (!this.relations.hasNode(path)) {
            return false;
        }

        const data = this.relations.getNodeData(path);

        return data.type === 'generator';
    }

    private getAudienceIndex() {
        if (this.audienceIndex?.revision !== this.relations.revision) {
            const value = applyPageAudiences(this.tocs);
            this.audienceIndex = {
                revision: this.relations.revision,
                value,
                hasAgentPages: [...value.values()].includes('agent'),
            };
        }
        return this.audienceIndex;
    }

    @memoize('path')
    private async _dump(file: NormalizedPath, toc: Toc): Promise<VFile<Toc>> {
        const vfile = new VFile<Toc>(file, copyJson(toc), dump);

        await getHooks(this).Dump.promise(vfile);

        return vfile;
    }

    private async load(file: NormalizedPath): Promise<Toc | undefined> {
        // There is no error. We really skip toc processing, if it was processed previously in any way.
        // For example toc can be processed as include of some other toc.
        if (this.relations.hasNode(file)) {
            return (this.relations.getNodeData(file) as GraphTocData).data;
        }

        this.logger.proc(file);

        const defer = new Defer<Toc | undefined>();

        this.relations.addNode(file, {type: 'toc', data: defer.promise});

        defer.promise.then((result) => {
            if (this.relations.hasNode(file)) {
                this.relations.setNodeData(file, {type: 'toc', data: result});
            }
        });

        const context: LoaderContext = this.loaderContext(file);
        const content = await this.read(file);

        if (Array.isArray(content)) {
            throw this.logError(
                `Invalid TOC format in ${file}: root value must be an object, got array. Wrap items into an object with the items field.`,
            );
        }

        if (!content || typeof content !== 'object') {
            throw this.logError(
                `Invalid TOC format in ${file}: root value must be an object, got ${typeof content}.`,
            );
        }

        content.path = file;

        if (this.shouldSkip(content)) {
            defer.resolve(undefined);
            return undefined;
        }

        const toc = (await loader.call(context, content)) as Toc;

        await getHooks(this).Loaded.promise(toc);

        // This looks how small optimization, but there was cases when toc is an array...
        // This is not that we expect.
        if (toc.href || toc.items?.length) {
            await this.addEntries(file, toc);
            await this.restrictAccess(file, toc);
            await this.applyNoIndex(file, toc);
        }

        const pdfStartPages = toc?.pdf?.startPages;
        const pdfEndPages = toc?.pdf?.endPages;
        const {pdfDebug} = this.options;

        if (pdfStartPages && pdfDebug) {
            const tocLikeEntries = pdfStartPages.map((page) => ({href: page}));

            // We want to treat pdf start pages as regular entries for puprose of debug
            this.addEntries(file, {items: tocLikeEntries, path: toc.path} as Toc);
        }

        if (pdfEndPages && pdfDebug) {
            const tocLikeEntries = pdfEndPages.map((page) => ({href: page}));

            // We want to treat pdf end pages as regular entries for puprose of debug
            this.addEntries(file, {items: tocLikeEntries, path: toc.path} as Toc);
        }

        defer.resolve(toc);

        return defer.promise;
    }

    @bounded
    private async include(path: RelativePath, include: IncludeInfo): Promise<Toc | undefined> {
        const file = normalizePath(path);

        this.relations.addNode(file);
        this.relations.setNodeData(file, {type: 'source', data: undefined});
        this.relations.addNode(include.from);
        // Don't add dependency for include - this prevents included TOC files from being considered "referenced"
        // Use only in watch mode
        if (this.config.watch) {
            this.relations.addDependency(include.from, file);
        }

        this.logger.proc(file);

        const context: LoaderContext = this.loaderContext(file, include);
        const content = include.content || (await this.read(file, include.from));

        if (this.shouldSkip(content)) {
            return undefined;
        }

        if (isMergeMode(include)) {
            const from = normalizePath(dirname(file));
            const to = normalizePath(dirname(include.base));

            context.vars = this.vars.for(include.base);
            context.path = context.path.replace(from, to) as NormalizedPath;
            context.from = include.from;

            const files = await this.run.copy(
                normalizePath(join(this.run.input, from)) as AbsolutePath,
                normalizePath(join(this.run.input, to)) as AbsolutePath,
                [basename(file), '**/toc.yaml'],
            );

            for (const pair of files) {
                const [from, to] = pair.map((path) =>
                    normalizePath(relative(this.run.input, path)),
                );
                const {sourcePath, vcsPath} = this.meta.get(from);
                this.meta.add(to, {sourcePath: vcsPath || sourcePath || from});
                this.logger.copy(pair[0], pair[1]);
            }
        }

        const toc = (await loader.call(context, content)) as Toc;

        await getHooks(this).Included.promise(toc, include);

        return toc;
    }

    /**
     * Visits all passed items. Applies actor to each item.
     * Then applies actor to each item in actor result.items.
     * Returns actor results.
     * DFS
     */
    private async _walkItems<T extends WithItems<T>>(
        items: T[] | undefined,
        actor: (
            item: T,
            context: WalkStepContext,
        ) => Promise<WalkStepResult<T>> | WalkStepResult<T>,
        options: WalkOptions<T>,
        context: Hash = {},
    ): Promise<T[] | undefined> {
        const {accept} = options;

        if (!items || !items.length) {
            return items;
        }

        const results: T[] = [];

        for (const item of items) {
            const itemContext: WalkStepContext = {...context};

            const result = (accept(item) ? await actor(item, itemContext) : item) as T &
                Record<'items', unknown>;

            if (result) {
                results.push(...([] as T[]).concat(result));

                if (own(result, 'items')) {
                    // Sometime users defines items as object (one item) instead of array of one item.
                    if (!Array.isArray(result.items) && result.items) {
                        result.items = ([] as T[]).concat(result.items);
                    }

                    if (result.items?.length) {
                        result.items = await this._walkItems(
                            result.items,
                            actor,
                            options,
                            itemContext,
                        );
                    }
                }
            }
        }

        return results;
    }

    private shouldSkip(toc: RawToc) {
        const {ignoreStage} = this.config;
        if (toc.stage && ignoreStage.length && ignoreStage.includes(toc.stage)) {
            return true;
        }

        return false;
    }

    private async addEntries(path: NormalizedPath, toc: Toc) {
        await this.walkEntries([toc as unknown as EntryTocItem], (item) => {
            if (typeof item.href !== 'string' || !item.href) {
                const itemName = typeof item.name === 'string' ? item.name : '<unnamed>';
                throw this.logError(
                    `Invalid TOC entry href in ${toc.path}: expected non-empty string, got ${String(item.href)} for item ${itemName}`,
                );
            }

            const entryPath = normalizePath(join(dirname(path), item.href));
            this.relations.addNode(entryPath, {type: 'entry', data: undefined});
            this.relations.addDependency(toc.path, entryPath);

            return item;
        });
    }

    private async restrictAccess(path: NormalizedPath, toc: Toc) {
        await this.walkItems(
            [toc as unknown as RawTocItem],
            (item, context: RestrictedAccessContext) => {
                if (own<string | string[]>(item, 'restricted-access')) {
                    let itemAccess = ([] as string[]).concat(item['restricted-access'] || []);

                    const contextAccess: string[][] =
                        (context['restricted-access'] as string[][]) ?? [];
                    if (contextAccess.some(isEqualAccess(itemAccess.sort().join(',')))) {
                        itemAccess = [];
                    }

                    if (itemAccess.length > 0) {
                        context['restricted-access'] = [...contextAccess, itemAccess];
                    }
                }

                if (context['restricted-access']?.length && isEntryItem(item)) {
                    const href = normalizePath(join(dirname(path), item.href));
                    this.meta.add(href, {
                        'restricted-access': context['restricted-access'],
                    });
                }

                return item;
            },
        );

        return toc;
    }

    /**
     * Marks entries as `noIndex` in meta.
     *
     * Explicit `noIndex: true` is inherited by descendants and cannot be overridden.
     * With `search.hiddenPolicy` enabled, hidden items and their descendants are also
     * marked, unless the item or one of its ancestors explicitly sets `noIndex: false`.
     */
    private async applyNoIndex(path: NormalizedPath, toc: Toc) {
        const hiddenPolicy = this.config.search?.hiddenPolicy === true;

        await this.walkItems([toc as unknown as RawTocItem], (item, context: NoIndexContext) => {
            context.noIndex = resolveNoIndex(item, context.noIndex === true, path, this.logger);
            context.hidden = context.hidden === true || item.hidden === true;
            context.indexHidden = context.indexHidden === true || item.noIndex === false;

            const noIndexHidden = hiddenPolicy && context.hidden && !context.indexHidden;

            if ((context.noIndex || noIndexHidden) && isEntryItem(item)) {
                const href = normalizePath(join(dirname(path), item.href));
                this.meta.add(href, {noIndex: true});
            }

            return item;
        });

        return toc;
    }

    private loaderContext(path: NormalizedPath, {from, mode, base}: Partial<IncludeInfo> = {}) {
        return {
            path,
            from: from || path,
            mode,
            base,
            vars: this.vars.for(path),
            toc: this,
            logger: this.logger,
            include: this.include,
            settings: {
                conditions:
                    typeof this.config.template.features.conditions === 'string'
                        ? (this.config.template.features.conditions as 'strict')
                        : Boolean(this.config.template.features.conditions),
                substitutions: this.config.template.features.substitutions,
                cycles: this.config.template.features.cycles ?? true,
            },
            options: {
                removeHiddenItems: this.config.removeHiddenTocItems,
                removeEmptyItems: this.config.removeEmptyTocItems,
                skipMissingVars: this.options.skipMissingVars,
                mode: this.options.mode,
            },
        };
    }

    private async read(file: NormalizedPath, from?: string): Promise<RawToc> {
        const fragments = this.config.watch ? new Set<NormalizedPath>() : undefined;

        try {
            const source = normalizePath(join(this.run.input, file)) as AbsolutePath;
            const content = (await this.run.read(source)) || '{}';

            // The build staging copy dereferences symlinks. Resolve author fragments in the
            // original input so their real paths can be checked against the project boundary.
            const root = this.run.originalInput;
            const {data, hasIncludes} = parseYamlWithIncludes(
                content,
                join(root, file),
                root,
                fragments && ((path) => fragments.add(normalizePath(path))),
            );

            const toc = data as RawToc;
            if (hasIncludes && toc?.navigation && typeof toc.navigation === 'object') {
                for (const section of ['header', 'footer'] as const) {
                    const value = toc.navigation[section];
                    if (value !== undefined && !isPlainObject(value)) {
                        throw new Error(`navigation.${section} must be a YAML mapping`);
                    }
                }
            }

            return toc;
        } catch (error) {
            throw new Error(dedent`
                Unable to resolve ${file}${from ? ' from ' + from : ''}.
                Original error:
                    ${errorMessage(error)}
            `);
        } finally {
            if (fragments?.size) {
                this.yamlFragments.set(file, fragments);
            } else if (fragments) {
                this.yamlFragments.delete(file);
            }
        }
    }

    private logError(message: string) {
        const error = new Error(message) as Error & {logged?: boolean};

        this.logger.error(error.message);
        error.logged = true;

        return error;
    }
}

function isEqualAccess(match: string) {
    return function (access: string[]) {
        return access.sort().join() === match;
    };
}
