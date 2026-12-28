import type {Build, Run} from '~/commands/build';
import type {RawToc} from '~/core/toc';
import type {MockInstance} from 'vitest';

import {mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {when} from 'vitest-when';
import {dump, load} from 'js-yaml';
import {dedent} from 'ts-dedent';

import {getHooks as getTocHooks} from '~/core/toc';
import {getHooks as getBaseHooks} from '~/core/program';
import {normalizePath} from '~/core/utils';
import {getHooks as getVcsHooks} from '~/core/vcs';

import {run, runBuild, setupBuild} from '../../__tests__';

import * as _watch from './Watcher';

type Event = {
    type: string;
    file: RelativePath;
};

const watch = _watch as typeof _watch & {
    reset(): void;
    ready(): Promise<void>;
    event(event: Event): Promise<void>;
    end(): void;
};

vi.mock('node:http', () => ({
    createServer: () => ({
        listen: vi.fn(() => ({
            close: vi.fn(),
        })),
    }),
}));
vi.mock('./Watcher', () => {
    class Defer<T> {
        promise: Promise<T>;

        resolve!: (result: T) => void;

        reject!: (error: unknown) => void;

        constructor() {
            this.promise = new Promise((resolve, reject) => {
                this.resolve = resolve;
                this.reject = reject;
            });
        }
    }

    let ready = new Defer<void>();
    let event = new Defer<Event | null>();
    let wait = new Defer<void>();

    return {
        event: async ({type, file}: Event) => {
            event.resolve({type, file: normalizePath(file)});
            return wait.promise;
        },
        ready: () => ready.promise,
        reset: () => {
            event = new Defer();
            ready = new Defer();
            wait = new Defer();
        },
        end: (error?: unknown) => {
            if (error) {
                wait.reject(error);
            } else {
                wait.resolve();
            }

            if (event) {
                event.resolve(null);
            }
        },
        Watcher: function () {
            return {
                events: (async function* () {
                    ready.resolve();

                    let value: Event | null = null;
                    // eslint-disable-next-line no-cond-assign
                    while ((value = await event.promise)) {
                        event = new Defer();

                        yield value;

                        wait.resolve();
                        wait = new Defer();
                    }
                })(),
            };
        },
    };
});

const args = (...args: string[]) => '-i /dev/null/input -o /dev/null/output -w ' + args.join(' ');

describe('Build watch feature', () => {
    let build: Build, promise: Promise<void>, processEntry: MockInstance;

    async function setup(extraArgs = '', state?: Parameters<typeof setupBuild>[0]) {
        build = setupBuild(state);
        getBaseHooks(build).BeforeAnyRun.tap('Watch tests', (currentRun) => {
            vi.mocked(currentRun.copy).mockResolvedValue([]);
        });
        promise = runBuild(
            args('-f', 'html', '--vars-preset', 'internal', '--allow-custom-resources', extraArgs),
            build,
        );

        promise.catch(watch.end);

        processEntry = vi.spyOn(build, 'processEntry');

        await watch.ready();
    }

    async function register(path: RelativePath, content: string | Error) {
        const origin = join(run(build).originalInput, path) as AbsolutePath;
        const input = join(run(build).input, path) as AbsolutePath;

        // Like the real filesystem, accept native and normalized spellings of the same path.
        for (const file of new Set([origin, input, normalizePath(origin), normalizePath(input)])) {
            when(run(build).exists)
                .calledWith(file as AbsolutePath)
                .thenReturn(!(content instanceof Error));
        }

        // The Markdown loader joins paths with the platform's native separator.
        // Match both spellings for reads too, rather than returning undefined on Windows.
        for (const file of new Set([input, normalizePath(input)])) {
            if (content instanceof Error) {
                when(run(build).read)
                    .calledWith(file as AbsolutePath)
                    .thenReject(content);
            } else {
                when(run(build).read)
                    .calledWith(file as AbsolutePath)
                    .thenResolve(content);
            }
        }
    }

    async function create(path: RelativePath, content: string | Error) {
        await register(path, content);
        await watch.event({type: 'add', file: path});
    }

    async function change(path: RelativePath, content: string | Error) {
        await register(path, content);
        await watch.event({type: 'change', file: path});
    }

    async function remove(path: RelativePath) {
        await register(path, Object.assign(new Error('ENOENT'), {code: 'ENOENT'}));
        await watch.event({type: 'unlink', file: path});
    }

    function hasNode(store: 'toc' | 'vars' | 'entry', node: string, value = true) {
        expect(run(build)[store].relations.hasNode(node), `Graph ${store} has node ${node}`).toBe(
            value,
        );
    }

    function depends(store: 'toc' | 'vars' | 'entry', from: string, to: string, value = true) {
        const existsFrom = run(build)[store].relations.hasNode(from);

        if (existsFrom) {
            expect(
                run(build)[store].relations.dependenciesOf(from).includes(to),
                `Node ${from} depends on ${to} in ${store} graph`,
            ).toBe(value);
        }
    }

    function nodeData(store: 'toc' | 'vars' | 'entry', node: string, value: object) {
        expect(
            run(build)[store].relations.hasNode(node),
            `Node ${node} exists in ${store} graph`,
        ).toBe(true);
        expect(run(build)[store].relations.getNodeData(node)).toMatchObject(value);
    }

    beforeEach(async () => {
        watch.reset();

        await setup();
    });

    afterEach(async () => {
        watch.end();
        await promise;
    });

    it.each(['', "updatedAt: '2026-11-31'\n"])(
        'replaces a removed or invalid manual date with the configured date',
        async (replacement) => {
            const path = normalizePath('page.md');
            const article = (field: string) => `---\ntitle: Page\n${field}---\n\n# Page`;
            watch.end();
            await promise;
            watch.reset();

            build = setupBuild({
                globs: {'**/toc.yaml': ['toc.yaml'] as NormalizedPath[]},
                files: {
                    'toc.yaml': 'title: Docs\nitems:\n  - name: Page\n    href: page.md\n',
                    [path]: article("updatedAt: '2026-11-12'\n"),
                },
            });
            const history = vi.fn().mockResolvedValue(Date.parse('2026-03-20T12:00:00Z') / 1000);
            getBaseHooks<Run>(build).BeforeAnyRun.tap('Watch dates', (currentRun) => {
                getVcsHooks(currentRun.vcs).VcsConnector.tap('Watch dates', (connector) => {
                    vi.spyOn(connector, 'getModifiedTimeByPath').mockImplementation(history);
                    return connector;
                });
            });
            promise = runBuild(args('-f', 'html', '--vcs', '--mtimes'), build);
            promise.catch(watch.end);
            await watch.ready();

            const currentRun = run(build);
            const output = join(currentRun.output, 'page.html');
            const writes = vi.mocked(currentRun.write);
            const html = () =>
                String(writes.mock.calls.filter(([file]) => file === output).slice(-1)[0]?.[1]);

            expect(html()).toContain('property="article:modified_time" content="2026-11-12"');
            expect(history).not.toHaveBeenCalled();

            await change(path, article(replacement));

            expect(html()).toContain(
                'property="article:modified_time" content="2026-03-20T12:00:00.000Z"',
            );
            expect(history).toHaveBeenCalledExactlyOnceWith(path);

            await change(path, article("updatedAt: '2026-11-13'\n"));
            expect(html()).toContain('property="article:modified_time" content="2026-11-13"');
            expect(history).toHaveBeenCalledTimes(1);

            history.mockResolvedValue(Date.parse('2026-03-21T12:00:00Z') / 1000);
            await change(path, article(replacement));
            expect(html()).toContain(
                'property="article:modified_time" content="2026-03-21T12:00:00.000Z"',
            );
            expect(history).toHaveBeenCalledTimes(2);
        },
    );

    it.each(['--allow ru/*', '--ignore en/', '--allow ru/ en/ --ignore en/*'])(
        'respects %s when discovering TOCs and presets',
        async (flags) => {
            watch.end();
            await promise;
            watch.reset();
            await setup(flags);

            await change('./en/toc.yaml', '{}');
            await create('./en/presets.yaml', '{}');
            await create('./ru/toc.yaml', '{}');
            await change('./ru/presets.yaml', '{}');

            hasNode('toc', 'en/toc.yaml', false);
            hasNode('vars', 'en/presets.yaml', false);
            hasNode('toc', 'ru/toc.yaml');
            hasNode('vars', 'ru/presets.yaml');
        },
    );

    describe('toc', () => {
        it.each([
            {edit: 'fragment contents', flags: ''},
            {edit: 'fragment contents', flags: '--static-content'},
            {edit: 'include path', flags: '--static-content'},
        ])(
            'rebuilds embedded navigation after editing the $edit ($flags)',
            async ({edit, flags}) => {
                watch.end();
                await promise;
                watch.reset();

                const input = realpathSync.native(mkdtempSync(join(tmpdir(), 'toc-watch-')));
                const toc = 'navigation: {header: !include header.yaml}\nitems: [{href: index.md}]';
                const links = (text: string) => dump([{type: 'link', url: 'help/', text}]);
                try {
                    writeFileSync(join(input, 'toc.yaml'), toc);
                    writeFileSync(join(input, 'header.yaml'), 'leftItems: !include links.yaml');
                    writeFileSync(join(input, 'links.yaml'), links('Initial'));
                    await setup(`-i ${input} ${flags}`, {
                        globs: {'**/toc.yaml': ['toc.yaml'] as NormalizedPath[]},
                        files: {'toc.yaml': toc, 'index.md': '# Home'},
                    });

                    const currentRun = run(build);
                    const writes = vi.mocked(currentRun.write);
                    writes.mockClear();
                    if (edit === 'include path') {
                        const nextToc = toc.replace('header.yaml', 'other.yaml');
                        writeFileSync(
                            join(input, 'other.yaml'),
                            dump({leftItems: [{type: 'link', url: 'help/', text: 'Updated'}]}),
                        );
                        writeFileSync(join(input, 'toc.yaml'), nextToc);
                        await change('./toc.yaml', nextToc);
                    } else {
                        writeFileSync(join(input, 'links.yaml'), links('Updated'));
                        await change('./links.yaml', links('Updated'));
                    }

                    for (const filename of ['toc.js', 'index.html']) {
                        expect(writes).toHaveBeenCalledWith(
                            join(currentRun.output, filename),
                            expect.stringContaining('Updated'),
                            true,
                        );
                    }
                } finally {
                    rmSync(input, {recursive: true, force: true});
                }
            },
        );

        it('updates the HTML title after a TOC item is renamed', async () => {
            watch.end();
            await promise;
            watch.reset();

            const toc = (name: string, hiddenAlias: string) =>
                dump({
                    title: 'Docs',
                    items: [
                        {name: hiddenAlias, href: 'page.md', hidden: true},
                        {
                            name,
                            href: 'page.md',
                            items: [{name: 'Child page', href: 'child.md'}],
                        },
                    ],
                });
            const page = 'A page without a heading.';
            await setup('', {
                globs: {'**/toc.yaml': ['toc.yaml'] as NormalizedPath[]},
                files: {
                    'toc.yaml': toc('Original name', 'Hidden alias'),
                    'page.md': page,
                    'child.md': '# Child page',
                },
            });

            const currentRun = run(build);
            const pageOutput = join(currentRun.output, 'page.html');
            const writes = vi.mocked(currentRun.write);
            const pageHtml = () =>
                String(writes.mock.calls.filter(([path]) => path === pageOutput).at(-1)?.[1]);

            expect(pageHtml()).toContain('<title>Original name | Docs</title>');
            await register('./page.md', page);
            await register('./child.md', '# Child page');
            processEntry.mockClear();
            writes.mockClear();

            await change('./toc.yaml', toc('Renamed section', 'Hidden alias'));

            expect(pageHtml()).toContain('<title>Renamed section | Docs</title>');
            expect(processEntry.mock.calls).toEqual([['page.md'], ['child.md']]);
            expect(writes).toHaveBeenCalledWith(
                join(currentRun.output, 'child.html'),
                expect.stringContaining('Renamed section'),
                true,
            );

            processEntry.mockClear();
            await change('./toc.yaml', toc('Renamed section', 'Renamed hidden alias'));

            expect(processEntry).not.toHaveBeenCalled();
            expect(currentRun.logger.error).not.toHaveBeenCalled();
        });

        it('updates the HTML title when a nested TOC takes ownership after a conflict', async () => {
            watch.end();
            await promise;
            watch.reset();

            const nestedToc = (includePage = false, conflict = false) =>
                dump({
                    title: 'Nested',
                    items: [
                        {
                            name: 'Shared',
                            href: '../shared.md',
                            ...(conflict && {visibility: 'agent'}),
                        },
                        ...(includePage ? [{name: 'New page', href: 'page.md'}] : []),
                    ],
                });
            const page = 'A page without a heading.';
            await setup('', {
                globs: {'**/toc.yaml': ['toc.yaml', 'nested/toc.yaml'] as NormalizedPath[]},
                files: {
                    'toc.yaml': dump({
                        title: 'Root',
                        items: [
                            {name: 'Original page', href: 'nested/page.md'},
                            {name: 'Shared', href: 'shared.md'},
                        ],
                    }),
                    'nested/toc.yaml': nestedToc(),
                    'nested/page.md': page,
                    'shared.md': '# Shared',
                },
            });

            const currentRun = run(build);
            const writes = vi.mocked(currentRun.write);
            const pageHtml = join(currentRun.output, 'nested/page.html');

            expect(writes).toHaveBeenCalledWith(
                pageHtml,
                expect.stringContaining('<title>Original page | Root</title>'),
                true,
            );
            await register('./nested/page.md', page);
            writes.mockClear();

            await change('./nested/toc.yaml', nestedToc(true, true));
            expect(currentRun.logger.error).toHaveBeenCalledWith(
                expect.objectContaining({
                    message: expect.stringContaining('Conflicting visibility'),
                }),
            );
            expect(writes).not.toHaveBeenCalled();

            await change('./nested/toc.yaml', nestedToc(true));
            expect(writes).toHaveBeenCalledWith(
                pageHtml,
                expect.stringContaining('<title>New page | Nested</title>'),
                true,
            );
        });

        it.each(['md', 'html'])(
            'updates page outputs when only inherited visibility changes (%s)',
            async (format) => {
                watch.end();
                await promise;
                watch.reset();
                const toc = (agent: boolean, conflict = false) =>
                    dump({
                        items: [
                            {name: 'Home', href: 'home.md'},
                            ...(conflict ? [{name: 'Duplicate', href: '..steps.md'}] : []),
                            {
                                name: 'Operations',
                                ...(agent && {visibility: 'agent'}),
                                items: [
                                    {name: 'Steps', href: '..steps.md'},
                                    {name: 'Overview', href: 'overview.yaml'},
                                ],
                            },
                        ],
                    });
                await setup(`-f ${format} --ai-md-companions --no-llms --static-content`, {
                    globs: {'**/toc.yaml': ['toc.yaml'] as NormalizedPath[]},
                    files: {
                        'toc.yaml': toc(false),
                        'home.md': '# Home',
                        '..steps.md': '# Steps',
                        'overview.yaml': 'title: Overview\nlinks: []',
                    },
                });

                const currentRun = run(build);
                const writes = vi.mocked(currentRun.write);
                const output = (file: string) =>
                    writes.mock.calls.find(([path]) => path === join(currentRun.output, file))?.[1];
                const remove = vi.spyOn(currentRun.fs, 'rm').mockResolvedValue(undefined);
                try {
                    writes.mockClear();
                    await change('./toc.yaml', toc(true, true));
                    expect(currentRun.logger.error).toHaveBeenCalledWith(
                        expect.objectContaining({
                            message: expect.stringContaining('Conflicting visibility'),
                        }),
                    );
                    expect(remove).not.toHaveBeenCalled();
                    vi.mocked(currentRun.logger.error).mockClear();
                    await change('./toc.yaml', toc(true));
                    for (const file of ['..steps.md', 'overview.yaml']) {
                        if (format === 'md') {
                            expect(output(file)).toContain('pageAudience: agent');
                            expect(output('home.md')).toBeUndefined();
                        } else {
                            expect(remove).toHaveBeenCalledWith(join(currentRun.output, file), {
                                force: true,
                            });
                        }
                    }
                    if (format === 'html') {
                        for (const file of ['..steps.html', 'overview.html']) {
                            expect(remove).toHaveBeenCalledWith(join(currentRun.output, file), {
                                force: true,
                            });
                            expect(output(file)).toBeUndefined();
                        }
                        expect(output('home.html')).toBeDefined();
                        expect(output('home.html')).not.toContain('..steps.html');
                    }

                    writes.mockClear();
                    await change('./toc.yaml', toc(false));
                    for (const file of ['..steps.md', 'overview.yaml']) {
                        expect(output(file)).toBeDefined();
                        expect(output(file)).not.toContain('pageAudience: agent');
                    }
                    if (format === 'html') {
                        expect(output('..steps.html')).toBeDefined();
                        expect(output('overview.html')).toBeDefined();
                        expect(output('home.html')).toContain('..steps.html');
                    }
                    expect(currentRun.logger.error).not.toHaveBeenCalled();
                } finally {
                    remove.mockRestore();
                }
            },
        );

        it('finishes pending page and TOC changes when another TOC resolves a conflict', async () => {
            watch.end();
            await promise;
            watch.reset();
            const toc = (hrefs: string[], agent = false) =>
                dump({
                    items: hrefs.map((href) => ({
                        name: href,
                        href,
                        ...(agent && {visibility: 'agent'}),
                    })),
                });
            const source = ['shared.md', 'other.md'];
            const secondaryToc = (agent = false) =>
                dump({
                    items: [
                        {name: 'Shared', href: '../shared.md', ...(agent && {visibility: 'agent'})},
                        {name: 'Unchanged', href: '../unchanged.md'},
                    ],
                });
            await setup('-f md --llms', {
                globs: {'**/toc.yaml': ['toc.yaml', 'second/toc.yaml'] as NormalizedPath[]},
                files: {
                    'toc.yaml': toc(source),
                    'second/toc.yaml': secondaryToc(),
                    'unchanged.md': '# Unchanged\n\nOld body.',
                    'shared.md': '# Shared',
                    'other.md': '# Other',
                },
            });
            const currentRun = run(build);
            const writes = vi.mocked(currentRun.write);
            writes.mockClear();
            await change('./toc.yaml', toc(source, true));
            expect(currentRun.logger.error).toHaveBeenCalled();
            expect(writes).not.toHaveBeenCalled();
            await change('./unrelated.txt', 'unrelated');
            await change('./unchanged.md', '# Unchanged\n\nEdited during TOC conflict.');
            expect(writes).not.toHaveBeenCalled();
            vi.mocked(currentRun.logger.error).mockClear();

            await change('./second/toc.yaml', secondaryToc(true));
            for (const page of source) {
                expect(writes).toHaveBeenCalledWith(
                    join(currentRun.output, page),
                    expect.stringContaining('pageAudience: agent'),
                    true,
                );
            }
            expect(writes).toHaveBeenCalledWith(
                join(currentRun.output, 'toc.yaml'),
                expect.stringContaining('visibility: agent'),
                true,
            );
            for (const file of ['unchanged.md', 'second/llms-full.txt']) {
                expect(writes).toHaveBeenCalledWith(
                    join(currentRun.output, file),
                    expect.stringContaining('Edited during TOC conflict.'),
                    true,
                );
            }
            expect(currentRun.logger.error).not.toHaveBeenCalled();
        });

        it.each(['html', 'md'])(
            'refreshes every LLMS metadata field and only its dependent outputs (%s)',
            async (format) => {
                watch.end();
                await promise;
                watch.reset();
                const initial = {description: 'Initial summary', details: 'Initial details'};
                const toc = (llms: typeof initial | Record<string, string>) =>
                    dump({
                        title: 'Docs',
                        llms,
                        items: [
                            {href: 'index.md'},
                            {include: {path: '_includes/toc.yaml', mode: 'root_merge'}},
                        ],
                    });
                const included = (description: string) =>
                    dump({llms: {description}, items: [{href: '_includes/extra.md'}]});
                await setup(`-f ${format} --llms --ai-md-companions`, {
                    globs: {'**/toc.yaml': ['toc.yaml', 'nested/toc.yaml'] as NormalizedPath[]},
                    files: {
                        'toc.yaml': toc(initial),
                        'index.md': '# Introduction\n\nArticle body.',
                        '_includes/toc.yaml': included('Ignored summary'),
                        '_includes/extra.md': '# Included\n\nIncluded body.',
                        'nested/toc.yaml': dump({items: [{href: 'page.md'}]}),
                        'nested/page.md': '# Nested\n\nNested body.',
                    },
                });
                const currentRun = run(build);
                Object.assign(currentRun.config.llms, {
                    description: 'Default summary',
                    details: 'Default details',
                    url: 'https://example.com/default.txt',
                });
                await register('./index.md', '# Introduction\n\nArticle body.');
                const writes = vi.mocked(currentRun.write);
                const written = (file: string) =>
                    writes.mock.calls.filter(([path]) => path === join(currentRun.output, file));
                const index = () => String(written('llms.txt').at(-1)?.[1]);
                expect(index()).toContain('> Initial summary\n\nInitial details');
                const originalIndex = index();

                for (const [metadata, expectedHeader] of [
                    [
                        {...initial, description: 'Updated summary'},
                        '> Updated summary\n\nInitial details',
                    ],
                    [
                        {...initial, details: 'Updated details'},
                        '> Initial summary\n\nUpdated details',
                    ],
                    [{details: 'Details only'}, '> Default summary\n\nDetails only'],
                    [{description: 'Summary only'}, '> Summary only\n\nDefault details'],
                    [{}, '> Default summary\n\nDefault details'],
                    [{description: '', details: ''}, '# Docs\n\n## Documentation'],
                ] as const) {
                    writes.mockClear();
                    processEntry.mockClear();
                    vi.mocked(currentRun.read).mockClear();
                    await change('./toc.yaml', toc(metadata));

                    expect(index()).toContain(expectedHeader);
                    expect(index().slice(index().indexOf('## Documentation'))).toBe(
                        originalIndex.slice(originalIndex.indexOf('## Documentation')),
                    );
                    expect(written('llms.txt')).toHaveLength(1);
                    expect(written('llms-full.txt')).toHaveLength(0);
                    expect(written('llms-full-agent.txt')).toHaveLength(0);
                    expect(processEntry).not.toHaveBeenCalled();
                    expect(writes.mock.calls.some(([path]) => path.includes('/nested/'))).toBe(
                        false,
                    );
                    expect(currentRun.read).not.toHaveBeenCalledWith(
                        normalizePath(join(currentRun.input, 'index.md')),
                    );
                    expect(currentRun.logger.error).not.toHaveBeenCalled();
                }

                writes.mockClear();
                await change('./toc.yaml', toc({description: '', details: ''}));
                expect(written('llms.txt')).toHaveLength(0);

                writes.mockClear();
                await register('./nested/page.md', '# Nested\n\nNested body.');
                await change(
                    './nested/toc.yaml',
                    dump({llms: {details: 'Nested details'}, items: [{href: 'page.md'}]}),
                );
                expect(String(written('nested/llms.txt').at(-1)?.[1])).toContain(
                    '> Default summary\n\nNested details',
                );
                expect(written('llms.txt')).toHaveLength(0);
                expect(written('nested/llms-full.txt')).toHaveLength(0);
                expect(currentRun.logger.error).not.toHaveBeenCalled();

                writes.mockClear();
                await change('./_includes/toc.yaml', included('Another ignored summary'));
                expect(written('llms.txt')).toHaveLength(0);
                expect(written('llms-full.txt')).toHaveLength(0);
                expect(currentRun.logger.error).not.toHaveBeenCalled();
            },
        );

        it.each(['html', 'md'])(
            'refreshes index links and full corpora after content or TOC structure changes (%s)',
            async (format) => {
                watch.end();
                await promise;
                watch.reset();
                const article =
                    '# Original title\n\n{% include [body](_includes/body.md) %}\n\n' +
                    ':::visibility agent\nAgent body.\n:::\n';
                const toc = (items: string[], description = 'Summary') =>
                    dump({
                        title: 'Docs',
                        llms: {description},
                        items: items.map((href) => ({href})),
                    });
                await setup(`-f ${format} --llms --ai-md-companions`, {
                    globs: {'**/toc.yaml': ['toc.yaml', 'nested/toc.yaml'] as NormalizedPath[]},
                    files: {
                        'toc.yaml': toc(['index.md']),
                        'index.md': article,
                        '_includes/body.md': 'Old body.',
                        'nested/toc.yaml': dump({items: [{href: '../index.md'}]}),
                    },
                });
                const currentRun = run(build);
                const writes = vi.mocked(currentRun.write);
                const content = (file: string) =>
                    String(
                        writes.mock.calls
                            .filter(([path]) => path === join(currentRun.output, file))
                            .at(-1)?.[1],
                    );
                if (format === 'md') {
                    expect(content('llms-full-agent.txt')).toContain('Agent body.');
                }
                writes.mockClear();
                await change('./_includes/body.md', 'New included body.');
                expect(content('llms-full.txt')).toContain('New included body.');
                expect(content('nested/llms-full.txt')).toContain('New included body.');
                writes.mockClear();
                await change('./index.md', '# Updated title\n\nNew body.');
                expect(content('llms.txt')).toContain('[Updated title]');
                expect(content('llms-full.txt')).toContain('New body.');
                expect(content('llms-full.txt')).not.toContain('Old body.');
                if (format === 'md') {
                    expect(currentRun.remove).toHaveBeenCalledWith(
                        join(currentRun.output, 'llms-full-agent.txt'),
                    );
                }

                writes.mockClear();
                await register('./second.md', '# Second\n\nSecond body.');
                await change('./toc.yaml', toc(['index.md', 'second.md'], 'New summary'));
                expect(content('llms.txt')).toContain('> New summary');
                expect(content('llms.txt')).toContain('[Second]');
                expect(content('llms-full.txt')).toContain('New body.');
                expect(content('llms-full.txt')).toContain('Second body.');

                vi.mocked(currentRun.remove).mockClear();
                await change('./toc.yaml', toc([]));
                for (const file of ['llms.txt', 'llms-full.txt', 'llms-full-agent.txt']) {
                    expect(currentRun.remove).toHaveBeenCalledWith(join(currentRun.output, file));
                }
                await change('./toc.yaml', toc(['index.md']));
                vi.mocked(currentRun.remove).mockClear();
                await remove('./toc.yaml');
                for (const file of ['llms.txt', 'llms-full.txt', 'llms-full-agent.txt']) {
                    expect(currentRun.remove).toHaveBeenCalledWith(join(currentRun.output, file));
                }
                expect(currentRun.logger.error).not.toHaveBeenCalled();
            },
        );

        it.each([true, false])(
            'refreshes HTML and Markdown LLMS links without changing entries (enabled: %s)',
            async (enabled) => {
                watch.end();
                await promise;
                watch.reset();
                await setup('--ai-md-companions');

                const currentRun = run(build);
                currentRun.config.llms.enabled = enabled;
                currentRun.config.llms.url = 'https://example.com/default.txt';

                await register('./index.md', '# Introduction');
                await register('./nested/page.md', '# Nested');
                await create(
                    './nested/toc.yaml',
                    dump({
                        llms: {url: 'https://example.com/nested.txt'},
                        items: [{href: 'page.md'}],
                    }),
                );

                const toc = (url?: string, description = 'Summary') =>
                    dump({
                        llms: {url, description},
                        items: [{href: 'index.md'}, {href: 'nested/page.md'}],
                    });
                const expectLinks = (url?: string) => {
                    for (const extension of ['html', 'md']) {
                        const output = vi
                            .mocked(currentRun.write)
                            .mock.calls.find(
                                ([path]) => path === join(currentRun.output, `index.${extension}`),
                            );
                        expect(output, `index.${extension} was rewritten`).toBeDefined();
                        const content = String(output?.[1]);
                        if (url) {
                            expect(content).toContain(
                                extension === 'html'
                                    ? `rel="describedby" href="${url}"`
                                    : `href: ${url}\n    rel: describedby`,
                            );
                        } else {
                            expect(content).not.toContain(
                                extension === 'html' ? 'rel="describedby"' : 'rel: describedby',
                            );
                        }
                    }
                };

                await create('./toc.yaml', toc('https://example.com/first.txt'));
                expectLinks('https://example.com/first.txt');

                for (const [url, expected] of [
                    ['https://example.com/second.txt', 'https://example.com/second.txt'],
                    [undefined, 'https://example.com/default.txt'],
                    ['', enabled ? 'llms.txt' : undefined],
                    ['https://example.com/default.txt', 'https://example.com/default.txt'],
                ]) {
                    processEntry.mockClear();
                    vi.mocked(currentRun.write).mockClear();
                    await change('./toc.yaml', toc(url));

                    expect(processEntry).toHaveBeenCalledExactlyOnceWith('index.md');
                    expectLinks(expected);
                    if (!enabled) {
                        expect(
                            vi
                                .mocked(currentRun.write)
                                .mock.calls.some(([path]) =>
                                    /\/llms(?:-full(?:-agent)?)?\.txt$/.test(normalizePath(path)),
                                ),
                        ).toBe(false);
                    }
                }

                processEntry.mockClear();
                // Removing an override equal to the default, or editing its summary,
                // does not change the page link and must not rebuild pages.
                await change('./toc.yaml', toc(undefined, 'Updated summary'));
                expect(processEntry).not.toHaveBeenCalled();
            },
        );

        it('should handle new empty toc', async () => {
            expect(run(build).toc.relations.hasNode('toc.yaml')).toBe(false);

            hasNode('toc', 'toc.yaml', false);

            await create('./toc.yaml', '{}');

            hasNode('toc', 'toc.yaml', true);
        });

        it('should handle new toc with missed entries', async () => {
            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'index.yaml', false);
            hasNode('entry', 'index.yaml', false);

            await register('./index.yaml', new Error('ENOENT'));
            await create('./toc.yaml', 'href: index.yaml');

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.yaml', true);
            hasNode('entry', 'index.yaml', true);

            await create('./index.yaml', 'links: []');

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.yaml', true);
            hasNode('entry', 'index.yaml', true);
        });

        it('should handle new toc with existed entries', async () => {
            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'index.yaml', false);
            hasNode('entry', 'index.yaml', false);

            await register('./index.yaml', 'links: []');
            await create('./toc.yaml', 'href: index.yaml');

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.yaml', true);
            hasNode('entry', 'index.yaml', true);
        });

        it('should handle new toc update', async () => {
            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'index.yaml', false);
            hasNode('entry', 'index.yaml', false);

            await register('./index.yaml', 'links: []');
            await create('./toc.yaml', '{}');

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.yaml', false);
            hasNode('entry', 'index.yaml', false);

            await change('./toc.yaml', 'href: index.yaml');

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.yaml', true);
            hasNode('entry', 'index.yaml', true);
        });

        it('should handle new toc update to bad', async () => {
            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'index.md', false);
            hasNode('entry', 'index.md', false);

            await register('./index.md', 'md');
            await create('./toc.yaml', 'href: index.md');

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.md', true);
            hasNode('entry', 'index.md', true);

            await change('./toc.yaml', '<>');

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.md', false);
            hasNode('entry', 'index.md', false);

            await change('./toc.yaml', 'href: index.md');

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.md', true);
            hasNode('entry', 'index.md', true);
        });

        it('should handle bad toc', async () => {
            hasNode('toc', 'toc.yaml', false);

            await create('./toc.yaml', '<>');

            hasNode('toc', 'toc.yaml', true);
        });

        it('should handle bad toc update to valid', async () => {
            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'index.yaml', false);
            hasNode('entry', 'index.yaml', false);

            await register('./index.yaml', 'links: []');
            await create('./toc.yaml', '<>');

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.yaml', false);
            hasNode('entry', 'index.yaml', false);

            await change('./toc.yaml', 'href: index.yaml');

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.yaml', true);
            hasNode('entry', 'index.yaml', true);
        });

        it('should handle bad toc update to bad', async () => {
            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'index.yaml', false);
            hasNode('entry', 'index.yaml', false);

            await register('./index.yaml', 'links: []');
            await create('./toc.yaml', '<>');

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.yaml', false);
            hasNode('entry', 'index.yaml', false);

            await change('./toc.yaml', '<<>>');

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.yaml', false);
            hasNode('entry', 'index.yaml', false);
        });

        it('should handle toc update source', async () => {
            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'toc-i.yaml', false);
            hasNode('toc', 'index.md', false);
            hasNode('toc', 'about.md', false);
            hasNode('entry', 'index.md', false);
            hasNode('entry', 'about.md', false);

            await register('./index.md', 'md');
            await register('./about.md', 'md');
            await register(
                './toc-i.yaml',
                dedent`
                    items:
                      - href: index.md
                `,
            );
            await create(
                './toc.yaml',
                dedent`
                    items:
                      - include:
                          path: toc-i.yaml
                          mode: link
                `,
            );

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'toc-i.yaml', true);
            depends('toc', 'toc.yaml', 'toc-i.yaml');
            hasNode('toc', 'index.md', true);
            hasNode('toc', 'about.md', false);
            hasNode('entry', 'index.md', true);
            hasNode('entry', 'about.md', false);

            await change(
                './toc-i.yaml',
                dedent`
                    items:
                      - href: index.md
                      - href: about.md
                `,
            );

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'toc-i.yaml', true);
            depends('toc', 'toc.yaml', 'toc-i.yaml');
            hasNode('toc', 'index.md', true);
            hasNode('toc', 'about.md', true);
            hasNode('entry', 'index.md', true);
            hasNode('entry', 'about.md', true);

            await change(
                './toc-i.yaml',
                dedent`
                    items:
                      - href: index.md
                `,
            );

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'toc-i.yaml', true);
            depends('toc', 'toc.yaml', 'toc-i.yaml');
            hasNode('toc', 'index.md', true);
            hasNode('toc', 'about.md', false);
            hasNode('entry', 'index.md', true);
            hasNode('entry', 'about.md', false);
        });

        it('should handle toc update includer source', async () => {
            const service = run(build).toc;
            getTocHooks(service)
                .Includer.for('mock-openapi')
                .tapPromise('Tests', async (_rawtoc, options) => {
                    const input = normalizePath(options.input);
                    service.relations.addNode(input, {type: 'source', data: undefined});
                    service.relations.addDependency('toc.yaml', input);

                    const file = normalizePath(join(run(build).input, options.input));
                    const content = await run(build).read(file as AbsolutePath);

                    return load(content) as RawToc;
                });

            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'openapi-spec.yaml', false);
            hasNode('toc', 'methodA.md', false);
            hasNode('toc', 'methodB.md', false);

            await register('./openapi/methodA.md', 'md');
            await register('./openapi/methodB.md', 'md');
            await register(
                './openapi-spec.yaml',
                dedent`
                    items:
                      - href: methodA.md
                `,
            );
            await create(
                './toc.yaml',
                dedent`
                    items:
                      - include:
                          path: openapi
                          includers:
                            - name: mock-openapi
                              input: openapi-spec.yaml
                `,
            );

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'openapi-spec.yaml', true);
            hasNode('toc', 'openapi/methodA.md', true);
            hasNode('toc', 'openapi/methodB.md', false);
            depends('toc', 'toc.yaml', 'openapi-spec.yaml', true);
            depends('toc', 'toc.yaml', 'openapi/methodA.md', true);
            depends('toc', 'toc.yaml', 'openapi/methodB.md', false);

            await change(
                './openapi-spec.yaml',
                dedent`
                    items:
                      - href: methodA.md
                      - href: methodB.md
                `,
            );

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'openapi-spec.yaml', true);
            hasNode('toc', 'openapi/methodA.md', true);
            hasNode('toc', 'openapi/methodB.md', true);
            depends('toc', 'toc.yaml', 'openapi-spec.yaml', true);
            depends('toc', 'toc.yaml', 'openapi/methodA.md', true);
            depends('toc', 'toc.yaml', 'openapi/methodB.md', true);

            await change(
                './openapi-spec.yaml',
                dedent`
                    items:
                      - href: methodB.md
                `,
            );

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'openapi-spec.yaml', true);
            hasNode('toc', 'openapi/methodA.md', false);
            hasNode('toc', 'openapi/methodB.md', true);
            depends('toc', 'toc.yaml', 'openapi-spec.yaml', true);
            depends('toc', 'toc.yaml', 'openapi/methodA.md', false);
            depends('toc', 'toc.yaml', 'openapi/methodB.md', true);
        });

        it('should handle toc source detach', async () => {
            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'toc-i.yaml', false);
            hasNode('toc', 'inner/index.md', false);
            hasNode('toc', 'about.md', false);
            hasNode('entry', 'inner/index.md', false);
            hasNode('entry', 'about.md', false);

            await register('./inner/index.md', 'md');
            await register('./about.md', 'md');
            await register(
                './inner/toc.yaml',
                dedent`
                    items:
                      - href: index.md
                `,
            );
            await create(
                './toc.yaml',
                dedent`
                    items:
                      - href: about.md
                      - include:
                          path: inner/toc.yaml
                          mode: link
                `,
            );

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'inner/toc.yaml', true);
            depends('toc', 'toc.yaml', 'inner/toc.yaml');
            hasNode('toc', 'inner/index.md', true);
            hasNode('toc', 'about.md', true);
            hasNode('entry', 'inner/index.md', true);
            hasNode('entry', 'about.md', true);

            await change('./toc.yaml', '<>');

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'inner/toc.yaml', true);
            depends('toc', 'toc.yaml', 'inner/toc.yaml', false);
            hasNode('toc', 'inner/index.md', true);
            hasNode('toc', 'about.md', false);
            hasNode('entry', 'inner/index.md', true);
            hasNode('entry', 'about.md', false);
        });

        it('should handle simple toc remove', async () => {
            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'index.md', false);
            hasNode('toc', 'about.md', false);
            hasNode('entry', 'index.md', false);
            hasNode('entry', 'about.md', false);

            await register('./index.md', 'md');
            await register('./about.md', 'md');
            await create(
                './toc.yaml',
                dedent`
                    items:
                      - href: index.md
                      - href: about.md
                `,
            );

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.md', true);
            hasNode('toc', 'about.md', true);
            hasNode('entry', 'index.md', true);
            hasNode('entry', 'about.md', true);
            depends('toc', 'toc.yaml', 'index.md', true);
            depends('toc', 'toc.yaml', 'about.md', true);

            await remove('./toc.yaml');

            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'index.md', false);
            hasNode('toc', 'about.md', false);
            hasNode('entry', 'index.md', false);
            hasNode('entry', 'about.md', false);
            depends('toc', 'toc.yaml', 'index.md', false);
            depends('toc', 'toc.yaml', 'about.md', false);
        });

        it('should handle toc with subtoc remove', async () => {
            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'inner/toc.yaml', false);
            hasNode('toc', 'index.md', false);
            hasNode('toc', 'inner/about.md', false);
            hasNode('entry', 'index.md', false);
            hasNode('entry', 'inner/about.md', false);

            await register('./index.md', 'md');
            await register('./inner/about.md', 'md');
            await register(
                './inner/toc.yaml',
                dedent`
                    items:
                      - href: about.md
                `,
            );
            await create(
                './toc.yaml',
                dedent`
                    items:
                      - href: index.md
                      - include: {mode: 'link', path: './inner/toc.yaml'}
                `,
            );

            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'inner/toc.yaml', true);
            hasNode('toc', 'index.md', true);
            hasNode('toc', 'inner/about.md', true);
            hasNode('entry', 'index.md', true);
            hasNode('entry', 'inner/about.md', true);
            depends('toc', 'toc.yaml', 'inner/toc.yaml', true);
            depends('toc', 'toc.yaml', 'index.md', true);
            depends('toc', 'toc.yaml', 'inner/about.md', true);
            nodeData('toc', 'toc.yaml', {type: 'toc'});
            nodeData('toc', 'inner/toc.yaml', {type: 'source'});

            await remove('./toc.yaml');

            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'inner/toc.yaml', true);
            hasNode('toc', 'index.md', false);
            hasNode('toc', 'inner/about.md', true);
            hasNode('entry', 'index.md', false);
            hasNode('entry', 'inner/about.md', true);
            depends('toc', 'toc.yaml', 'inner/toc.yaml', false);
            depends('toc', 'toc.yaml', 'index.md', false);
            depends('toc', 'toc.yaml', 'inner/about.md', false);
            depends('toc', 'inner/toc.yaml', 'inner/about.md', true);
            nodeData('toc', 'inner/toc.yaml', {type: 'toc'});
        });
    });

    describe('vars', () => {
        it('should handle new empty preset', async () => {
            hasNode('vars', 'presets.yaml', false);

            await create('./presets.yaml', '');

            hasNode('vars', 'presets.yaml', true);
        });

        it('should handle entry dependency after preset', async () => {
            hasNode('vars', 'presets.yaml', false);
            hasNode('vars', 'presets.yaml#default.var', false);
            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'index.md', false);
            hasNode('entry', 'index.md', false);

            await register('./index.md', 'Title {{var}}');
            await create(
                './presets.yaml',
                dedent`
                default:
                    var: value
            `,
            );
            await create('./toc.yaml', 'href: index.md');

            hasNode('vars', 'presets.yaml', true);
            hasNode('vars', 'presets.yaml#default.var', true);
            hasNode('vars', 'index.md', true);
            depends('vars', 'index.md', 'presets.yaml#default.var');
            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.md', true);
            hasNode('entry', 'index.md', true);
        });

        it('should handle entry dependency before preset', async () => {
            hasNode('vars', 'presets.yaml', false);
            hasNode('vars', 'presets.yaml#default.var', false);
            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'index.md', false);
            hasNode('entry', 'index.md', false);

            await register('./index.md', 'Title {{var}}');
            await create('./toc.yaml', 'href: index.md');
            await create(
                './presets.yaml',
                dedent`
                default:
                    var: value
            `,
            );

            hasNode('vars', 'presets.yaml', true);
            hasNode('vars', 'presets.yaml#default.var', true);
            hasNode('vars', 'index.md', true);
            depends('vars', 'index.md', 'presets.yaml#default.var');
            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.md', true);
            hasNode('entry', 'index.md', true);
        });

        it('should handle deep value', async () => {
            hasNode('vars', 'presets.yaml', false);
            hasNode('vars', 'presets.yaml#default.deep.deep.deep.var', false);
            hasNode('toc', 'toc.yaml', false);
            hasNode('toc', 'index.md', false);
            hasNode('entry', 'index.md', false);

            await register('./index.md', 'Title {{deep.deep.deep.var}}');
            await create('./toc.yaml', 'href: index.md');
            await create(
                './presets.yaml',
                dedent`
                default:
                  deep:
                    deep:
                      deep:
                        var: value
            `,
            );

            hasNode('vars', 'presets.yaml', true);
            hasNode('vars', 'presets.yaml#default.deep.deep.deep.var', true);
            hasNode('vars', 'index.md', true);
            depends('vars', 'index.md', 'presets.yaml#default.deep.deep.deep.var');
            hasNode('toc', 'toc.yaml', true);
            hasNode('toc', 'index.md', true);
            hasNode('entry', 'index.md', true);
            expect(processEntry).toBeCalledWith('index.md');
        });

        it('should handle preset update', async () => {
            expect(processEntry).not.toBeCalled();

            await register('./index.md', 'Title {{var}}');
            await register(
                './presets.yaml',
                dedent`
                default:
                    var: value
            `,
            );
            await create('./toc.yaml', 'href: index.md');

            expect(processEntry).toBeCalledTimes(1);

            await change(
                './presets.yaml',
                dedent`
                default:
                    var: value2
            `,
            );

            expect(processEntry).toBeCalledTimes(2);
        });

        it('should handle deep presets', async () => {
            expect(processEntry).not.toBeCalled();

            await register('./deep/index.md', 'Title {{var}}');
            await register(
                './presets.yaml',
                dedent`
                default:
                    var: value
            `,
            );
            await register(
                './deep/presets.yaml',
                dedent`
                default:
                    var: value2
            `,
            );
            await create('./toc.yaml', 'href: deep/index.md');

            expect(processEntry).toBeCalledTimes(1);

            await change(
                './presets.yaml',
                dedent`
                default:
                    var: value3
            `,
            );

            expect(processEntry).toBeCalledTimes(1);

            await change(
                './deep/presets.yaml',
                dedent`
                default:
                    var: value4
            `,
            );

            expect(processEntry).toBeCalledTimes(2);
        });

        it('should handle bubbled value with deep presets', async () => {
            expect(processEntry).not.toBeCalled();

            await register('./deep/index.md', 'Title {{var1}}');
            await create(
                './presets.yaml',
                dedent`
                default:
                    var1: value
            `,
            );
            await create(
                './deep/presets.yaml',
                dedent`
                default:
                    var2: value2
            `,
            );
            await create('./toc.yaml', 'href: deep/index.md');

            expect(processEntry).toBeCalledTimes(1);

            await change(
                './presets.yaml',
                dedent`
                default:
                    var1: value3
            `,
            );

            expect(processEntry).toBeCalledTimes(2);

            await change(
                './deep/presets.yaml',
                dedent`
                default:
                    var2: value4
            `,
            );

            expect(processEntry).toBeCalledTimes(2);
        });

        it('should handle values in multiple presets', async () => {
            expect(processEntry).not.toBeCalled();

            await register('./deep/index.md', 'Title {{var1}} {{var2}}');
            await create(
                './presets.yaml',
                dedent`
                default:
                    var1: value
            `,
            );
            await create(
                './deep/presets.yaml',
                dedent`
                default:
                    var2: value2
            `,
            );
            await create('./toc.yaml', 'href: deep/index.md');

            expect(processEntry).toBeCalledTimes(1);

            await change(
                './presets.yaml',
                dedent`
                default:
                    var1: value3
            `,
            );

            expect(processEntry).toBeCalledTimes(2);

            await change(
                './deep/presets.yaml',
                dedent`
                default:
                    var2: value4
            `,
            );

            expect(processEntry).toBeCalledTimes(3);
        });

        it('should handle addition override in presets', async () => {
            expect(processEntry).not.toBeCalled();

            await register('./deep/deep/index.md', 'Title {{deep.deep.var}}');
            await create(
                './presets.yaml',
                dedent`
                default:
                  deep:
                    deep:
                      var: value
            `,
            );
            await create(
                './deep/presets.yaml',
                dedent`
                default:
                    var: value2
            `,
            );
            await create(
                './deep/deep/presets.yaml',
                dedent`
                default:
                    var: value2
            `,
            );
            await create('./toc.yaml', 'href: deep/deep/index.md');

            expect(processEntry).toBeCalledTimes(1);
            depends('vars', 'deep/deep/index.md', 'presets.yaml#default.deep.deep.var');
            depends('vars', 'deep/deep/index.md', 'deep/presets.yaml#default.deep.deep.var', false);

            await change(
                './deep/presets.yaml',
                dedent`
                default:
                  deep:
                    deep:
                      var: value2
            `,
            );

            expect(processEntry).toBeCalledTimes(2);
            depends('vars', 'deep/deep/index.md', 'presets.yaml#default.deep.deep.var', false);
            depends('vars', 'deep/deep/index.md', 'deep/presets.yaml#default.deep.deep.var');

            await change(
                './presets.yaml',
                dedent`
                default:
                  var: value
            `,
            );

            expect(processEntry).toBeCalledTimes(2);
            depends('vars', 'deep/deep/index.md', 'presets.yaml#default.deep.deep.var', false);
            depends('vars', 'deep/deep/index.md', 'deep/presets.yaml#default.deep.deep.var');

            await change(
                './deep/presets.yaml',
                dedent`
                default:
                  var: value
            `,
            );

            expect(processEntry).toBeCalledTimes(3);
            depends('vars', 'deep/deep/index.md', 'missed#default.deep', true);
            depends('vars', 'deep/deep/index.md', 'presets.yaml#default.deep.deep.var', false);
            depends('vars', 'deep/deep/index.md', 'deep/presets.yaml#default.deep.deep.var', false);

            await change(
                './deep/presets.yaml',
                dedent`
                default:
                  deep:
                    deep:
                      var: value2
            `,
            );

            expect(processEntry).toBeCalledTimes(4);
            depends('vars', 'deep/deep/index.md', 'missed#default.deep', false);
            depends('vars', 'deep/deep/index.md', 'presets.yaml#default.deep.deep.var', false);
            depends('vars', 'deep/deep/index.md', 'deep/presets.yaml#default.deep.deep.var', true);
        });

        it('should handle deletion override in presets', async () => {
            expect(processEntry).not.toBeCalled();

            await register('./deep/deep/index.md', 'Title {{deep.deep.var}}');
            await create(
                './presets.yaml',
                dedent`
                default:
                  deep:
                    deep:
                      var: value
            `,
            );
            await create(
                './deep/presets.yaml',
                dedent`
                default:
                  deep:
                    deep:
                      var: value
            `,
            );
            await create(
                './deep/deep/presets.yaml',
                dedent`
                default:
                  deep:
                    deep:
                      var: value
            `,
            );
            await create('./toc.yaml', 'href: deep/deep/index.md');

            expect(processEntry).toBeCalledTimes(1);
            depends('vars', 'deep/deep/index.md', 'presets.yaml#default.deep.deep.var', false);
            depends('vars', 'deep/deep/index.md', 'deep/presets.yaml#default.deep.deep.var', false);
            depends(
                'vars',
                'deep/deep/index.md',
                'deep/deep/presets.yaml#default.deep.deep.var',
                true,
            );

            await change(
                './deep/deep/presets.yaml',
                dedent`
                default:
                  var: value
            `,
            );

            expect(processEntry).toBeCalledTimes(2);
            depends('vars', 'deep/deep/index.md', 'presets.yaml#default.deep.deep.var', false);
            depends('vars', 'deep/deep/index.md', 'deep/presets.yaml#default.deep.deep.var', true);
            depends(
                'vars',
                'deep/deep/index.md',
                'deep/deep/presets.yaml#default.deep.deep.var',
                false,
            );

            await change(
                './deep/presets.yaml',
                dedent`
                default:
                  var: value
            `,
            );

            expect(processEntry).toBeCalledTimes(3);
            depends('vars', 'deep/deep/index.md', 'presets.yaml#default.deep.deep.var', true);
            depends('vars', 'deep/deep/index.md', 'deep/presets.yaml#default.deep.deep.var', false);
            depends(
                'vars',
                'deep/deep/index.md',
                'deep/deep/presets.yaml#default.deep.deep.var',
                false,
            );
        });

        it('should handle configured scope change', async () => {
            expect(processEntry).not.toBeCalled();

            await register('./deep/deep/index.md', 'Title {{deep.deep.var}}');
            await create(
                './presets.yaml',
                dedent`
                    default:
                      deep:
                        deep:
                          var: value
                `,
            );
            await create(
                './deep/presets.yaml',
                dedent`
                    default:
                      deep:
                        deep:
                          var: value
                `,
            );
            await create(
                './deep/deep/presets.yaml',
                dedent`
                    default:
                      deep:
                        deep:
                          var: value
                `,
            );
            await create('./toc.yaml', 'href: deep/deep/index.md');

            expect(processEntry).toBeCalledTimes(1);
            depends('vars', 'deep/deep/index.md', 'presets.yaml#default.deep.deep.var', false);
            depends('vars', 'deep/deep/index.md', 'deep/presets.yaml#default.deep.deep.var', false);
            depends(
                'vars',
                'deep/deep/index.md',
                'deep/deep/presets.yaml#default.deep.deep.var',
                true,
            );
            depends(
                'vars',
                'deep/deep/index.md',
                'deep/deep/presets.yaml#internal.deep.deep.var',
                false,
            );

            await change(
                './deep/deep/presets.yaml',
                dedent`
                    default:
                      deep:
                        deep:
                          var: value
                    internal:
                      deep:
                        deep:
                          var: value
                `,
            );

            expect(processEntry).toBeCalledTimes(2);
            depends('vars', 'deep/deep/index.md', 'presets.yaml#default.deep.deep.var', false);
            depends('vars', 'deep/deep/index.md', 'deep/presets.yaml#default.deep.deep.var', false);
            depends(
                'vars',
                'deep/deep/index.md',
                'deep/deep/presets.yaml#default.deep.deep.var',
                false,
            );
            depends(
                'vars',
                'deep/deep/index.md',
                'deep/deep/presets.yaml#internal.deep.deep.var',
                true,
            );

            await change(
                './deep/deep/presets.yaml',
                dedent`
                    default:
                      deep:
                        deep:
                          var: value
                `,
            );

            expect(processEntry).toBeCalledTimes(3);
            depends('vars', 'deep/deep/index.md', 'presets.yaml#default.deep.deep.var', false);
            depends('vars', 'deep/deep/index.md', 'deep/presets.yaml#default.deep.deep.var', false);
            depends(
                'vars',
                'deep/deep/index.md',
                'deep/deep/presets.yaml#default.deep.deep.var',
                true,
            );
            depends(
                'vars',
                'deep/deep/index.md',
                'deep/deep/presets.yaml#internal.deep.deep.var',
                false,
            );
        });

        it('should handle simple presets remove', async () => {
            await register('./index.md', 'Title {{var}}');
            await create(
                './presets.yaml',
                dedent`
                    default:
                      var: value
                `,
            );
            await create('./toc.yaml', 'href: index.md');

            expect(processEntry).toBeCalledTimes(1);
            expect(processEntry).toBeCalledWith('index.md');
            hasNode('vars', 'presets.yaml', true);
            depends('vars', 'index.md', 'presets.yaml#default.var', true);

            await remove('./presets.yaml');

            expect(processEntry).toBeCalledTimes(2);
            hasNode('vars', 'presets.yaml', false);
            depends('vars', 'index.md', 'missed#default.var', true);
        });

        it('should handle useless presets remove', async () => {
            await register('./index.md', 'Title');
            await create(
                './presets.yaml',
                dedent`
                    default:
                      var: value
                `,
            );
            await create('./toc.yaml', 'href: index.md');

            expect(processEntry).toBeCalledTimes(1);
            expect(processEntry).toBeCalledWith('index.md');
            hasNode('vars', 'presets.yaml', true);
            depends('vars', 'index.md', 'missed#default.var', false);
            depends('vars', 'index.md', 'presets.yaml#default.var', false);

            await remove('./presets.yaml');

            expect(processEntry).toBeCalledTimes(1);
            hasNode('vars', 'presets.yaml', false);
            depends('vars', 'index.md', 'missed#default.var', false);
            depends('vars', 'index.md', 'presets.yaml#default.var', false);
        });

        it('should handle deep presets remove', async () => {
            await register('./deep/index.md', 'Title {{var}}');
            await create(
                './presets.yaml',
                dedent`
                    default:
                      var: value
                `,
            );
            await create(
                './deep/presets.yaml',
                dedent`
                    default:
                      var: value
                `,
            );
            await create('./toc.yaml', 'href: deep/index.md');

            expect(processEntry).toBeCalledTimes(1);
            expect(processEntry).toBeCalledWith('deep/index.md');
            hasNode('vars', 'presets.yaml', true);
            hasNode('vars', 'deep/presets.yaml', true);
            depends('vars', 'deep/index.md', 'deep/presets.yaml#default.var', true);

            await remove('./deep/presets.yaml');

            expect(processEntry).toBeCalledTimes(2);
            hasNode('vars', 'presets.yaml', true);
            hasNode('vars', 'deep/presets.yaml', false);
            depends('vars', 'deep/index.md', 'presets.yaml#default.var', true);
        });
    });

    describe('entry', () => {
        it.each(['page', 'include', 'preset'] as const)(
            'refreshes cached anchor diagnostics after a %s changes',
            async (source) => {
                const warnings = vi.spyOn(run(build).logger, 'warn');
                const errors = vi.spyOn(run(build).logger, 'error');
                const link = '[Link](target.md#old)';
                await register('./index.md', link);
                let changedFile: RelativePath = './target.md';
                let original = '## Old';
                let updated = '## New';

                if (source === 'include') {
                    changedFile = './heading.md';
                    await register('./heading.md', original);
                    await register('./target.md', '{% include [heading](./heading.md) %}');
                } else if (source === 'preset') {
                    changedFile = './presets.yaml';
                    original = 'default:\n  heading: Old';
                    updated = 'default:\n  heading: New';
                    await create(changedFile, original);
                    await register('./target.md', '## {{ heading }}');
                } else {
                    await register(changedFile, original);
                }

                await create(
                    './toc.yaml',
                    'href: index.md\nitems:\n  - name: Target\n    href: target.md',
                );
                expect(errors).not.toHaveBeenCalled();
                expect(warnings).not.toHaveBeenCalledWith(expect.stringContaining('YFM025'));
                warnings.mockClear();

                await change(changedFile, updated);
                expect(errors).not.toHaveBeenCalled();
                expect(warnings).toHaveBeenCalledWith(expect.stringContaining('YFM025'));
                warnings.mockClear();

                await change(changedFile, original);
                expect(errors).not.toHaveBeenCalled();
                expect(warnings).not.toHaveBeenCalledWith(expect.stringContaining('YFM025'));
            },
        );

        it('refreshes link reachability after TOC removal and restoration', async () => {
            const errors = vi.spyOn(run(build).logger, 'error');
            const toc = 'href: index.md\nitems:\n  - name: Target\n    href: target.md';
            await register('./index.md', '[Link](target.md#old)');
            await register('./target.md', '## Old');
            await create('./toc.yaml', toc);
            expect(errors).not.toHaveBeenCalled();

            await change('./toc.yaml', 'href: index.md');
            await change('./index.md', '[Updated link](target.md#old)');
            expect(errors).toHaveBeenCalledWith(expect.stringContaining('YFM003'));
            errors.mockClear();

            await change('./toc.yaml', toc);
            await change('./index.md', '[Restored link](target.md#old)');
            expect(errors).not.toHaveBeenCalled();
        });

        it('reports missing target files until they are restored', async () => {
            const errors = vi.spyOn(run(build).logger, 'error');
            const warnings = vi.spyOn(run(build).logger, 'warn');
            await register('./index.md', '[Link](target.md#old)');
            await register('./target.md', '## Old');
            await create(
                './toc.yaml',
                'href: index.md\nitems:\n  - name: Target\n    href: target.md',
            );
            expect(errors).not.toHaveBeenCalled();
            expect(warnings).not.toHaveBeenCalledWith(expect.stringContaining('YFM025'));

            await remove('./target.md');
            await change('./index.md', '[Missing link](target.md#old)');
            expect(errors).toHaveBeenCalledWith(expect.stringContaining('YFM003'));
            expect(warnings).not.toHaveBeenCalledWith(expect.stringContaining('YFM025'));
            errors.mockClear();

            await create('./target.md', '## Old');
            await change('./index.md', '[Restored link](target.md#old)');
            expect(errors).not.toHaveBeenCalled();
            expect(warnings).not.toHaveBeenCalledWith(expect.stringContaining('YFM025'));
        });

        it('should handle entry update', async () => {
            expect(processEntry).not.toBeCalled();

            await register('./index.md', 'Title');
            await create('./toc.yaml', 'href: index.md');
            expect(processEntry).toBeCalledTimes(1);

            await change('./index.md', 'Title 2');
            expect(processEntry).toBeCalledTimes(2);
        });

        it.each([
            ['inline', '[Link](target.md#old)'],
            ['reference-style', '[Link][target]\n\n[target]: target.md#old'],
        ])('rebuilds a page with a %s fragment link when its target changes', async (_, link) => {
            await register('./index.md', link);
            await register('./target.md', '## Old');
            await create(
                './toc.yaml',
                'href: index.md\nitems:\n  - name: Target\n    href: target.md',
            );

            depends('entry', 'index.md', 'target.md');
            processEntry.mockClear();

            await change('./target.md', '## New');

            expect(processEntry).toHaveBeenCalledWith('index.md');
            depends('entry', 'index.md', 'target.md');

            await change('./index.md', 'No link');
            depends('entry', 'index.md', 'target.md', false);
            processEntry.mockClear();

            await change('./target.md', '## Newer');
            expect(processEntry).not.toHaveBeenCalledWith('index.md');
        });

        it('does not treat a reference image definition as a Markdown source', async () => {
            await register('./index.md', '![Image][asset]\n\n[asset]: image.png');
            await register('./image.png', 'image-data');
            await create('./toc.yaml', 'href: index.md');

            expect(run(build).entry.isSource(normalizePath('image.png'))).toBe(false);
        });

        it('should handle entry include update', async () => {
            expect(processEntry).not.toBeCalled();

            await register('./index.md', '{% include [](./include1.md) %}');
            await register('./include1.md', 'Title 1');
            await register('./include2.md', 'Title 2');
            await create('./toc.yaml', 'href: index.md');
            expect(processEntry).toBeCalledTimes(1);

            await change('./include1.md', 'Title 3');
            expect(processEntry).toBeCalledTimes(2);

            await change('./include2.md', 'Title 3');
            expect(processEntry).toBeCalledTimes(2);
        });

        it('should rebuild an entry when an included code file changes', async () => {
            await register('./index.md', "{% code './example.ts' %}");
            await register('./example.ts', 'const value = 1;');
            await create('./toc.yaml', 'href: index.md');

            depends('entry', 'index.md', 'example.ts');
            nodeData('entry', 'example.ts', {type: 'source'});
            expect(processEntry).toBeCalledTimes(1);

            await change('./example.ts', 'const value = 2;');

            expect(processEntry).toBeCalledTimes(2);
            expect(processEntry).toHaveBeenLastCalledWith('index.md');
        });

        it('should refresh cached code regions and track both file candidates', async () => {
            await register('./index.md', "{% code './example.ts#r' %}");
            await register('./example.ts#r', Object.assign(new Error('ENOENT'), {code: 'ENOENT'}));
            await register('./example.ts', '// #region r\nold();\n// #endregion');
            const nativeSourcePath = join(run(build).input, 'example.ts') as AbsolutePath;
            expect(await run(build).read(nativeSourcePath)).toContain('old();');
            await create('./toc.yaml', 'href: index.md');

            depends('entry', 'index.md', 'example.ts');
            expect(await run(build).markdown.load('index.md' as RelativePath)).toContain('old();');
            await change('./example.ts', '// [START r]\nnew();\n// [END r]');
            const content = await run(build).markdown.load('index.md' as RelativePath);
            expect(content).toContain('new();');
            expect(content).not.toContain('old();');
            expect(processEntry).toBeCalledTimes(2);
        });

        it('should refresh literal-path precedence when a hash-containing file is created or removed', async () => {
            await register('./index.md', "{% code './example.ts#r' %}");
            await register('./example.ts#r', Object.assign(new Error('ENOENT'), {code: 'ENOENT'}));
            await register('./example.ts', '// #region r\nregion();\n// #endregion');
            await create('./toc.yaml', 'href: index.md');
            expect(await run(build).markdown.load('index.md' as RelativePath)).toContain(
                'region();',
            );
            depends('entry', 'index.md', 'example.ts#r');
            await create('./example.ts#r', 'literal();');
            expect(await run(build).markdown.load('index.md' as RelativePath)).toContain(
                'literal();',
            );
            await remove('./example.ts#r');
            expect(await run(build).markdown.load('index.md' as RelativePath)).toContain(
                'region();',
            );
            expect(processEntry).toBeCalledTimes(3);
        });

        it('should handle asset change without releasing markdown includes', async () => {
            expect(processEntry).not.toBeCalled();

            await register('./index.md', '![alt](./image.png)\n{% include [](./include1.md) %}');
            await register('./include1.md', 'Title 1');
            await register('./image.png', 'binary-image-data');
            await create('./toc.yaml', 'href: index.md');
            expect(processEntry).toBeCalledTimes(1);

            // Check that image is properly tracked as asset
            hasNode('entry', 'index.md', true);
            hasNode('entry', 'image.png', true);
            hasNode('entry', 'include1.md', true);
            depends('entry', 'index.md', 'image.png', true);
            depends('entry', 'index.md', 'include1.md', true);
            nodeData('entry', 'image.png', {type: 'resource'});

            // Mock the release method to verify it's not called for assets
            const releaseIncludeSpy = vi.spyOn(run(build).entry, 'release');

            await change('./image.png', 'updated-binary-image-data');

            // Entry should be reprocessed when asset changes
            expect(processEntry).toBeCalledTimes(2);
            expect(processEntry).toHaveBeenLastCalledWith('index.md');

            // Verify that release was not called for asset files
            // (because isAssetChange check should prevent this)
            expect(releaseIncludeSpy).not.toHaveBeenCalledWith('image.png', 'index.md');
        });

        it('should handle multiple asset types', async () => {
            expect(processEntry).not.toBeCalled();

            await register(
                './index.md',
                dedent`
                ---
                script:
                  - test.js
                style:
                  - test.css
                ---
                # Title
                ![png](./image.png)
                ![jpg](./photo.jpg)
                ![svg](./icon.svg)
                ![webp](./modern.webp)
            `,
            );
            await register('./image.png', 'png-data');
            await register('./photo.jpg', 'jpg-data');
            await register('./icon.svg', '<svg></svg>');
            await register('./modern.webp', 'webp-data');
            await register('./test.js', 'js-data');
            await register('./test.css', 'css-data');
            await create('./toc.yaml', 'href: index.md');
            expect(processEntry).toBeCalledTimes(1);

            // Verify all assets are tracked
            hasNode('entry', 'index.md', true);
            hasNode('entry', 'image.png', true);
            hasNode('entry', 'photo.jpg', true);
            hasNode('entry', 'icon.svg', true);
            hasNode('entry', 'modern.webp', true);

            depends('entry', 'index.md', 'image.png', true);
            depends('entry', 'index.md', 'photo.jpg', true);
            depends('entry', 'index.md', 'icon.svg', true);
            depends('entry', 'index.md', 'modern.webp', true);

            nodeData('entry', 'image.png', {type: 'resource'});
            nodeData('entry', 'photo.jpg', {type: 'resource'});
            nodeData('entry', 'icon.svg', {type: 'resource'});
            nodeData('entry', 'modern.webp', {type: 'resource'});
            nodeData('entry', 'test.js', {type: 'resource'});
            nodeData('entry', 'test.css', {type: 'resource'});

            // Change each asset and verify entry is reprocessed
            await change('./image.png', 'updated-png-data');
            expect(processEntry).toBeCalledTimes(2);

            await change('./photo.jpg', 'updated-jpg-data');
            expect(processEntry).toBeCalledTimes(3);

            await change('./icon.svg', '<svg><circle/></svg>');
            expect(processEntry).toBeCalledTimes(4);

            await change('./modern.webp', 'updated-webp-data');
            expect(processEntry).toBeCalledTimes(5);
        });

        it('should handle asset removal', async () => {
            expect(processEntry).not.toBeCalled();

            await register('./index.md', '![alt](./image.png)');
            await register('./image.png', 'binary-data');
            await create('./toc.yaml', 'href: index.md');
            expect(processEntry).toBeCalledTimes(1);

            hasNode('entry', 'index.md', true);
            hasNode('entry', 'image.png', true);
            depends('entry', 'index.md', 'image.png', true);

            await remove('./image.png');

            // Entry should be reprocessed when asset is removed
            expect(processEntry).toBeCalledTimes(2);
            expect(processEntry).toHaveBeenLastCalledWith('index.md');
        });

        it('should differentiate between asset and markdown file changes', async () => {
            expect(processEntry).not.toBeCalled();

            await register(
                './index.md',
                dedent`
                ![alt](./image.png)
                {% include [](./include.md) %}
            `,
            );
            await register('./image.png', 'binary-data');
            await register('./include.md', 'Include content');
            await create('./toc.yaml', 'href: index.md');
            expect(processEntry).toBeCalledTimes(1);

            // Verify both dependencies exist with correct types
            hasNode('entry', 'index.md', true);
            hasNode('entry', 'image.png', true);
            hasNode('entry', 'include.md', true);
            nodeData('entry', 'image.png', {type: 'resource'});

            const releaseIncludeSpy = vi.spyOn(run(build).entry, 'release');

            // Change asset - should not release includes
            await change('./image.png', 'updated-binary-data');
            expect(processEntry).toBeCalledTimes(2);
            expect(releaseIncludeSpy).not.toHaveBeenCalledWith('image.png', 'index.md');

            // Change markdown include - should release includes normally
            await change('./include.md', 'Updated include content');
            expect(processEntry).toBeCalledTimes(3);
            expect(releaseIncludeSpy).toHaveBeenCalledWith('include.md', 'index.md');
        });

        it('should not handle entry detached include update', async () => {
            expect(processEntry).not.toBeCalled();

            await register('./index.md', '{% include [](./include1.md) %}');
            await register('./include1.md', 'Title 1');
            await create('./toc.yaml', 'href: index.md');
            expect(processEntry).toBeCalledTimes(1);

            await change('./include1.md', 'Title 3');
            expect(processEntry).toBeCalledTimes(2);

            await change('./index.md', 'Title 3');
            expect(processEntry).toBeCalledTimes(3);

            await change('./include1.md', 'Title 4');
            expect(processEntry).toBeCalledTimes(3);
        });

        it('should handle YAML page with resources', async () => {
            expect(processEntry).not.toBeCalled();

            await register(
                './index.yaml',
                dedent`
                meta:
                  script:
                    - main.js
                    - analytics.js
                  style:
                    - theme.css
                    - custom.css
                links: []
            `,
            );
            await register('./main.js', 'console.log("main");');
            await register('./analytics.js', 'console.log("analytics");');
            await register('./theme.css', 'body { color: red; }');
            await register('./custom.css', 'body { font-size: 16px; }');
            await create('./toc.yaml', 'href: index.yaml');
            expect(processEntry).toBeCalledTimes(1);

            // Verify all resources are tracked
            hasNode('entry', 'index.yaml', true);
            hasNode('entry', 'main.js', true);
            hasNode('entry', 'analytics.js', true);
            hasNode('entry', 'theme.css', true);
            hasNode('entry', 'custom.css', true);

            depends('entry', 'index.yaml', 'main.js', true);
            depends('entry', 'index.yaml', 'analytics.js', true);
            depends('entry', 'index.yaml', 'theme.css', true);
            depends('entry', 'index.yaml', 'custom.css', true);

            nodeData('entry', 'main.js', {type: 'resource'});
            nodeData('entry', 'analytics.js', {type: 'resource'});
            nodeData('entry', 'theme.css', {type: 'resource'});
            nodeData('entry', 'custom.css', {type: 'resource'});

            // Change each resource and verify entry is reprocessed
            await change('./main.js', 'console.log("updated main");');
            expect(processEntry).toBeCalledTimes(2);

            await change('./analytics.js', 'console.log("updated analytics");');
            expect(processEntry).toBeCalledTimes(3);

            await change('./theme.css', 'body { color: blue; }');
            expect(processEntry).toBeCalledTimes(4);

            await change('./custom.css', 'body { font-size: 18px; }');
            expect(processEntry).toBeCalledTimes(5);
        });

        it('should handle YAML page with mixed resources and images', async () => {
            expect(processEntry).not.toBeCalled();

            await register(
                './index.yaml',
                dedent`
                meta:
                  script:
                    - app.js
                  style:
                    - styles.css
                links:
                  - title: "Page with image"
                    href: "page.md"
            `,
            );
            await register('./app.js', 'const app = {};');
            await register('./styles.css', '.container { margin: 0; }');
            await create('./toc.yaml', 'href: index.yaml');
            expect(processEntry).toBeCalledTimes(1);

            // Verify all resources and images are tracked
            hasNode('entry', 'index.yaml', true);
            hasNode('entry', 'app.js', true);
            hasNode('entry', 'styles.css', true);

            depends('entry', 'index.yaml', 'app.js', true);
            depends('entry', 'index.yaml', 'styles.css', true);

            nodeData('entry', 'app.js', {type: 'resource'});
            nodeData('entry', 'styles.css', {type: 'resource'});

            const releaseIncludeSpy = vi.spyOn(run(build).entry, 'release');

            // Change YAML resources - should not release includes
            await change('./app.js', 'const app = { version: "1.0" };');
            expect(processEntry).toBeCalledTimes(2);
            expect(releaseIncludeSpy).not.toHaveBeenCalledWith('app.js', 'index.yaml');

            await change('./styles.css', '.container { margin: 10px; }');
            expect(processEntry).toBeCalledTimes(3);
            expect(releaseIncludeSpy).not.toHaveBeenCalledWith('styles.css', 'index.yaml');
        });

        it('should handle YAML page resource removal', async () => {
            expect(processEntry).not.toBeCalled();

            await register(
                './index.yaml',
                dedent`
                meta:
                  script:
                    - old.js
                  style:
                    - old.css
                links: []
            `,
            );
            await register('./old.js', 'console.log("old");');
            await register('./old.css', 'body { old: true; }');
            await create('./toc.yaml', 'href: index.yaml');
            expect(processEntry).toBeCalledTimes(1);

            hasNode('entry', 'index.yaml', true);
            hasNode('entry', 'old.js', true);
            hasNode('entry', 'old.css', true);

            // Remove script resource
            await remove('./old.js');
            expect(processEntry).toBeCalledTimes(2);
            expect(processEntry).toHaveBeenLastCalledWith('index.yaml');

            // Remove style resource
            await remove('./old.css');
            expect(processEntry).toBeCalledTimes(3);
            expect(processEntry).toHaveBeenLastCalledWith('index.yaml');
        });
    });
});
