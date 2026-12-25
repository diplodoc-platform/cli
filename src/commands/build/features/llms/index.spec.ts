import type {Build, BuildArgs, EntryInfo, OpenapiCompanionEntry, Run} from '~/commands/build';
import type * as CoreUtils from '~/core/utils';
import type {Toc, TocLlmsConfig} from '~/core/toc';
import type {LlmsConfig} from './index';
import type * as Collection from '../output-md/collect';

import {beforeEach, describe, expect, it, vi} from 'vitest';
import MarkdownIt from 'markdown-it';

import {OutputFormat} from '~/commands/build/config';

import {MarkdownCollector} from '../output-md/collect';

import {LLMS_FULL_FILENAME, Llms} from './index';

vi.mock('~/core/utils', async (importOriginal) => ({
    ...(await importOriginal<typeof CoreUtils>()),
    isExternalHref: (path: string) =>
        /^(\w{1,10}:)?\/\//.test(path) || /^([+\w]{1,10}:)/.test(path),
    normalizePath: (path: string) => path.replace(/\\/g, '/') as NormalizedPath,
    setExt: (path: string, ext: string) => {
        const stripped = path.replace(/\.[^/.]+$/, '');
        return ext ? `${stripped}.${ext}` : stripped;
    },
}));

vi.mock('~/core/program', () => ({
    getHooks: () => ({
        Command: {tap: vi.fn()},
        Config: {tap: vi.fn()},
        AfterAnyRun: {tapPromise: vi.fn()},
    }),
}));

vi.mock('~/core/config', () => ({
    defined: (option: string, ...scopes: Record<string, unknown>[]) => {
        for (const scope of scopes) {
            if (option in scope) {
                return scope[option];
            }
        }
        return null;
    },
    option: vi.fn(),
}));

vi.mock('~/commands/config', () => ({
    options: {},
}));

vi.mock('../output-md/collect', async (importOriginal) => {
    const actual = await importOriginal<typeof Collection>();
    return {
        ...actual,
        SELF_CONTAINED: 'self-contained',
        MarkdownCollector: vi.fn().mockImplementation((run: Run) => ({
            collect: vi.fn((path: NormalizedPath) => run.markdown.load(path)),
            collectWithInfo: vi.fn().mockResolvedValue({
                content: 'Collected Markdown Content',
                audienceSpecificContent: [],
                errors: [],
            }),
        })),
    };
});

const normalizedPath = (path: string) => path as NormalizedPath;

function createMockRun(
    options: {
        outputFormat?: OutputFormat;
        enabled?: boolean;
        description?: string;
        llmsFullMaxSize?: number;
        openapiCompanions?: OpenapiCompanionEntry[];
        baseHref?: string;
        mdCompanions?: boolean;
        skipHtmlExtension?: boolean;
    } = {},
): Run {
    return {
        toc: {audience: vi.fn().mockReturnValue('common')},
        config: {
            outputFormat: options.outputFormat ?? OutputFormat.html,
            llms: {
                enabled: options.enabled ?? true,
                description: options.description ?? 'AI Assistant Context Description',
                llmsFullMaxSize: options.llmsFullMaxSize ?? 4 * 1024 ** 2,
            },
            baseHref: options.baseHref,
            ai: {mdCompanions: options.mdCompanions ?? false},
            skipHtmlExtension: options.skipHtmlExtension ?? false,
        } as unknown as LlmsConfig & {outputFormat: OutputFormat},
        meta: {
            get: vi.fn().mockReturnValue({}),
            dump: vi.fn().mockResolvedValue({
                description: 'Detailed meta description text',
            }),
        },
        leading: {
            load: vi.fn().mockResolvedValue({title: ''}),
        },
        markdown: {
            load: vi.fn().mockResolvedValue(''),
            graph: vi.fn().mockResolvedValue({
                path: normalizedPath('docs/page.md'),
                content: 'Collected Markdown Content',
                deps: [],
                assets: [],
            }),
        },
        logger: {
            warn: vi.fn(),
            error: vi.fn(),
            info: vi.fn(),
        },
        openapiCompanions: options.openapiCompanions,
    } as unknown as Run;
}

const makeLlmsArgs = (llms: boolean | null) => ({llms}) as unknown as BuildArgs;

/**
 * Exposes private methods of Llms for testing.
 * Avoids `any` while allowing access to private members.
 */
type TestableLlms = {
    pages: WeakMap<Run, Map<NormalizedPath, NonNullable<EntryInfo['llms']>>>;
    resolveLlmsEnabled(
        args: BuildArgs,
        config: Partial<LlmsConfig['llms']> | undefined,
        onlyMd: boolean,
    ): boolean;
    collectEntries(toc: Toc, tocDir: string): unknown[];
    excludeNoIndex(run: Run, entries: unknown[]): Promise<unknown[]>;
    generate(run: Run, toc: Toc): Promise<void>;
    renderIndex(
        run: Run,
        title: string,
        entries: unknown[],
        tocDir: string,
        config?: TocLlmsConfig,
    ): Promise<string>;
    renderFull(
        run: Run,
        title: string,
        entries: unknown[],
        options: {
            audience: 'human' | 'agent';
            tocDir: string;
            fileName: string;
            reportErrors?: boolean;
            audienceSpecificContent?: Set<'human' | 'agent'>;
        },
    ): Promise<string>;
    collectBody(
        run: Run,
        collector: MarkdownCollector,
        entryPath: NormalizedPath,
        options: {
            audience: 'human' | 'agent';
            fileName: string;
            reportErrors?: boolean;
            audienceSpecificContent?: Set<'human' | 'agent'>;
        },
    ): Promise<string>;
};

describe('LLMs Plugin Architecture', () => {
    let llmsInstance: TestableLlms;

    beforeEach(() => {
        llmsInstance = new Llms() as unknown as TestableLlms;
    });

    // `noIndex` means "keep this page out of indexes", and an LLM corpus is an
    // index. Filtering belongs to the build, because the flag is static and
    // identical for every reader — consumers must be able to trust the generated
    // artifacts as-is.
    describe('excludeNoIndex', () => {
        const entry = (path: string) => ({
            href: normalizedPath(path),
            path: normalizedPath(path),
            name: path,
            parentName: '',
        });

        // excludeNoIndex reads front matter directly from the source file
        // (bypassing MetaService) to stay correct when --jobs isolates the
        // worker thread's MetaService from the main thread.
        const runWithFrontMatter = (frontMatterByPath: Record<string, unknown>) => {
            const inputDir = '/input' as AbsolutePath;
            return {
                input: inputDir,
                meta: {get: vi.fn().mockReturnValue({})},
                read: vi.fn(async (path: AbsolutePath) => {
                    // Cross-platform: normalize backslashes and strip the input prefix.
                    const normalized = String(path).replace(/\\/g, '/');
                    const rel = normalized.replace(String(inputDir) + '/', '');
                    const fm = frontMatterByPath[rel];
                    if (fm === undefined) {
                        return 'No front matter here';
                    }
                    const yaml = Object.entries(fm as Record<string, unknown>)
                        .map(([k, v]) =>
                            typeof v === 'object' && v !== null
                                ? `${k}:\n  ${Object.entries(v as Record<string, unknown>)
                                      .map(([k2, v2]) => `${k2}: ${v2}`)
                                      .join('\n  ')}`
                                : `${k}: ${v}`,
                        )
                        .join('\n');
                    return `---\n${yaml}\n---\nContent`;
                }),
            } as unknown as Run;
        };

        it('drops pages marked noIndex', async () => {
            const entries = [entry('public.md'), entry('secret.md')];
            const run = runWithFrontMatter({'secret.md': {noIndex: true}});

            await expect(llmsInstance.excludeNoIndex(run, entries)).resolves.toEqual([
                entry('public.md'),
            ]);
        });

        // The test docs declare noIndex under the `docs-viewer` namespace:
        //   ---
        //   docs-viewer:
        //     noIndex: true
        //   ---
        // excludeNoIndex must check both `meta.noIndex` and `meta['docs-viewer'].noIndex`.
        it('drops pages with noIndex in the docs-viewer namespace', async () => {
            const entries = [entry('public.md'), entry('secret.md')];
            const run = runWithFrontMatter({'secret.md': {'docs-viewer': {noIndex: true}}});

            await expect(llmsInstance.excludeNoIndex(run, entries)).resolves.toEqual([
                entry('public.md'),
            ]);
        });

        it.each([{}, {noIndex: false}])(
            'excludes a page restricted by another toc reference regardless of frontmatter: %j',
            async (frontmatter) => {
                const run = runWithFrontMatter({'shared.md': frontmatter});
                vi.mocked(run.meta.get).mockReturnValue({noIndex: true});

                await expect(
                    llmsInstance.excludeNoIndex(run, [entry('shared.md')]),
                ).resolves.toEqual([]);
                expect(run.read).not.toHaveBeenCalled();
            },
        );

        it('keeps pages without the flag and with noIndex: false', async () => {
            const entries = [entry('a.md'), entry('b.md')];
            const run = runWithFrontMatter({'b.md': {noIndex: false}});

            await expect(llmsInstance.excludeNoIndex(run, entries)).resolves.toEqual(entries);
        });

        // Only a real `true` hides a page: a truthy string from malformed front
        // matter must not silently drop content from the corpus.
        it('treats a non-boolean noIndex value as not set', async () => {
            const entries = [entry('a.md')];
            const run = runWithFrontMatter({'a.md': {noIndex: 'yes'}});

            await expect(llmsInstance.excludeNoIndex(run, entries)).resolves.toEqual(entries);
        });

        it('keeps a page whose file cannot be read', async () => {
            const entries = [entry('broken.md')];
            const run = {
                input: '/input' as AbsolutePath,
                meta: {get: vi.fn().mockReturnValue({})},
                read: vi.fn().mockRejectedValue(new Error('ENOENT')),
            } as unknown as Run;

            await expect(llmsInstance.excludeNoIndex(run, entries)).resolves.toEqual(entries);
        });

        // `.yaml` leading pages don't have `---` front matter; excludeNoIndex
        // falls back to `run.meta.dump()` for them.
        it('uses meta.dump fallback for non-md files', async () => {
            const entries = [entry('page.yaml')];
            const run = {
                input: '/input' as AbsolutePath,
                read: vi.fn(),
                meta: {
                    get: vi.fn().mockReturnValue({}),
                    dump: vi.fn(async () => ({noIndex: true})),
                },
            } as unknown as Run;

            await expect(llmsInstance.excludeNoIndex(run, entries)).resolves.toEqual([]);
            expect(run.read).not.toHaveBeenCalled();
        });

        it('keeps a non-md file without noIndex in meta.dump', async () => {
            const entries = [entry('page.yaml')];
            const run = {
                input: '/input' as AbsolutePath,
                read: vi.fn(),
                meta: {
                    get: vi.fn().mockReturnValue({}),
                    dump: vi.fn(async () => ({})),
                },
            } as unknown as Run;

            await expect(llmsInstance.excludeNoIndex(run, entries)).resolves.toEqual(entries);
        });

        it('keeps an md file that has no front matter', async () => {
            const entries = [entry('plain.md')];
            const run = runWithFrontMatter({});

            await expect(llmsInstance.excludeNoIndex(run, entries)).resolves.toEqual(entries);
        });
    });

    describe('resolveLlmsEnabled logic', () => {
        describe('when --llms flag is explicitly passed', () => {
            it('enables generation for md, regardless of config', () => {
                expect(llmsInstance.resolveLlmsEnabled(makeLlmsArgs(true), undefined, true)).toBe(
                    true,
                );
                expect(
                    llmsInstance.resolveLlmsEnabled(makeLlmsArgs(true), {enabled: false}, true),
                ).toBe(true);
                expect(
                    llmsInstance.resolveLlmsEnabled(makeLlmsArgs(true), {enabled: true}, true),
                ).toBe(true);
            });

            it('enables generation for html, regardless of config', () => {
                expect(llmsInstance.resolveLlmsEnabled(makeLlmsArgs(true), undefined, false)).toBe(
                    true,
                );
                expect(
                    llmsInstance.resolveLlmsEnabled(makeLlmsArgs(true), {enabled: false}, false),
                ).toBe(true);
                expect(
                    llmsInstance.resolveLlmsEnabled(makeLlmsArgs(true), {enabled: true}, false),
                ).toBe(true);
            });
        });

        describe('when --no-llms flag is explicitly passed', () => {
            it('disables generation for md, regardless of config', () => {
                expect(llmsInstance.resolveLlmsEnabled(makeLlmsArgs(false), undefined, true)).toBe(
                    false,
                );
                expect(
                    llmsInstance.resolveLlmsEnabled(makeLlmsArgs(false), {enabled: true}, true),
                ).toBe(false);
                expect(
                    llmsInstance.resolveLlmsEnabled(makeLlmsArgs(false), {enabled: false}, true),
                ).toBe(false);
            });

            it('disables generation for html, regardless of config', () => {
                expect(llmsInstance.resolveLlmsEnabled(makeLlmsArgs(false), undefined, false)).toBe(
                    false,
                );
                expect(
                    llmsInstance.resolveLlmsEnabled(makeLlmsArgs(false), {enabled: true}, false),
                ).toBe(false);
                expect(
                    llmsInstance.resolveLlmsEnabled(makeLlmsArgs(false), {enabled: false}, false),
                ).toBe(false);
            });
        });

        describe('when flag is not passed at all', () => {
            it('disables generation when config explicitly sets enabled: false (md)', () => {
                expect(
                    llmsInstance.resolveLlmsEnabled(makeLlmsArgs(null), {enabled: false}, true),
                ).toBe(false);
            });

            it('disables generation when config explicitly sets enabled: false (html)', () => {
                expect(
                    llmsInstance.resolveLlmsEnabled(makeLlmsArgs(null), {enabled: false}, false),
                ).toBe(false);
            });

            it('enables generation for md when config explicitly sets enabled: true', () => {
                expect(
                    llmsInstance.resolveLlmsEnabled(makeLlmsArgs(null), {enabled: true}, true),
                ).toBe(true);
            });

            it('enables generation for html when config explicitly sets enabled: true', () => {
                expect(
                    llmsInstance.resolveLlmsEnabled(makeLlmsArgs(null), {enabled: true}, false),
                ).toBe(true);
            });

            it('enables generation for md when there is no llms config section at all', () => {
                expect(llmsInstance.resolveLlmsEnabled(makeLlmsArgs(null), undefined, true)).toBe(
                    true,
                );
            });

            it('disables generation for html when there is no llms config section at all', () => {
                expect(llmsInstance.resolveLlmsEnabled(makeLlmsArgs(null), undefined, false)).toBe(
                    false,
                );
            });

            it('enables generation for md when config object exists but has no enabled key', () => {
                expect(llmsInstance.resolveLlmsEnabled(makeLlmsArgs(null), {}, true)).toBe(true);
            });

            it('disables generation for html when config object exists but has no enabled key', () => {
                expect(llmsInstance.resolveLlmsEnabled(makeLlmsArgs(null), {}, false)).toBe(false);
            });
        });
    });

    describe('prepared worker metadata', () => {
        it('uses the same page snapshot in multiple indexes without source reloads', async () => {
            const run = createMockRun();
            const path = normalizedPath('article.md');
            llmsInstance.pages.set(
                run,
                new Map([
                    [
                        path,
                        {
                            title: '',
                            description: 'Own description',
                            h1: 'Own H1',
                        },
                    ],
                ]),
            );
            const entries = [{path, href: path, name: 'TOC name', parentName: ''}];
            for (let index = 0; index < 2; index++) {
                const output = await llmsInstance.renderIndex(run, '', entries, '');
                expect(output).toContain('[Own H1](article.html): Own description');
            }
            expect(run.markdown.load).not.toHaveBeenCalled();
            expect(run.meta.dump).not.toHaveBeenCalled();
        });

        it('caches the absence of an H1 without confusing it with a cache miss', async () => {
            const run = createMockRun();
            const path = normalizedPath('article.md');
            llmsInstance.pages.set(
                run,
                new Map([
                    [
                        path,
                        {
                            title: '',
                            description: '',
                            h1: '',
                        },
                    ],
                ]),
            );
            const output = await llmsInstance.renderIndex(
                run,
                '',
                [{path, href: path, name: 'TOC name', parentName: ''}],
                '',
            );
            expect(output).toContain('[TOC name](article.html)');
            expect(run.markdown.load).not.toHaveBeenCalled();
            expect(run.meta.dump).not.toHaveBeenCalled();
        });
    });

    describe('collectEntries logic', () => {
        it('should exclude hidden articles and descendants of hidden items', () => {
            const toc = {
                path: normalizedPath('docs/toc.yaml'),
                id: 'docs',
                items: [
                    {
                        id: 'visible-page',
                        name: 'Visible page',
                        href: normalizedPath('visible.md'),
                    },
                    {
                        id: 'hidden-page',
                        name: 'Hidden page',
                        href: normalizedPath('hidden.md'),
                        hidden: true,
                    },
                    {
                        id: 'external-page',
                        name: 'External page',
                        href: normalizedPath('https://example.com'),
                    },
                    {
                        id: 'hidden-section',
                        name: 'Hidden section',
                        hidden: true,
                        items: [
                            {
                                id: 'hidden-child',
                                name: 'Hidden child',
                                href: normalizedPath('hidden-child.md'),
                            },
                        ],
                    },
                    {
                        id: 'visible-section',
                        name: 'Visible section',
                        items: [
                            {
                                id: 'visible-child',
                                name: 'Visible child',
                                href: normalizedPath('visible-child.md'),
                            },
                        ],
                    },
                ],
            } satisfies Toc;

            expect(llmsInstance.collectEntries(toc, 'docs')).toEqual([
                {
                    href: 'visible.md',
                    path: 'docs/visible.md',
                    name: 'Visible page',
                    parentName: '',
                },
                {
                    href: 'visible-child.md',
                    path: 'docs/visible-child.md',
                    name: 'Visible child',
                    parentName: 'Visible section',
                },
            ]);
        });

        it('excludes noIndex pages and descendant pages', () => {
            const toc = {
                path: normalizedPath('docs/toc.yaml'),
                id: 'docs',
                items: [
                    {
                        id: 'visible-page',
                        name: 'Visible page',
                        href: normalizedPath('visible.md'),
                    },
                    {
                        id: 'private-section',
                        name: 'Private section',
                        href: normalizedPath('private.md'),
                        noIndex: true,
                        items: [
                            {
                                id: 'private-child',
                                name: 'Private child',
                                href: normalizedPath('private-child.md'),
                                noIndex: false,
                            },
                        ],
                    },
                ],
            } satisfies Toc;

            expect(llmsInstance.collectEntries(toc, 'docs')).toEqual([
                {
                    href: 'visible.md',
                    path: 'docs/visible.md',
                    name: 'Visible page',
                    parentName: '',
                },
            ]);
        });

        it('excludes all pages when the toc root has noIndex', () => {
            const toc = {
                path: normalizedPath('docs/toc.yaml'),
                id: 'docs',
                noIndex: true,
                href: normalizedPath('index.md'),
                items: [
                    {
                        id: 'child',
                        name: 'Child',
                        href: normalizedPath('child.md'),
                    },
                ],
            } satisfies Toc;

            expect(llmsInstance.collectEntries(toc, 'docs')).toEqual([]);
        });
    });

    describe('Config hook preserves url', () => {
        const applyConfig = (config: Record<string, unknown>) => {
            new Llms().apply({
                Command: {tap: vi.fn()},
                Config: {tap: (fn: Function) => fn(config, {llms: null})},
                AfterAnyRun: {tapPromise: vi.fn()},
            } as unknown as Build);
        };

        it('preserves url from raw config', () => {
            const config = {
                outputFormat: OutputFormat.md,
                llms: {
                    enabled: true,
                    url: 'https://example.com/llms.txt',
                    llmsFullMaxSize: 4 * 1024 ** 2,
                },
            } as unknown as LlmsConfig & {outputFormat: OutputFormat};

            applyConfig(config as unknown as Record<string, unknown>);

            expect(config.llms.url).toBe('https://example.com/llms.txt');
        });

        it('preserves url even when enabled is false', () => {
            const config = {
                outputFormat: OutputFormat.md,
                llms: {
                    enabled: false,
                    url: 'https://example.com/llms.txt',
                    llmsFullMaxSize: 4 * 1024 ** 2,
                },
            } as unknown as LlmsConfig & {outputFormat: OutputFormat};

            applyConfig(config as unknown as Record<string, unknown>);

            expect(config.llms.url).toBe('https://example.com/llms.txt');
            expect(config.llms.enabled).toBe(false);
        });

        it('leaves url undefined when not set in config', () => {
            const config = {
                outputFormat: OutputFormat.md,
                llms: {
                    enabled: true,
                    llmsFullMaxSize: 4 * 1024 ** 2,
                },
            } as unknown as LlmsConfig & {outputFormat: OutputFormat};

            applyConfig(config as unknown as Record<string, unknown>);

            expect(config.llms.url).toBeUndefined();
        });
    });

    describe('renderIndex logic', () => {
        it('places localized optional details between the summary and link sections', async () => {
            const result = await llmsInstance.renderIndex(createMockRun(), 'Docs', [], 'en', {
                description: 'English summary',
                details: 'Read the guides first.\n\n- Examples use the latest release.',
            });

            expect(result).toContain(
                '# Docs\n\n> English summary\n\n' +
                    'Read the guides first.\n\n- Examples use the latest release.\n\n' +
                    '## Documentation',
            );
            expect(result).not.toContain('AI Assistant Context Description');
            expect(result).not.toContain('## Optional');
        });

        it('omits explicitly cleared description and details', async () => {
            const result = await llmsInstance.renderIndex(createMockRun(), 'Docs', [], 'en', {
                description: '',
                details: '',
            });

            expect(result).toContain('# Docs\n\n## Documentation');
            expect(result).not.toContain('AI Assistant Context Description');
        });

        it('should correctly format llms.txt index with title and description', async () => {
            const run = createMockRun({outputFormat: OutputFormat.html});
            const entries = [
                {
                    href: normalizedPath('intro.md'),
                    path: normalizedPath('docs/intro.md'),
                    name: 'Introduction Page',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'My Product Docs', entries, 'docs');

            expect(result).toContain('# My Product Docs\n');
            expect(result).toContain('> AI Assistant Context Description\n');
            expect(result).toContain('## Documentation\n');
            expect(result).toContain(
                '- [Introduction Page](intro.html): Detailed meta description text',
            );
            expect(result).toContain(
                `For more comprehensive documentation, see [${LLMS_FULL_FILENAME}](/${LLMS_FULL_FILENAME})`,
            );
        });

        it('should use markdown extensions for md output formats', async () => {
            const run = createMockRun({outputFormat: OutputFormat.md});
            const entries = [
                {
                    href: normalizedPath('setup.md'),
                    path: normalizedPath('docs/setup.md'),
                    name: 'Setup Guide',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'MD Project', entries, 'docs');

            expect(result).toContain('- [Setup Guide](setup.md): Detailed meta description text');
        });

        it('should link static HTML builds to source companions when enabled', async () => {
            const run = createMockRun({
                outputFormat: OutputFormat.html,
                mdCompanions: true,
                baseHref: 'https://example.com/docs/',
            });
            const entries = [
                {
                    href: normalizedPath('setup.md'),
                    path: normalizedPath('en/setup.md'),
                    name: 'Setup Guide',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'Docs', entries, 'en');

            expect(result).toContain(
                '- [Setup Guide](https://example.com/docs/en/setup.md): Detailed meta description text',
            );
        });

        it('should honor extensionless HTML publishing when companions are disabled', async () => {
            const run = createMockRun({
                outputFormat: OutputFormat.html,
                skipHtmlExtension: true,
            });
            const entries = [
                {
                    href: normalizedPath('guide.md'),
                    path: normalizedPath('docs/guide.md'),
                    name: 'Guide',
                },
                {
                    href: normalizedPath('section/index.md'),
                    path: normalizedPath('docs/section/index.md'),
                    name: 'Section',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'Docs', entries, 'docs');

            expect(result).toContain('- [Guide](guide): Detailed meta description text');
            expect(result).toContain('- [Section](section/): Detailed meta description text');
        });

        it('should make generated links absolute when baseHref is configured', async () => {
            const run = createMockRun({
                outputFormat: OutputFormat.html,
                baseHref: 'https://example.com/docs/',
            });
            const entries = [
                {
                    href: normalizedPath('intro.md'),
                    path: normalizedPath('en/intro.md'),
                    name: 'Introduction',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'Docs', entries, 'en');

            expect(result).toContain('- [Introduction](https://example.com/docs/en/intro.html)');
            expect(result).toContain('[llms-full.txt](https://example.com/docs/en/llms-full.txt)');
        });

        it('should use meta title if entry name is missing', async () => {
            const run = createMockRun();
            vi.mocked(run.meta.dump).mockResolvedValue({title: 'Meta Title Target'});
            const entries = [
                {
                    href: normalizedPath('root.md'),
                    path: normalizedPath('docs/root.md'),
                    name: '',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'Fallback Title', entries, 'docs');

            expect(result).toContain('- [Meta Title Target](root.html)');
        });
    });

    describe('renderIndex article titles', () => {
        it('loads author metadata before deciding whether to collect an H1', async () => {
            const run = createMockRun();
            vi.mocked(run.markdown.load).mockImplementation(async () => {
                vi.mocked(run.meta.dump).mockResolvedValue({title: 'Author metadata'});
                return '# Unused H1';
            });
            vi.mocked(MarkdownCollector).mockClear();

            const result = await llmsInstance.renderIndex(
                run,
                '',
                [{href: 'page.md', path: 'page.md', name: 'TOC'}],
                '.',
            );

            expect(result).toContain('- [Author metadata](page.html)');
            expect(MarkdownCollector).not.toHaveBeenCalled();
        });

        it('keeps description markup outside the article link', async () => {
            const run = createMockRun();
            vi.mocked(run.meta.dump).mockResolvedValue({
                title: 'Article',
                description: 'See [details](https://example.com) and [literal brackets].',
            });

            const result = await llmsInstance.renderIndex(
                run,
                '',
                [{href: 'page.md', path: 'page.md', name: 'TOC'}],
                '.',
            );

            expect(new MarkdownIt().render(result)).toContain(
                '<a href="page.html">Article</a>: See <a href="https://example.com">details</a> and [literal brackets].',
            );
        });

        it.each([
            {meta: 'Metadata', heading: 'Heading', toc: 'TOC', expected: 'Metadata'},
            {meta: '', heading: 'Heading', toc: 'TOC', expected: 'Heading'},
            {meta: '   ', heading: 'Heading', toc: 'TOC', expected: 'Heading'},
            {meta: '', heading: '', toc: 'TOC', expected: 'TOC'},
            {meta: '', heading: '', toc: '', expected: 'Description'},
            {meta: '', heading: '', toc: '', description: '', expected: 'article.md'},
            {meta: 123, heading: 'Heading', toc: 'TOC', expected: 'Heading'},
        ])('selects $expected for meta=$meta, H1=$heading and TOC=$toc', async (scenario) => {
            const run = createMockRun({outputFormat: OutputFormat.md});
            vi.mocked(run.meta.dump).mockResolvedValue({
                title: scenario.meta,
                description: scenario.description ?? 'Description',
            } as unknown as Awaited<ReturnType<Run['meta']['dump']>>);
            vi.mocked(run.markdown.load).mockResolvedValue(
                scenario.heading ? `# ${scenario.heading}\n` : '',
            );
            const entries = [
                {
                    href: normalizedPath('article.md'),
                    path: normalizedPath('docs/article.md'),
                    name: scenario.toc,
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'Docs', entries, 'docs');

            expect(result).toContain(`- [${scenario.expected}](article.md)`);
            if (scenario.description !== '') {
                expect(result).toContain(': Description');
            }
        });

        it.each(['yaml', 'yml'])(
            'loads a leading .%s title and its metadata first',
            async (ext) => {
                const run = createMockRun();
                vi.mocked(run.leading.load).mockImplementation(async () => {
                    vi.mocked(run.meta.dump).mockResolvedValue({title: 'Leading metadata'});
                    return {title: 'Leading H1', links: []};
                });
                const entries = [
                    {
                        href: normalizedPath(`index.${ext}`),
                        path: normalizedPath(`docs/index.${ext}`),
                        name: 'TOC',
                    },
                ];

                const result = await llmsInstance.renderIndex(run, 'Docs', entries, 'docs');

                expect(result).toContain('- [Leading metadata](index.html)');
                expect(run.markdown.load).not.toHaveBeenCalled();
            },
        );

        it('escapes brackets and backslashes while keeping one index line per page', async () => {
            const run = createMockRun();
            vi.mocked(run.meta.dump).mockResolvedValue({title: '  Array [x] \\ path\nnext  '});
            const entries = [
                {
                    href: normalizedPath('article.md'),
                    path: normalizedPath('article.md'),
                    name: 'TOC',
                },
            ];

            const result = await llmsInstance.renderIndex(run, '', entries, '.');

            expect(result).toContain('- [Array \\[x\\] \\\\ path next](article.html)');
        });

        it.each(['meta', 'heading', 'toc'])(
            'preserves literal markup in the rendered link label from %s',
            async (source) => {
                const title = 'Literal <T> *required* _value_ &copy; `code`';
                const run = createMockRun();
                vi.mocked(run.meta.dump).mockResolvedValue({
                    title: source === 'meta' ? title : '',
                });
                vi.mocked(run.markdown.load).mockResolvedValue(
                    source === 'heading'
                        ? '# Literal `<T>` `*required*` `_value_` `&copy;` `` `code` ``\n'
                        : '',
                );
                const entries = [
                    {
                        href: normalizedPath('article.md'),
                        path: normalizedPath('article.md'),
                        name: source === 'toc' ? title : 'TOC',
                    },
                ];

                const result = await llmsInstance.renderIndex(run, '', entries, '.');

                expect(new MarkdownIt({html: true}).render(result)).toContain(
                    '<a href="article.html">Literal &lt;T&gt; *required* _value_ &amp;copy; `code`</a>',
                );
            },
        );

        it('keeps the TOC fallback when a source title cannot be loaded', async () => {
            const run = createMockRun();
            vi.mocked(run.leading.load).mockRejectedValue(new Error('Missing file'));
            const entries = [
                {
                    href: normalizedPath('article.yaml'),
                    path: normalizedPath('article.yaml'),
                    name: 'TOC',
                },
            ];

            const result = await llmsInstance.renderIndex(run, '', entries, '.');

            expect(result).toContain('- [TOC](article.html)');
            expect(run.logger.warn).toHaveBeenCalledWith(
                expect.stringContaining('unable to read title'),
            );
        });
    });

    describe('renderIndex OpenAPI companion links', () => {
        it('should add companion before the leading page using its parent toc name', async () => {
            const run = createMockRun({
                openapiCompanions: [
                    {
                        leadingPage: 'docs/api/index',
                        companionPath: 'docs/api/petstore.openapi.json',
                    },
                ],
            });
            const entries = [
                {
                    href: normalizedPath('api/index.md'),
                    path: normalizedPath('docs/api/index.md'),
                    name: 'Resource list',
                    parentName: 'API resources',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'Docs', entries, 'docs');

            expect(result).toContain(
                '- [API resources](api/petstore.openapi.json): OpenAPI specification\n' +
                    '- [Resource list](api/index.html): Detailed meta description text',
            );
        });

        it('should not add companion link when no matching entry (different toc)', async () => {
            const run = createMockRun({
                openapiCompanions: [
                    {leadingPage: 'ru/api/index', companionPath: 'ru/api/petstore.openapi.json'},
                ],
            });
            const entries = [
                {
                    href: normalizedPath('intro.md'),
                    path: normalizedPath('docs/intro.md'),
                    name: 'Introduction',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'Docs', entries, 'docs');

            expect(result).not.toContain('OpenAPI specification');
        });

        it('should not add companion link when openapiCompanions is empty', async () => {
            const run = createMockRun({openapiCompanions: []});
            const entries = [
                {
                    href: normalizedPath('api/index.md'),
                    path: normalizedPath('docs/api/index.md'),
                    name: 'API Reference',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'Docs', entries, 'docs');

            expect(result).not.toContain('OpenAPI specification');
        });

        it('should not add companion link when openapiCompanions is undefined', async () => {
            const run = createMockRun();
            const entries = [
                {
                    href: normalizedPath('api/index.md'),
                    path: normalizedPath('docs/api/index.md'),
                    name: 'API Reference',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'Docs', entries, 'docs');

            expect(result).not.toContain('OpenAPI specification');
        });

        it('should deduplicate companions with the same companionPath', async () => {
            const run = createMockRun({
                openapiCompanions: [
                    {
                        leadingPage: 'docs/api/index',
                        companionPath: 'docs/api/petstore.openapi.json',
                    },
                    {
                        leadingPage: 'docs/api/index',
                        companionPath: 'docs/api/petstore.openapi.json',
                    },
                ],
            });
            const entries = [
                {
                    href: normalizedPath('api/index.md'),
                    path: normalizedPath('docs/api/index.md'),
                    name: 'API Reference',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'Docs', entries, 'docs');

            const matches = result.match(/OpenAPI specification/g);
            expect(matches).toHaveLength(1);
        });

        it('should fallback to "API Reference" name when entry name is empty', async () => {
            const run = createMockRun({
                openapiCompanions: [
                    {
                        leadingPage: 'docs/api/index',
                        companionPath: 'docs/api/petstore.openapi.json',
                    },
                ],
            });
            const entries = [
                {
                    href: normalizedPath('api/index.md'),
                    path: normalizedPath('docs/api/index.md'),
                    name: '',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'Docs', entries, 'docs');

            expect(result).toContain(
                '- [API Reference](api/petstore.openapi.json): OpenAPI specification',
            );
        });

        it('should compute relative path from tocDir to companionPath', async () => {
            const run = createMockRun({
                openapiCompanions: [
                    {
                        leadingPage: 'docs/sub/api/index',
                        companionPath: 'docs/sub/api/spec.openapi.json',
                    },
                ],
            });
            const entries = [
                {
                    href: normalizedPath('sub/api/index.md'),
                    path: normalizedPath('docs/sub/api/index.md'),
                    name: 'Sub API',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'Docs', entries, 'docs');

            expect(result).toContain(
                '- [Sub API](sub/api/spec.openapi.json): OpenAPI specification',
            );
        });

        it('should add multiple companion links for different leading pages', async () => {
            const run = createMockRun({
                openapiCompanions: [
                    {
                        leadingPage: 'docs/api/index',
                        companionPath: 'docs/api/petstore.openapi.json',
                    },
                    {leadingPage: 'docs/v2/index', companionPath: 'docs/v2/store.openapi.json'},
                ],
            });
            const entries = [
                {
                    href: normalizedPath('api/index.md'),
                    path: normalizedPath('docs/api/index.md'),
                    name: 'Petstore API',
                },
                {
                    href: normalizedPath('v2/index.md'),
                    path: normalizedPath('docs/v2/index.md'),
                    name: 'Store API',
                },
            ];

            const result = await llmsInstance.renderIndex(run, 'Docs', entries, 'docs');

            expect(result).toContain(
                '- [Petstore API](api/petstore.openapi.json): OpenAPI specification',
            );
            expect(result).toContain('- [Store API](v2/store.openapi.json): OpenAPI specification');
        });
    });

    describe('renderFull content aggregator', () => {
        it('collects each human article once for the index and full corpus', async () => {
            const run = {
                ...createMockRun(),
                input: '/input' as AbsolutePath,
                output: '/output' as AbsolutePath,
                read: vi.fn().mockResolvedValue('Content.'),
                write: vi.fn().mockResolvedValue(undefined),
            } as unknown as Run;
            const toc = {
                path: normalizedPath('toc.yaml'),
                title: 'Docs',
                items: [
                    {name: 'First', href: normalizedPath('first.md')},
                    {name: 'Second', href: normalizedPath('second.md')},
                ],
            } as unknown as Toc;
            vi.mocked(MarkdownCollector).mockClear();

            await llmsInstance.generate(run, toc);

            const collectors = vi.mocked(MarkdownCollector).mock.results.map(({value}) => value);
            const collectionCount = collectors.reduce(
                (count, collector: MarkdownCollector) =>
                    count +
                    vi.mocked(collector.collect).mock.calls.length +
                    vi.mocked(collector.collectWithInfo).mock.calls.length,
                0,
            );
            expect(collectionCount).toBe(2);
        });

        it('does not write an agent corpus when no article has audience-specific content', async () => {
            const run = {
                ...createMockRun({outputFormat: OutputFormat.md}),
                input: '/input' as AbsolutePath,
                output: '/output' as AbsolutePath,
                read: vi.fn().mockResolvedValue('Common content only.'),
                write: vi.fn().mockResolvedValue(undefined),
            } as unknown as Run;
            const toc = {
                path: normalizedPath('toc.yaml'),
                title: 'Docs',
                items: [{name: 'Page', href: normalizedPath('page.md')}],
            } as unknown as Toc;

            await llmsInstance.generate(run, toc);

            expect(run.write).toHaveBeenCalledTimes(2);
            expect(run.write).not.toHaveBeenCalledWith(
                expect.stringContaining('llms-full-agent.txt'),
                expect.anything(),
                expect.anything(),
            );
        });

        it('should join titles and markdown text together', async () => {
            const run = createMockRun();
            const entries = [
                {
                    href: normalizedPath('page1.md'),
                    path: normalizedPath('docs/page1.md'),
                    name: 'Page 1',
                },
            ];

            const result = await llmsInstance.renderFull(run, 'Full Book', entries, {
                tocDir: 'docs',
                audience: 'human',
                fileName: LLMS_FULL_FILENAME,
            });

            expect(result).toContain('# Full Book');
            expect(result).toContain('Collected Markdown Content');
        });

        it('resolves agent links against the publication root', async () => {
            const run = createMockRun({
                outputFormat: OutputFormat.md,
                baseHref: 'https://example.com/docs/',
            });
            vi.spyOn(llmsInstance, 'collectBody').mockResolvedValue(
                '[Related page](related.md) [Here](#section)',
            );
            const result = await llmsInstance.renderFull(
                run,
                'Full Book',
                [{href: 'page.md', path: 'docs/page.md'}],
                {tocDir: 'docs', audience: 'agent', fileName: LLMS_FULL_FILENAME},
            );

            expect(result).toContain('[Related page](https://example.com/docs/docs/related.md)');
            expect(result).toContain(
                '[Here](https://example.com/docs/docs/page.md?audience=agent#section)',
            );
        });

        it.each([
            [false, 'guide/page.html', 'other.html'],
            [true, 'guide/page', 'other'],
        ] as const)(
            'uses published HTML routes without companions (short: %s)',
            async (skipHtmlExtension, page, other) => {
                const run = createMockRun({skipHtmlExtension});
                vi.mocked(run.toc.audience).mockImplementation((path) =>
                    ['docs/other.md', 'docs/guide/index.md'].includes(path) ? 'common' : undefined,
                );
                vi.spyOn(llmsInstance, 'collectBody').mockResolvedValue(
                    [
                        '[Here](#section)',
                        '[Other](../other.md?x=1#section)',
                        '[Guide](index.md)',
                        '[Data](data.yaml)',
                        '![Image](images/icon.svg)',
                        '[External](https://example.com/other.md)',
                        '[Root](/other.md)',
                        '[Term](*term)',
                        '```md',
                        '[Code](#section)',
                        '```',
                    ].join('\n'),
                );

                const result = await llmsInstance.renderFull(
                    run,
                    'Full Book',
                    [{href: 'guide/page.md', path: 'docs/guide/page.md'}],
                    {tocDir: 'docs', audience: 'human', fileName: LLMS_FULL_FILENAME},
                );

                expect(result).toContain(`[Here](${page}#section)`);
                expect(result).toContain(`[Other](${other}?x=1#section)`);
                expect(result).toContain(
                    skipHtmlExtension ? '[Guide](guide/)' : '[Guide](guide/index.html)',
                );
                expect(result).toContain('[Data](guide/data.yaml)');
                expect(result).toContain('![Image](guide/images/icon.svg)');
                expect(result).toContain('[External](https://example.com/other.md)');
                expect(result).toContain('[Root](/other.md)');
                expect(result).toContain('[Term](*term)');
                expect(result).toContain('[Code](#section)');
            },
        );

        it('counts the rewritten link against the full corpus byte limit', async () => {
            const run = createMockRun({llmsFullMaxSize: 20});
            vi.spyOn(llmsInstance, 'collectBody').mockResolvedValue('[Here](#step)');
            const result = await llmsInstance.renderFull(
                run,
                '',
                [{href: 'guide/page.md', path: 'docs/guide/page.md'}],
                {tocDir: 'docs', audience: 'human', fileName: LLMS_FULL_FILENAME},
            );

            expect(result.trim()).toBe('');
            expect(run.logger.info).toHaveBeenCalledWith('YFM022', expect.any(String));
        });

        it('should report an invalid audience without a misleading collected line number', async () => {
            const run = createMockRun();
            const collector = {
                collectWithInfo: vi.fn().mockResolvedValue({
                    content: 'Included content.',
                    audienceSpecificContent: [],
                    errors: [
                        {
                            line: 3,
                            value: 'robots',
                            message:
                                'Invalid visibility audience "robots" at line 3; expected "human" or "agent"',
                        },
                    ],
                }),
            } as unknown as MarkdownCollector;

            await llmsInstance.collectBody(run, collector, normalizedPath('docs/page.md'), {
                audience: 'human',
                fileName: LLMS_FULL_FILENAME,
            });

            expect(run.logger.error).toHaveBeenCalledWith(
                'llms-full.txt: docs/page.md: Invalid visibility audience "robots"; expected "human" or "agent"',
            );
            expect(run.logger.error).not.toHaveBeenCalledWith(expect.stringContaining('at line'));
        });

        it('should totally ignore non-markdown documents like yaml files', async () => {
            const run = createMockRun();
            const entries = [
                {
                    href: normalizedPath('index.yaml'),
                    path: normalizedPath('docs/index.yaml'),
                    name: 'Root Config',
                },
            ];

            const result = await llmsInstance.renderFull(run, 'Full Book', entries, {
                tocDir: 'docs',
                audience: 'human',
                fileName: LLMS_FULL_FILENAME,
            });

            expect(result.trim()).toBe('# Full Book');
        });

        it('should add all articles when within llmsFullMaxSize limit', async () => {
            const run = createMockRun({llmsFullMaxSize: 1024 * 1024});
            const entries = [
                {
                    href: normalizedPath('page1.md'),
                    path: normalizedPath('docs/page1.md'),
                    name: 'Page 1',
                },
                {
                    href: normalizedPath('page2.md'),
                    path: normalizedPath('docs/page2.md'),
                    name: 'Page 2',
                },
            ];

            const result = await llmsInstance.renderFull(run, 'Full Book', entries, {
                tocDir: 'docs',
                audience: 'human',
                fileName: LLMS_FULL_FILENAME,
            });

            expect(result).toContain('# Full Book');
            expect(result).toContain('Collected Markdown Content');
            expect(run.logger.info).not.toHaveBeenCalled();
        });

        it('should stop adding articles and log YFM022 when limit is exceeded', async () => {
            // Set a very small limit so the first article already exceeds it
            const run = createMockRun({llmsFullMaxSize: 10});
            const collectBody = vi.spyOn(llmsInstance, 'collectBody');
            const entries = [
                {
                    href: normalizedPath('page1.md'),
                    path: normalizedPath('docs/page1.md'),
                    name: 'Page 1',
                },
                {
                    href: normalizedPath('page2.md'),
                    path: normalizedPath('docs/page2.md'),
                    name: 'Page 2',
                },
            ];

            const result = await llmsInstance.renderFull(run, 'Full Book', entries, {
                tocDir: 'docs',
                audience: 'human',
                fileName: LLMS_FULL_FILENAME,
            });

            // Title is always present
            expect(result).toContain('# Full Book');
            // The first article should NOT be added (it exceeds the 10-byte limit)
            expect(result).not.toContain('Collected Markdown Content');
            expect(collectBody).toHaveBeenCalledTimes(1);
            expect(collectBody.mock.calls[0][2]).toBe('docs/page1.md');
            // YFM022 should be logged as info
            expect(run.logger.info).toHaveBeenCalledWith(
                'YFM022',
                expect.stringContaining('size limit reached'),
            );
        });

        it('should use default llmsFullMaxSize (4M) when not specified', async () => {
            const run = createMockRun();
            const entries = [
                {
                    href: normalizedPath('page1.md'),
                    path: normalizedPath('docs/page1.md'),
                    name: 'Page 1',
                },
            ];

            const result = await llmsInstance.renderFull(run, 'Full Book', entries, {
                tocDir: 'docs',
                audience: 'human',
                fileName: LLMS_FULL_FILENAME,
            });

            expect(result).toContain('# Full Book');
            expect(result).toContain('Collected Markdown Content');
            expect(run.logger.info).not.toHaveBeenCalled();
        });
    });
});
