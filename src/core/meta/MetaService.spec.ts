import type {Meta} from './types';
import type {Run} from '~/core/run';

import {beforeEach, describe, expect, it, vi} from 'vitest';

import {MetaService} from './MetaService';

type MockConfig = {
    rawAddMeta: boolean;
    addSystemMeta: boolean;
    addResourcesMeta: boolean;
    addMetadataMeta: boolean;
};

// Create a minimal mock that matches the Run type structure
function createMockRun(config: Partial<MockConfig> = {}) {
    const mockConfig = {
        rawAddMeta: false,
        addSystemMeta: true,
        addResourcesMeta: true,
        addMetadataMeta: true,
        ...config,
    };

    // Return a minimal mock that satisfies the Run type requirements
    return {
        config: mockConfig,
        logger: {
            topic: () => () => {},
            warn: vi.fn(),
        },
        fs: {},
        normalize: (path: string) => path,
        input: '/mock/input' as AbsolutePath,
        originalInput: '/mock/input' as AbsolutePath,
        scopes: new Map(),
        exists: () => false,
        read: async () => '',
        write: async () => {},
        glob: async () => [],
        copy: async () => [],
        remove: async () => {},
        realpath: async (path: string) => path,
        realpathSync: (path: string) => path,
    } as unknown as Run<MockConfig>;
}

describe('MetaService', () => {
    let metaService: MetaService;

    beforeEach(() => {
        metaService = new MetaService(createMockRun());
    });

    it.each([
        '2026-02-29',
        '2026-11-31',
        '2026-11-31T12:00Z',
        '2026-11-12T12:00:00',
        '2026-11-12T24:00Z',
        '2026-11-12T12:00+24:00',
        '',
        null,
        20261112,
    ])('ignores invalid authored updatedAt %j and warns once', async (updatedAt) => {
        const file = 'article.md' as NormalizedPath;
        const run = createMockRun();
        const metaService = new MetaService(run);
        const fallback = '2026-03-20T12:00:00.000Z';

        metaService.addSource(file, {updatedAt});
        expect(metaService.get(file).updatedAt).toBeUndefined();
        metaService.add(file, {updatedAt: fallback});
        metaService.addSource(file, {updatedAt});

        expect((await metaService.dump(file)).updatedAt).toBe(fallback);
        expect(run.logger.warn).toHaveBeenCalledOnce();
        expect(run.logger.warn).toHaveBeenCalledWith(
            expect.stringContaining('article.md: Invalid updatedAt'),
        );
    });

    it.each([
        '2028-02-29',
        '2026-11-12T12:00:00+03:00',
        '2026-11-12T09:00:00.000Z',
        '2026-11-12T12:00-0330',
    ])('preserves authored updatedAt %s', async (updatedAt) => {
        const file = 'article.md' as NormalizedPath;
        metaService.addSource(file, {updatedAt});

        expect((await metaService.dump(file)).updatedAt).toBe(updatedAt);
    });

    it.each([false, true])('preserves a YAML timestamp in rawAddMeta=%s', async (rawAddMeta) => {
        const file = 'article.md' as NormalizedPath;
        const metaService = new MetaService(createMockRun({rawAddMeta}));
        const updatedAt = new Date('2026-11-12T12:00:00+03:00');
        const record = {updatedAt};

        metaService.addSource(file, record);

        expect(metaService.getAuthoredUpdatedAt(file)).toBe('2026-11-12T09:00:00.000Z');
        expect((await metaService.dump(file)).updatedAt).toBe('2026-11-12T09:00:00.000Z');
        expect(record.updatedAt).toBe(updatedAt);
    });

    it.each([{title: 'Updated'}, {updatedAt: '2026-11-31'}])(
        'clears the previous authored date when the source changes to %j',
        (record) => {
            const file = 'article.md' as NormalizedPath;
            metaService.addSource(file, {updatedAt: '2026-11-12'});
            expect(metaService.getAuthoredUpdatedAt(file)).toBe('2026-11-12');

            metaService.addSource(file, record);

            expect(metaService.getAuthoredUpdatedAt(file)).toBeUndefined();
            expect(metaService.get(file).updatedAt).toBeUndefined();
        },
    );

    it('deduplicates equal CSP records while preserving distinct rules', async () => {
        const file = 'page.md' as NormalizedPath;
        metaService.addResources(file, {
            csp: [{'img-src': 'https://images.example.com', 'frame-src': ['https://example.com']}],
        });
        metaService.addResources(file, {
            csp: [
                {'frame-src': ['https://example.com'], 'img-src': ['https://images.example.com']},
                {'frame-src': ['https://other.example.com']},
            ],
        });

        await expect(metaService.dump(file)).resolves.toMatchObject({
            csp: [
                {'img-src': ['https://images.example.com'], 'frame-src': ['https://example.com']},
                {'frame-src': ['https://other.example.com']},
            ],
        });
    });

    describe('dump()', () => {
        it('preserves an empty tags array', async () => {
            const file = 'test/file.md' as NormalizedPath;

            metaService.add(file, {tags: []});

            await expect(metaService.dump(file)).resolves.toMatchObject({tags: []});
        });

        it('preserves normalized technical tags in page data', async () => {
            const file = 'test/file.md' as NormalizedPath;

            metaService.add(file, {
                tags: [
                    ' info ',
                    '_Internal',
                    '',
                    'info',
                    'Tag',
                    'tag',
                    'a'.repeat(33),
                    `${'a'.repeat(32)}b`,
                    '😀'.repeat(33),
                ],
            });

            await expect(metaService.dump(file)).resolves.toMatchObject({
                tags: ['info', '_internal', 'tag', 'a'.repeat(32), '😀'.repeat(32)],
            });
        });

        it('warns when truncating a tag longer than 32 characters', async () => {
            const file = 'test/file.md' as NormalizedPath;
            const tag = 'A'.repeat(33);
            const run = createMockRun();
            const metaService = new MetaService(run);

            metaService.add(file, {tags: [tag]});
            await metaService.dump(file);

            expect(run.logger.warn).toHaveBeenCalledWith(
                file,
                `Tag "${tag}" exceeds 32 characters and will be truncated.`,
            );
        });

        it('warns and truncates when lowercasing expands a tag past the limit', async () => {
            const file = 'test/file.md' as NormalizedPath;
            const tag = 'İ'.repeat(32);
            const run = createMockRun();
            const metaService = new MetaService(run);

            metaService.add(file, {tags: [tag]});

            await expect(metaService.dump(file)).resolves.toMatchObject({
                tags: ['İ'.toLowerCase().repeat(16)],
            });
            expect(run.logger.warn).toHaveBeenCalledWith(
                file,
                `Tag "${tag}" exceeds 32 characters and will be truncated.`,
            );
        });

        it('preserves a summary with exactly 100 Unicode characters', async () => {
            const file = 'test/file.md' as NormalizedPath;
            const summary = '😀'.repeat(100);
            const run = createMockRun();
            const metaService = new MetaService(run);

            metaService.add(file, {summary});

            await expect(metaService.dump(file)).resolves.toMatchObject({summary});
            expect(run.logger.warn).not.toHaveBeenCalled();
        });

        it('warns and truncates a summary longer than 100 Unicode characters', async () => {
            const file = 'test/file.md' as NormalizedPath;
            const summary = '😀'.repeat(101);
            const run = createMockRun();
            const metaService = new MetaService(run);

            metaService.add(file, {summary});

            await expect(metaService.dump(file)).resolves.toMatchObject({
                summary: '😀'.repeat(100),
            });
            expect(run.logger.warn).toHaveBeenCalledWith(
                file,
                `The length of the summary "${summary}" exceeds 100 characters, and it will be truncated.`,
            );
        });

        it('warns and removes a summary that is not a string', async () => {
            const file = 'test/file.md' as NormalizedPath;
            const run = createMockRun();
            const metaService = new MetaService(run);

            metaService.add(file, {summary: {text: 'Summary'}});

            await expect(metaService.dump(file)).resolves.not.toHaveProperty('summary');
            expect(run.logger.warn).toHaveBeenCalledWith(
                file,
                'Summary must be a string and will be ignored.',
            );
        });
    });

    describe('set() vs add()', () => {
        it('set() overwrites all existing metadata', () => {
            const file = 'test/file.md' as NormalizedPath;

            metaService.addSystemVars(file, {var1: 'value1'});
            metaService.add(file, {title: 'Title'}, false);

            expect(metaService.get(file).__system).toBeDefined();
            expect(metaService.get(file).title).toBe('Title');

            // set() replaces everything
            const newMeta: Meta = {
                metadata: [],
                alternate: [],
                style: [],
                script: [],
                csp: [],
            };
            metaService.set(file, newMeta);

            expect(metaService.get(file).__system).toBeUndefined();
            expect(metaService.get(file).title).toBeUndefined();
        });

        it('add() merges metadata', () => {
            const file = 'test/file.md' as NormalizedPath;

            metaService.add(file, {title: 'Title'}, false);
            metaService.add(file, {description: 'Description'}, false);
            metaService.addSystemVars(file, {var1: 'value1'});
            metaService.addSystemVars(file, {var2: 'value2'});

            const meta = metaService.get(file);
            expect(meta.title).toBe('Title');
            expect(meta.description).toBe('Description');
            expect(meta.__system).toEqual({var1: 'value1', var2: 'value2'});
        });

        it('keeps noIndex enabled regardless of metadata order', () => {
            const firstFile = 'test/first.md' as NormalizedPath;
            const secondFile = 'test/second.md' as NormalizedPath;

            metaService.add(firstFile, {noIndex: true});
            metaService.add(firstFile, {noIndex: false});
            metaService.add(secondFile, {noIndex: false});
            metaService.add(secondFile, {noIndex: true});

            expect(metaService.get(firstFile).noIndex).toBe(true);
            expect(metaService.get(secondFile).noIndex).toBe(true);
        });
    });

    describe('addSystemVars()', () => {
        it('should add __system vars', () => {
            const file = 'en/test/page.md' as NormalizedPath;

            metaService.addSystemVars(file, {testVar: 'test-value'});

            const meta = metaService.get(file);
            expect(meta.__system).toEqual({testVar: 'test-value'});
        });

        it('should merge multiple addSystemVars() calls', () => {
            const file = 'en/test/page.md' as NormalizedPath;

            metaService.addSystemVars(file, {var1: 'value1'});
            metaService.addSystemVars(file, {var2: 'value2'});

            const meta = metaService.get(file);
            expect(meta.__system).toEqual({var1: 'value1', var2: 'value2'});
        });
    });

    describe('metadata independence', () => {
        it('should not mix metadata between different files', () => {
            const fileA = 'en/docs/page-a.md' as NormalizedPath;
            const fileB = 'en/docs/page-b.md' as NormalizedPath;

            metaService.add(fileA, {title: 'Page A'}, false);
            metaService.addSystemVars(fileA, {varA: 'valueA'});

            metaService.add(fileB, {title: 'Page B'}, false);
            metaService.addSystemVars(fileB, {varB: 'valueB'});

            const metaA = metaService.get(fileA);
            const metaB = metaService.get(fileB);

            expect(metaA.title).toBe('Page A');
            expect(metaA.__system).toEqual({varA: 'valueA'});

            expect(metaB.title).toBe('Page B');
            expect(metaB.__system).toEqual({varB: 'valueB'});
        });
    });

    describe('rawAddMeta functionality', () => {
        it('should replace all metadata when rawAddMeta is true and isRaw is true', () => {
            const file = 'test/file.md' as NormalizedPath;
            const metaService = new MetaService(createMockRun({rawAddMeta: true}));

            // Add initial metadata using raw mode since rawAddMeta is true
            metaService.add(
                file,
                {title: 'Initial Title', description: 'Initial Description'},
                true,
            );
            metaService.addSystemVars(file, {var1: 'value1'});

            // Verify initial state
            const initialMeta = metaService.get(file);
            expect(initialMeta.title).toBe('Initial Title');
            expect(initialMeta.description).toBe('Initial Description');
            expect(initialMeta.__system).toEqual({var1: 'value1'});

            // Add raw metadata - should replace everything
            metaService.add(file, {title: 'Raw Title'}, true);

            // Verify raw metadata replaced everything
            const rawMeta = metaService.get(file);
            expect(rawMeta.title).toBe('Raw Title');
            expect(rawMeta.description).toBeUndefined();
            expect(rawMeta.__system).toBeUndefined();
        });

        it('should do nothing when rawAddMeta is true but isRaw is false', () => {
            const file = 'test/file.md' as NormalizedPath;
            const metaService = new MetaService(createMockRun({rawAddMeta: true}));

            // Add initial metadata using raw mode since rawAddMeta is true
            metaService.add(file, {title: 'Initial Title'}, true);
            metaService.addSystemVars(file, {var1: 'value1'});

            // Verify initial state
            const initialMeta = metaService.get(file);
            expect(initialMeta.title).toBe('Initial Title');
            expect(initialMeta.__system).toEqual({var1: 'value1'});

            // Add non-raw metadata - should do nothing when rawAddMeta is true
            metaService.add(file, {description: 'New Description'}, false);

            // Verify metadata was not changed
            const unchangedMeta = metaService.get(file);
            expect(unchangedMeta.title).toBe('Initial Title');
            expect(unchangedMeta.description).toBeUndefined(); // Should not be added
            expect(unchangedMeta.__system).toEqual({var1: 'value1'});
        });

        it('should preserve a toc noIndex when raw metadata disables it', () => {
            const file = 'test/file.md' as NormalizedPath;
            const metaService = new MetaService(createMockRun({rawAddMeta: true}));

            metaService.add(file, {noIndex: true});
            metaService.add(file, {title: 'Raw Title', noIndex: false}, true);

            expect(metaService.get(file)).toMatchObject({title: 'Raw Title', noIndex: true});
        });

        it.each([{}, {title: 'Raw Title', noIndex: false}])(
            'does not mutate cached raw frontmatter when toc enables noIndex: %j',
            (frontmatter) => {
                const file = 'test.md' as NormalizedPath;
                const metaService = new MetaService(createMockRun({rawAddMeta: true}));
                const original = {...frontmatter};

                metaService.add(file, frontmatter, true);
                metaService.add(file, {noIndex: true});

                expect(frontmatter).toEqual(original);
                expect(metaService.get(file)).not.toBe(frontmatter);
                expect(metaService.get(file)).toMatchObject({...original, noIndex: true});
            },
        );

        it('should preserve a raw noIndex when toc metadata disables it', () => {
            const file = 'test/file.md' as NormalizedPath;
            const metaService = new MetaService(createMockRun({rawAddMeta: true}));

            metaService.add(file, {title: 'Raw Title', noIndex: true}, true);
            metaService.add(file, {noIndex: false});

            expect(metaService.get(file)).toMatchObject({title: 'Raw Title', noIndex: true});
        });

        it('should merge metadata when rawAddMeta is false regardless of isRaw', () => {
            const file = 'test/file.md' as NormalizedPath;
            const metaService = new MetaService(createMockRun({rawAddMeta: false}));

            // Add some initial metadata
            metaService.add(file, {title: 'Initial Title'}, false);
            metaService.addSystemVars(file, {var1: 'value1'});

            // Add raw metadata - should still merge since rawAddMeta is false
            metaService.add(file, {description: 'Raw Description'}, true);

            // Verify metadata was merged
            const mergedMeta = metaService.get(file);
            expect(mergedMeta.title).toBe('Initial Title');
            expect(mergedMeta.description).toBe('Raw Description');
            expect(mergedMeta.__system).toEqual({var1: 'value1'});
        });

        it('should handle default isRaw parameter (false)', () => {
            const file = 'test/file.md' as NormalizedPath;
            const metaService = new MetaService(createMockRun({rawAddMeta: false}));

            // Add some initial metadata
            metaService.add(file, {title: 'Initial Title'}, false);
            metaService.addSystemVars(file, {var1: 'value1'});

            // Add metadata without isRaw parameter (should default to false)
            metaService.add(file, {description: 'Default Description'});

            // Verify metadata was merged
            const mergedMeta = metaService.get(file);
            expect(mergedMeta.title).toBe('Initial Title');
            expect(mergedMeta.description).toBe('Default Description');
            expect(mergedMeta.__system).toEqual({var1: 'value1'});
        });
    });
});
