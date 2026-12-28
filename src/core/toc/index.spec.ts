import type {RunSpy} from '~/commands/build/__tests__';
import type {BuildConfig} from '~/commands/build/types';
import type {RawToc, Toc} from './types';
import type {TocServiceConfig} from './TocService';
import type {Preset} from '~/core/vars';

import {join} from 'node:path';
import {describe, expect, it, vi} from 'vitest';
import {when} from 'vitest-when';
import {dedent} from 'ts-dedent';

import {setupRun} from '~/commands/build/__tests__';
import {normalizePath} from '~/core/utils';

import {TocService} from './TocService';
import {getHooks} from './hooks';

type Options = DeepPartial<TocServiceConfig>;

vi.mock('../vars/VarsService');

function setupService(options: Options = {}) {
    const run = setupRun({
        ignoreStage: [],
        removeHiddenTocItems: false,
        ...options,
        template: {
            enabled: true,
            ...(options.template || {}),
            features: {
                conditions: true,
                substitutions: true,
                ...((options.template || {}).features || {}),
            },
        } as BuildConfig['template'],
    });
    const toc = new TocService(run, {});

    return {run, toc};
}

function mockData(run: RunSpy, content: string, vars: Preset, files: Files, copy: Copy) {
    when(run.vars.for)
        .calledWith('toc.yaml' as NormalizedPath)
        .thenReturn(vars);

    when(run.read)
        .calledWith(normalizePath(join(run.input, './toc.yaml')) as AbsolutePath)
        .thenResolve(content);

    for (const [path, content] of Object.entries(files)) {
        when(run.read)
            .calledWith(normalizePath(join(run.input, path)) as AbsolutePath)
            .thenResolve(content as string);
    }

    for (const [from, to] of copy) {
        when(run.copy)
            .calledWith(
                normalizePath(join(run.input, from)) as AbsolutePath,
                normalizePath(join(run.input, to)) as AbsolutePath,
                expect.anything(),
            )
            .thenResolve([]);
    }
}

type Files = Hash<string>;
type Copy = [RelativePath, RelativePath][];
function test(
    content: string,
    options: Options = {},
    vars: Preset = {},
    files: Files = {},
    copy: Copy = [],
) {
    return async () => {
        const {run, toc} = setupService(options);

        mockData(run, content, vars, files, copy);

        await toc.init(['toc.yaml'] as NormalizedPath[]);

        const vfile = await toc.dump('toc.yaml' as NormalizedPath);

        expect(vfile.toString()).toMatchSnapshot();
    };
}

describe('toc-loader', () => {
    describe('search groups', () => {
        it('interpolates an inline include title and preserves explicit child groups', async () => {
            const {run, toc} = setupService();
            mockData(
                run,
                dedent`
                    items:
                      - include: {mode: link, path: nested/toc.yaml}
                        searchGroup: {title: "{{product}} support"}
                `,
                {product: 'Mail'},
                {
                    'nested/toc.yaml': dedent`
                        items:
                          - href: help.md
                          - name: FAQ
                            href: faq.md
                            searchGroup: true
                    `,
                },
                [],
            );

            await toc.init(['toc.yaml'] as NormalizedPath[]);

            expect(toc.for('toc.yaml' as NormalizedPath).items).toMatchObject([
                {href: 'nested/help.md', searchGroup: {title: 'Mail support'}},
                {href: 'nested/faq.md', searchGroup: true},
            ]);
        });

        it('requires an explicit search group title for an unnamed include', async () => {
            const {run, toc} = setupService();
            mockData(
                run,
                dedent`
                    items:
                      - include: {mode: link, path: nested/toc.yaml}
                        searchGroup: true
                `,
                {},
                {'nested/toc.yaml': 'items: [{href: help.md}]'},
                [],
            );

            await expect(toc.init(['toc.yaml'] as NormalizedPath[])).rejects.toThrow(
                'Unnamed include in toc.yaml requires searchGroup.title',
            );
        });
    });

    describe('page audience validation', () => {
        it.each(['agents', 'human', 'false', 'null'])(
            'rejects invalid visibility %s before generation',
            async (value) => {
                const {run, toc} = setupService();
                mockData(run, `items:\n  - href: agent.md\n    visibility: ${value}\n`, {}, {}, []);
                await expect(toc.init(['toc.yaml'] as NormalizedPath[])).rejects.toThrow(
                    'Invalid visibility',
                );
            },
        );

        it('refreshes an initially empty audience index when a worker receives or replaces a TOC', async () => {
            const {toc} = setupService();
            const path = 'guide.md' as NormalizedPath;
            expect(await toc.init([])).toEqual([]);
            expect(toc.audience(path)).toBeUndefined();

            const shared = {path: 'toc.yaml', href: path} as Toc;
            toc.relations.consume({
                nodes: [{name: 'toc.yaml', data: {type: 'toc', data: shared}}],
                dependencies: [],
            });
            expect(toc.audience(path)).toBe('common');
            const previousDump = await toc.dump(shared.path);
            expect(await toc.dump(shared.path)).toBe(previousDump);

            toc.relations.setNodeData('toc.yaml', {
                type: 'toc',
                data: {...shared, visibility: 'agent'},
            });
            expect(toc.audience(path)).toBe('agent');
            toc.release(shared.path);
            expect((await toc.dump(shared.path)).data.visibility).toBe('agent');
            toc.relations.release('toc.yaml');
            expect(toc.audience(path)).toBeUndefined();
        });

        it('inherits agent visibility from an unnamed included TOC', async () => {
            const {run, toc} = setupService();
            mockData(
                run,
                'items:\n  - include:\n      path: nested/toc.yaml\n      mode: link\n',
                {},
                {
                    'nested/toc.yaml': 'visibility: agent\nitems:\n  - href: agent.md\n',
                },
                [],
            );
            await toc.init(['toc.yaml'] as NormalizedPath[]);
            expect(toc.audience('nested/agent.md' as NormalizedPath)).toBe('agent');
        });

        it('rejects a shared alias of an agent-only document', async () => {
            const {run, toc} = setupService();
            mockData(
                run,
                'items:\n  - href: agent.md\n  - href: agent.md\n    visibility: agent\n',
                {},
                {},
                [],
            );
            await expect(toc.init(['toc.yaml'] as NormalizedPath[])).rejects.toThrow(
                'common at toc.yaml.items[0] and agent at toc.yaml.items[1]',
            );
        });
    });
    describe('entry index', () => {
        it('shares the reachable entry set and keeps the array API independent', () => {
            const {toc} = setupService();
            const graph = toc.relations;
            graph.addNode('toc.yaml', {type: 'toc', data: {} as Toc});
            graph.addNode('page.md', {type: 'entry', data: undefined});
            graph.addNode('detached.md', {type: 'entry', data: undefined});
            graph.addDependency('toc.yaml', 'page.md');
            const order = vi.spyOn(graph, 'overallOrder');

            const entries = toc.entrySet;
            expect(entries).toEqual(new Set(['page.md']));
            expect(toc.entrySet).toBe(entries);
            toc.entries.pop();
            expect(toc.entries).toEqual(['page.md']);
            expect(order).toHaveBeenCalledTimes(1);

            graph.addDependency('toc.yaml', 'detached.md');
            expect(toc.entrySet).toEqual(new Set(['page.md', 'detached.md']));
            graph.removeDependency('toc.yaml', 'page.md');
            expect(toc.entrySet).toEqual(new Set(['detached.md']));
            graph.removeNode('detached.md');
            expect(toc.entrySet.size).toBe(0);
            expect(order).toHaveBeenCalledTimes(4);
        });

        it('refreshes after worker synchronization, metadata changes and graph release', () => {
            const {toc} = setupService();
            expect(toc.entrySet.size).toBe(0);
            toc.relations.consume({
                nodes: [
                    {name: 'toc.yaml', data: {type: 'toc', data: undefined}},
                    {name: 'page.md', data: {type: 'entry', data: undefined}},
                    {name: 'detached.md', data: {type: 'entry', data: undefined}},
                ],
                dependencies: [{from: 'toc.yaml', to: 'page.md'}],
            });
            expect(toc.entrySet).toEqual(new Set(['page.md', 'detached.md']));

            toc.relations.setNodeData('toc.yaml', {type: 'toc', data: {} as Toc});
            expect(toc.entrySet).toEqual(new Set(['page.md']));
            toc.relations.setNodeData('page.md', {type: 'source', data: undefined});
            expect(toc.entrySet.size).toBe(0);

            toc.relations.release('toc.yaml');
            expect(toc.entrySet).toEqual(new Set(['detached.md']));
        });
    });

    it(
        'should handle simple title',
        test(dedent`
            title: Title
        `),
    );

    it(
        'should handle filter title',
        test(
            dedent`
                title:
                  - text: Title A
                    when: var == "A"
                  - text: Title B
                    when: var == "B"
            `,
            {},
            {var: 'B'},
        ),
    );

    it('should interpolate title', test(`title: Title {{var}}`, {}, {var: 'C'}));

    it(
        'should interpolate conditions in title',
        test(
            dedent`
                title: Title {% if var == "C"%} IF {% endif %}
            `,
            {},
            {var: 'C'},
        ),
    );

    it(
        'should interpolate filter title',
        test(
            dedent`
                title:
                  - text: Title A
                    when: var == "A"
                  - text: Title B
                    when: var == "B"
                  - text: Title {{var}}
                    when: var == "C"
            `,
            {},
            {var: 'C'},
        ),
    );

    it(
        'should not interpolate title if substitutions is disabled',
        test(
            dedent`
                title: Title {{var}}
            `,
            {template: {features: {substitutions: false}}},
            {var: 'C'},
        ),
    );

    it(
        'should not interpolate title if conditions is disabled',
        test(
            dedent`
                title: Title {% if var == "C"%} IF {% endif %}
            `,
            {template: {features: {conditions: false}}},
            {var: 'C'},
        ),
    );

    it(
        'should not interpolate title if both templating is disabled',
        test(
            dedent`
                title: Title {% if var == "C"%} IF {% endif %}
            `,
            {template: {features: {conditions: false, substitutions: false}}},
            {var: 'C'},
        ),
    );

    it(
        'should not filter item with accepted rule',
        test(
            dedent`
                items:
                  - name: Visible Item 1
                  - name: Visible Item {{name}}
                    when: stage == 'test'
                  - name: Visible Item 3
            `,
            {},
            {stage: 'test', name: 2},
        ),
    );

    it(
        'should filter item with declined rule',
        test(
            dedent`
                items:
                  - name: Visible Item 1
                  - name: Item {{name}}
                    when: stage == 'test'
                  - name: Visible Item 2
            `,
            {},
            {stage: 'dev'},
        ),
    );

    it(
        'should filter hidden item',
        test(
            dedent`
                items:
                  - name: Visible Item 1
                  - name: Hidden Item {{name}}
                    hidden: true
                    when: stage == 'test'
                  - name: Visible Item 2
                    when: stage == 'test'
            `,
            {removeHiddenTocItems: true},
            {stage: 'test'},
        ),
    );

    it(
        'should remove empty items (no children and no href)',
        test(
            dedent`
                items:
                  - name: Item with href
                    href: page.md
                  - name: Empty item
                  - name: Item with children
                    items:
                      - name: Child item
                        href: child.md
                  - name: Another empty item
            `,
            {removeEmptyTocItems: true},
            {},
        ),
    );

    it(
        'should interpolate item name',
        test(
            dedent`
                items:
                  - name: Item {{name}}
            `,
            {},
            {name: 'C'},
        ),
    );

    it(
        'should interpolate item href',
        test(
            dedent`
                items:
                  - href: "{{file}}"
            `,
            {},
            {file: './file.md'},
        ),
    );

    it(
        'should interpolate nested item',
        test(
            dedent`
                items:
                  - name: Parent
                    items:
                      - name: Item {{name}}
                        href: "{{file}}"
            `,
            {},
            {name: 'C', file: './file.md'},
        ),
    );

    it(
        'should normalize items',
        test(
            dedent`
                items:
                  - name: Item without extension
                    href: some/href
                  - name: Item with slash
                    href: some/href/
            `,
            {},
            {},
        ),
    );

    it(
        'should load restricted-access as string',
        test(
            dedent`
                name: root
                restricted-access: admin
                items:
                  - name: Item without access
                    href: some/href.md
            `,
            {},
            {},
        ),
    );
    it(
        'should load restricted-access as array',
        test(
            dedent`
                name: root
                restricted-access:
                  - admin
                  - user
                items:
                  - name: Item without access
                    href: some/href.md
            `,
            {},
            {},
        ),
    );
    it(
        'should load restricted-access as array on two level',
        test(
            dedent`
                name: root
                restricted-access:
                  - admin
                  - user
                items:
                  - name: Item without access
                    restricted-access:
                      - userA
                      - userB
                    href: some/href.md
            `,
            {},
            {},
        ),
    );

    describe('noIndex', () => {
        it('applies root noIndex to the entry point and all descendants', async () => {
            const {run, toc} = setupService();
            const warn = vi.spyOn(run.logger, 'warn');
            const content = dedent`
                title: Private documentation
                href: index.md
                noIndex: true
                items:
                  - name: Child
                    href: child.md
                    noIndex: false
            `;

            mockData(run, content, {}, {}, []);
            await toc.init(['toc.yaml'] as NormalizedPath[]);

            expect(run.meta.get('index.md' as NormalizedPath).noIndex).toBe(true);
            expect(run.meta.get('child.md' as NormalizedPath).noIndex).toBe(true);
            expect(warn).toHaveBeenCalledWith(
                'Ignoring noIndex: false for "Child" in toc: toc.yaml; inherited noIndex: true cannot be overridden.',
            );
        });

        it('applies item noIndex to its page and descendants without affecting siblings', async () => {
            const {run, toc} = setupService();
            const content = dedent`
                items:
                  - name: Public page
                    href: public.md
                  - name: Private section
                    href: private.md
                    noIndex: true
                    items:
                      - name: Private child
                        href: private-child.md
                        noIndex: false
                  - name: Another public page
                    href: another-public.md
            `;

            mockData(run, content, {}, {}, []);
            await toc.init(['toc.yaml'] as NormalizedPath[]);

            expect(run.meta.get('public.md' as NormalizedPath).noIndex).toBeUndefined();
            expect(run.meta.get('private.md' as NormalizedPath).noIndex).toBe(true);
            expect(run.meta.get('private-child.md' as NormalizedPath).noIndex).toBe(true);
            expect(run.meta.get('another-public.md' as NormalizedPath).noIndex).toBeUndefined();
        });

        it('accepts noIndex: false without an inherited restriction', async () => {
            const {run, toc} = setupService();
            const warn = vi.spyOn(run.logger, 'warn');
            const content = dedent`
                noIndex: false
                items:
                  - name: Public page
                    href: public.md
                    noIndex: false
            `;

            mockData(run, content, {}, {}, []);
            await toc.init(['toc.yaml'] as NormalizedPath[]);

            expect(run.meta.get('public.md' as NormalizedPath).noIndex).toBeUndefined();
            expect(warn).not.toHaveBeenCalled();
        });

        it.each(['Named include', ''])(
            'warns about ignored noIndex overrides in an include: %s',
            async (name) => {
                const {run, toc} = setupService();
                const warn = vi.spyOn(run.logger, 'warn');
                const content = dedent`
                    items:
                      - name: '${name}'
                        noIndex: true
                        include:
                          path: _includes/private/toc.yaml
                          mode: link
                `;
                const files = {
                    '_includes/private/toc.yaml': dedent`
                        noIndex: false
                        items:
                          - name: Private page
                            href: page.md
                            noIndex: false
                    `,
                };

                mockData(run, content, {}, files, []);
                await toc.init(['toc.yaml'] as NormalizedPath[]);

                expect(run.meta.get('_includes/private/page.md' as NormalizedPath).noIndex).toBe(
                    true,
                );
                expect(warn).toHaveBeenCalledWith(
                    'Ignoring noIndex: false for "<unnamed>" in toc: _includes/private/toc.yaml; inherited noIndex: true cannot be overridden.',
                );
                expect(warn).toHaveBeenCalledWith(
                    expect.stringContaining('noIndex: false for "Private page"'),
                );
            },
        );

        it('preserves noIndex from named, flat, and locally restricted includes', async () => {
            const {run, toc} = setupService();
            const content = dedent`
                items:
                  - name: Named include
                    include:
                      path: _includes/named/toc.yaml
                      mode: link
                  - include:
                      path: _includes/flat/toc.yaml
                      mode: link
                  - noIndex: true
                    include:
                      path: _includes/local/toc.yaml
                      mode: link
            `;
            const files = {
                '_includes/named/toc.yaml': dedent`
                    noIndex: true
                    items:
                      - name: Named page
                        href: page.md
                `,
                '_includes/flat/toc.yaml': dedent`
                    noIndex: true
                    items:
                      - name: Flat page
                        href: page.md
                `,
                '_includes/local/toc.yaml': dedent`
                    items:
                      - name: Locally restricted page
                        href: page.md
                `,
            };

            mockData(run, content, {}, files, []);
            await toc.init(['toc.yaml'] as NormalizedPath[]);

            expect(run.meta.get('_includes/named/page.md' as NormalizedPath).noIndex).toBe(true);
            expect(run.meta.get('_includes/flat/page.md' as NormalizedPath).noIndex).toBe(true);
            expect(run.meta.get('_includes/local/page.md' as NormalizedPath).noIndex).toBe(true);
        });

        describe('search.hiddenPolicy', () => {
            const content = dedent`
                items:
                  - name: Public page
                    href: public.md
                  - name: Hidden page
                    href: hidden.md
                    hidden: true
                  - name: Hidden section
                    href: section.md
                    hidden: true
                    items:
                      - name: Nested page
                        href: nested.md
            `;

            it('does not restrict hidden items by default', async () => {
                const {run, toc} = setupService();

                mockData(run, content, {}, {}, []);
                await toc.init(['toc.yaml'] as NormalizedPath[]);

                expect(run.meta.get('public.md' as NormalizedPath).noIndex).toBeUndefined();
                expect(run.meta.get('hidden.md' as NormalizedPath).noIndex).toBeUndefined();
                expect(run.meta.get('section.md' as NormalizedPath).noIndex).toBeUndefined();
                expect(run.meta.get('nested.md' as NormalizedPath).noIndex).toBeUndefined();
            });

            it('restricts hidden items and their descendants when enabled', async () => {
                const {run, toc} = setupService({search: {hiddenPolicy: true}});

                mockData(run, content, {}, {}, []);
                await toc.init(['toc.yaml'] as NormalizedPath[]);

                expect(run.meta.get('public.md' as NormalizedPath).noIndex).toBeUndefined();
                expect(run.meta.get('hidden.md' as NormalizedPath).noIndex).toBe(true);
                expect(run.meta.get('section.md' as NormalizedPath).noIndex).toBe(true);
                expect(run.meta.get('nested.md' as NormalizedPath).noIndex).toBe(true);
            });

            it('keeps hidden items with explicit noIndex: false indexable', async () => {
                const {run, toc} = setupService({search: {hiddenPolicy: true}});
                const warn = vi.spyOn(run.logger, 'warn');
                const content = dedent`
                    items:
                      - name: Hidden page
                        href: hidden.md
                        hidden: true
                        noIndex: false
                      - name: Hidden section
                        href: section.md
                        hidden: true
                        noIndex: false
                        items:
                          - name: Nested page
                            href: nested.md
                          - name: Nested private page
                            href: nested-private.md
                            noIndex: true
                      - name: Indexed section
                        href: indexed.md
                        noIndex: false
                        items:
                          - name: Hidden child
                            href: hidden-child.md
                            hidden: true
                `;

                mockData(run, content, {}, {}, []);
                await toc.init(['toc.yaml'] as NormalizedPath[]);

                expect(run.meta.get('hidden.md' as NormalizedPath).noIndex).toBeUndefined();
                expect(run.meta.get('section.md' as NormalizedPath).noIndex).toBeUndefined();
                expect(run.meta.get('nested.md' as NormalizedPath).noIndex).toBeUndefined();
                expect(run.meta.get('nested-private.md' as NormalizedPath).noIndex).toBe(true);
                expect(run.meta.get('indexed.md' as NormalizedPath).noIndex).toBeUndefined();
                expect(run.meta.get('hidden-child.md' as NormalizedPath).noIndex).toBeUndefined();
                expect(warn).not.toHaveBeenCalled();
            });

            it('does not let noIndex: false override an inherited noIndex: true', async () => {
                const {run, toc} = setupService({search: {hiddenPolicy: true}});
                const content = dedent`
                    items:
                      - name: Private section
                        href: private.md
                        noIndex: true
                        items:
                          - name: Hidden child
                            href: hidden-child.md
                            hidden: true
                            noIndex: false
                `;

                mockData(run, content, {}, {}, []);
                await toc.init(['toc.yaml'] as NormalizedPath[]);

                expect(run.meta.get('private.md' as NormalizedPath).noIndex).toBe(true);
                expect(run.meta.get('hidden-child.md' as NormalizedPath).noIndex).toBe(true);
            });

            it('restricts hidden items inside named includes', async () => {
                const {run, toc} = setupService({search: {hiddenPolicy: true}});
                const content = dedent`
                    items:
                      - name: Hidden include
                        hidden: true
                        include:
                          path: _includes/hidden/toc.yaml
                          mode: link
                      - name: Visible include
                        include:
                          path: _includes/visible/toc.yaml
                          mode: link
                `;
                const files = {
                    '_includes/hidden/toc.yaml': dedent`
                        items:
                          - name: Included page
                            href: page.md
                    `,
                    '_includes/visible/toc.yaml': dedent`
                        items:
                          - name: Included page
                            href: page.md
                          - name: Included hidden page
                            href: hidden.md
                            hidden: true
                    `,
                };

                mockData(run, content, {}, files, []);
                await toc.init(['toc.yaml'] as NormalizedPath[]);

                expect(run.meta.get('_includes/hidden/page.md' as NormalizedPath).noIndex).toBe(
                    true,
                );
                expect(
                    run.meta.get('_includes/visible/page.md' as NormalizedPath).noIndex,
                ).toBeUndefined();
                expect(run.meta.get('_includes/visible/hidden.md' as NormalizedPath).noIndex).toBe(
                    true,
                );
            });

            it.each(['Named include', ''])(
                'keeps noIndex: false from an included toc root: %s',
                async (name) => {
                    const {run, toc} = setupService({search: {hiddenPolicy: true}});
                    const content = dedent`
                        items:
                          - name: '${name}'
                            include:
                              path: child/toc.yaml
                              mode: link
                    `;
                    const files = {
                        'child/toc.yaml': dedent`
                            noIndex: false
                            items:
                              - name: Hidden page
                                href: hidden.md
                                hidden: true
                              - name: Hidden private page
                                href: private.md
                                hidden: true
                                noIndex: true
                        `,
                    };

                    mockData(run, content, {}, files, []);
                    await toc.init(['toc.yaml'] as NormalizedPath[]);

                    expect(
                        run.meta.get('child/hidden.md' as NormalizedPath).noIndex,
                    ).toBeUndefined();
                    expect(run.meta.get('child/private.md' as NormalizedPath).noIndex).toBe(true);
                },
            );

            it('keeps noIndex: false from an unnamed include inside a hidden section', async () => {
                const {run, toc} = setupService({search: {hiddenPolicy: true}});
                const content = dedent`
                    items:
                      - name: Hidden section
                        href: section.md
                        hidden: true
                        items:
                          - noIndex: false
                            include:
                              path: child/toc.yaml
                              mode: link
                `;
                const files = {
                    'child/toc.yaml': dedent`
                        items:
                          - name: Included page
                            href: page.md
                    `,
                };

                mockData(run, content, {}, files, []);
                await toc.init(['toc.yaml'] as NormalizedPath[]);

                expect(run.meta.get('section.md' as NormalizedPath).noIndex).toBe(true);
                expect(run.meta.get('child/page.md' as NormalizedPath).noIndex).toBeUndefined();
            });

            it('does not let an included noIndex: false override noIndex: true', async () => {
                const {run, toc} = setupService({search: {hiddenPolicy: true}});
                const content = dedent`
                    items:
                      - name: Private include
                        noIndex: true
                        include:
                          path: child/toc.yaml
                          mode: link
                `;
                const files = {
                    'child/toc.yaml': dedent`
                        noIndex: false
                        items:
                          - name: Included page
                            href: page.md
                    `,
                };

                mockData(run, content, {}, files, []);
                await toc.init(['toc.yaml'] as NormalizedPath[]);

                expect(run.meta.get('child/page.md' as NormalizedPath).noIndex).toBe(true);
            });
        });
    });

    describe('includes', () => {
        it(
            'should rebase items href for includes in link mode',
            test(
                dedent`
                    items:
                      - name: Outer Item
                        include:
                          path: _includes/core/i-toc.yaml
                          mode: link
                `,
                {},
                {},
                {
                    '_includes/core/i-toc.yaml': dedent`
                        items:
                          - name: Inner Item 1
                            href: item-1.md
                            items:
                              - name: Inner Sub Item 1
                                href: sub-item-1.md
                          - name: Inner Item 2
                            href: ./item-2.md
                          - name: Inner Item 3
                            href: ./sub/item-3.md
                          - name: Inner Item 4
                            href: sub/item-4.md
                          - name: Inner Item 5
                            href: ../item-5.md
                          - name: Inner Item 6
                            href: https://example.com
                          - name: Inner Item 7
                            href: //example.com
                    `,
                },
            ),
        );

        it(
            'should merge includes in link mode',
            test(
                dedent`
                    items:
                      - name: Outer Item
                        include:
                          path: _includes/core/i-toc.yaml
                          mode: link
                `,
                {},
                {},
                {
                    '_includes/core/i-toc.yaml': dedent`
                        items:
                          - name: Inner Item 1
                    `,
                },
            ),
        );

        it(
            'should merge includes in flat link mode',
            test(
                dedent`
                    items:
                      - include:
                          path: _includes/core/i-toc.yaml
                          mode: link
                `,
                {},
                {},
                {
                    '_includes/core/i-toc.yaml': dedent`
                        items:
                          - name: Inner Item 1
                    `,
                },
            ),
        );

        it(
            'should merge deep includes in link mode',
            test(
                dedent`
                    items:
                      - name: Outer Item
                        include:
                            path: _includes/core/i-toc.yaml
                            mode: link
                `,
                {},
                {},
                {
                    '_includes/core/i-toc.yaml': dedent`
                        items:
                          - name: Inner Item 1
                            href: item-1.md
                          - name: Inner Item 2
                            include:
                              path: ../lib/i-toc.yaml
                              mode: link
                    `,
                    '_includes/lib/i-toc.yaml': dedent`
                        items:
                          - name: Inner Lib Item 1
                            href: item-1.md
                    `,
                },
            ),
        );

        it(
            'should merge deep includes in merge mode',
            test(
                dedent`
                    items:
                      - name: Outer Item
                        include:
                            path: _includes/core/toc.yaml
                            mode: link
                `,
                {},
                {},
                {
                    '_includes/core/toc.yaml': dedent`
                        items:
                          - name: Inner Item 1
                            href: item-1.md
                          - name: Inner Item 2
                            include:
                              path: ../merge/i-toc.yaml
                              mode: merge
                    `,
                    '_includes/core/sub/toc.yaml': dedent`
                        items:
                          - name: Inner Sub Item 1
                            href: sub-item-1.md
                    `,
                    '_includes/merge/i-toc.yaml': dedent`
                        items:
                          - name: Inner Merge Item 1
                            href: merge-item-1.md
                          - include:
                              path: ../deep-merge/i-toc.yaml
                              mode: merge
                          - include:
                              path: ./sub/toc.yaml
                              mode: merge
                    `,
                    '_includes/deep-merge/i-toc.yaml': dedent`
                        items:
                          - name: Inner Deep Merge Item 1
                            href: deep-merge-item-1.md
                    `,
                },
                [
                    ['_includes/merge', '_includes/core'],
                    ['_includes/deep-merge', '_includes/core'],
                    ['_includes/core/sub', '_includes/core'],
                ] as [RelativePath, RelativePath][],
            ),
        );
    });

    describe('includers', () => {
        it('should throw on unregistered includer', async () => {
            await expect(
                test(
                    dedent`
                    items:
                      - name: Common item
                      - include:
                          path: _includes/core/i-toc.yaml
                          mode: link
                          includers:
                            - name: unknown
                `,
                    {},
                    {},
                    {
                        '_includes/core/i-toc.yaml': dedent`
                        items:
                          - name: Inner Item 1
                    `,
                    },
                ),
            ).rejects.toThrow(`Includer with name 'unknown' is not registered.`);
        });

        it('should handle registered includer', async () => {
            const {run, toc} = setupService({});
            const content = dedent`
                items:
                  - name: Common item
                  - include:
                      path: _includes/core/i-toc.yaml
                      mode: link
                      includers:
                        - name: expected
            `;
            const files = {
                '_includes/core/i-toc.yaml': dedent`
                    items:
                      - name: Inner Item 1
                `,
            };

            mockData(run, content, {}, files, []);

            getHooks(toc)
                .Includer.for('expected')
                .tap('Tests', (toc) => ({
                    ...toc,
                    stage: 'test',
                }));

            await toc.init(['toc.yaml'] as NormalizedPath[]);

            const vfile = await toc.dump('toc.yaml' as NormalizedPath);

            expect(vfile.toString()).toMatchSnapshot();
        });

        it('should fix include path', async () => {
            expect.assertions(2);

            const {run, toc} = setupService({});
            const content = dedent`
                items:
                  - name: Common item
                  - include:
                      path: _includes/core
                      mode: link
                      includers:
                        - name: expected
            `;
            const files = {};

            mockData(run, content, {}, files, []);

            getHooks(toc)
                .Includer.for('expected')
                .tap('Tests', (toc, options) => {
                    expect(options).toMatchObject({
                        path: '_includes/core/toc.yaml',
                    });

                    return {
                        ...toc,
                        stage: 'test',
                    };
                });

            await toc.init(['toc.yaml'] as NormalizedPath[]);

            const vfile = await toc.dump('toc.yaml' as NormalizedPath);

            expect(vfile.toString()).toMatchSnapshot();
        });

        it('should pass extra params to includer', async () => {
            expect.assertions(2);

            const {run, toc} = setupService({});
            const content = dedent`
                items:
                  - name: Common item
                  - include:
                      path: _includes/core
                      mode: link
                      includers:
                        - name: expected
                          field: value
            `;
            const files = {};

            mockData(run, content, {}, files, []);

            getHooks(toc)
                .Includer.for('expected')
                .tap('Tests', (toc, options) => {
                    expect(options).toMatchObject({
                        path: '_includes/core/toc.yaml',
                        field: 'value',
                    });

                    return {
                        ...toc,
                        stage: 'test',
                    };
                });

            await toc.init(['toc.yaml'] as NormalizedPath[]);

            const vfile = await toc.dump('toc.yaml' as NormalizedPath);

            expect(vfile.toString()).toMatchSnapshot();
        });

        it('should merge includer toc to parent', async () => {
            const {run, toc} = setupService({});
            const content = dedent`
                items:
                  - name: Common item
                  - include:
                      path: _includes/core
                      mode: link
                      includers:
                        - name: expected
                          field: value
            `;
            const files = {};

            mockData(run, content, {}, files, []);

            getHooks(toc)
                .Includer.for('expected')
                .tap('Tests', (toc) => {
                    return {
                        ...toc,
                        stage: 'test',
                        items: [{name: 'Includer item 1'}],
                    } as RawToc;
                });

            await toc.init(['toc.yaml'] as NormalizedPath[]);

            const vfile = await toc.dump('toc.yaml' as NormalizedPath);

            expect(vfile.toString()).toMatchSnapshot();
        });
    });

    describe('navigation header items filtering', () => {
        it.each([
            {extra: '', expected: undefined},
            {extra: 'logo: {url: ./}', expected: {logo: {url: './'}}},
            {extra: 'footer: {copyright: Docs}', expected: {footer: {copyright: 'Docs'}}},
        ])(
            'keeps only applicable navigation after filtering both sides ($extra)',
            async ({extra, expected}) => {
                const {run, toc} = setupService();
                const content = dedent`
                    title: Test
                    navigation:
                      ${extra}
                      header:
                        leftItems:
                          - type: link
                            text: Private
                            url: ./private.md
                            when: stage == 'private'
                        rightItems:
                          - type: controls
                            when: false
                `;
                mockData(run, content, {stage: 'public'}, {}, []);
                const path = normalizePath('toc.yaml');
                await toc.init([path]);

                const {data} = await toc.dump(path);
                if (expected) {
                    expect(data.navigation).toMatchObject(expected);
                } else {
                    expect(data.navigation).toBeUndefined();
                }
            },
        );

        it(
            'should filter navigation header leftItems by when condition',
            test(
                dedent`
                    title: Test
                    navigation:
                      header:
                        leftItems:
                          - text: Always visible
                            type: link
                            url: ./index.md
                          - text: Visible when true
                            type: link
                            url: ./page1.md
                            when: stage == 'test'
                          - text: Hidden when false
                            type: link
                            url: ./page2.md
                            when: stage == 'dev'
                `,
                {},
                {stage: 'test'},
            ),
        );

        it(
            'should filter navigation header rightItems by when condition',
            test(
                dedent`
                    title: Test
                    navigation:
                      header:
                        rightItems:
                          - type: controls
                          - text: Hidden control
                            type: link
                            url: ./hidden.md
                            when: false
                `,
                {},
                {},
            ),
        );

        it(
            'should filter both leftItems and rightItems',
            test(
                dedent`
                    title: Test
                    navigation:
                      logo:
                        url: ./
                      header:
                        leftItems:
                          - text: Visible
                            type: link
                            url: ./visible.md
                          - text: Hidden
                            type: link
                            url: ./hidden.md
                            when: var1 > 10
                        rightItems:
                          - type: controls
                          - text: Visible
                            type: link
                            url: ./visible2.md
                            when: var1 == 5
                `,
                {},
                {var1: 5},
            ),
        );

        it(
            'should not filter navigation when conditions feature is disabled',
            test(
                dedent`
                    title: Test
                    navigation:
                      header:
                        leftItems:
                          - text: Should remain
                            type: link
                            url: ./page.md
                            when: false
                `,
                {template: {features: {conditions: false}}},
                {},
            ),
        );

        it(
            'should handle navigation without header',
            test(
                dedent`
                    title: Test
                    navigation:
                      logo:
                        url: ./
                `,
                {},
                {},
            ),
        );

        it(
            'should interpolate text in leftItems',
            test(
                dedent`
                    title: Test
                    navigation:
                      header:
                        leftItems:
                          - text: Hello {{name}}
                            type: link
                            url: ./index.md
                `,
                {},
                {name: 'World'},
            ),
        );

        it(
            'should interpolate text in rightItems',
            test(
                dedent`
                    title: Test
                    navigation:
                      header:
                        rightItems:
                          - text: Welcome {{user}}
                            type: link
                            url: ./profile.md
                `,
                {},
                {user: 'Admin'},
            ),
        );

        it(
            'should interpolate url in navigation items',
            test(
                dedent`
                    title: Test
                    navigation:
                      header:
                        leftItems:
                          - text: Page
                            type: link
                            url: ./{{page}}.md
                `,
                {},
                {page: 'index'},
            ),
        );

        it(
            'should not interpolate navigation items when substitutions is disabled',
            test(
                dedent`
                    title: Test
                    navigation:
                      header:
                        leftItems:
                          - text: Hello {{name}}
                            type: link
                            url: ./index.md
                `,
                {template: {features: {substitutions: false}}},
                {name: 'World'},
            ),
        );

        it(
            'should interpolate both text and url in navigation items',
            test(
                dedent`
                    title: Test
                    navigation:
                      header:
                        leftItems:
                          - text: Go to {{page_name}}
                            type: link
                            url: ./{{page_path}}.md
                        rightItems:
                          - text: User {{user}}
                            type: link
                            url: ./{{user_path}}.md
                `,
                {},
                {page_name: 'Home', page_path: 'index', user: 'Admin', user_path: 'profile'},
            ),
        );

        it(
            'should interpolate urlTitle and icon in navigation items',
            test(
                dedent`
                    title: Test
                    navigation:
                      header:
                        leftItems:
                          - text: Button
                            type: button
                            url: ./index.md
                            urlTitle: Go to {{page_title}}
                            icon: https://example.com/{{icon_name}}.svg
                `,
                {},
                {page_title: 'Home Page', icon_name: 'home'},
            ),
        );

        it(
            'should interpolate nested items in dropdown',
            test(
                dedent`
                    title: Test
                    navigation:
                      header:
                        leftItems:
                          - text: Menu
                            type: dropdown
                            items:
                              - text: Option {{option_num}}
                                type: link
                                url: ./{{option_path}}.md
                `,
                {},
                {option_num: '1', option_path: 'option1'},
            ),
        );

        it(
            'should interpolate type field in navigation items',
            test(
                dedent`
                    title: Test
                    navigation:
                      header:
                        leftItems:
                          - text: Dynamic
                            type: "{{item_type}}"
                            url: ./index.md
                `,
                {},
                {item_type: 'link'},
            ),
        );

        it(
            'should interpolate strings in arrays',
            test(
                dedent`
                    title: Test
                    navigation:
                      customTags:
                        - "{{tag1}}"
                        - "{{tag2}}"
                        - static
                `,
                {},
                {tag1: 'first', tag2: 'second'},
            ),
        );
    });

    describe('navigation footer pass-through', () => {
        it(
            'should preserve footer config in navigation',
            test(
                dedent`
                    title: Test
                    navigation:
                      footer:
                        withDivider: true
                        moreButtonTitle: Show more
                        copyright: Copyright 2025
                        menuItems:
                          - text: About
                            url: https://example.com/about
                          - text: GitHub
                            url: https://github.com/example
                            target: _blank
                `,
                {},
                {},
            ),
        );

        it(
            'should preserve footer alongside header',
            test(
                dedent`
                    title: Test
                    navigation:
                      logo:
                        url: ./
                      header:
                        leftItems:
                          - text: Docs
                            type: link
                            url: ./docs.md
                        rightItems:
                          - type: controls
                      footer:
                        withDivider: true
                        copyright: My Company
                        menuItems:
                          - text: Terms
                            url: https://example.com/terms
                `,
                {},
                {},
            ),
        );

        it(
            'should preserve footer with view clear',
            test(
                dedent`
                    title: Test
                    navigation:
                      footer:
                        view: clear
                        copyright: 2025 My Service
                `,
                {},
                {},
            ),
        );
    });

    describe('label', () => {
        it(
            'should handle string label',
            test(dedent`
                title: Test
                label: Preview
            `),
        );

        it(
            'should handle TocLabel object',
            test(dedent`
                title: Test
                label:
                  title: Preview
                  description: This service is in preview
                  theme: info
            `),
        );

        it(
            'should handle TocLabel object with when condition (accepted)',
            test(
                dedent`
                    title: Test
                    label:
                      title: KZ
                      description: Available in Kazakhstan
                      theme: info
                      when: region == "kz"
                `,
                {},
                {region: 'kz'},
            ),
        );

        it(
            'should handle TocLabel object with when condition (declined)',
            test(
                dedent`
                    title: Test
                    label:
                      title: KZ
                      description: Available in Kazakhstan
                      theme: info
                      when: region == "kz"
                `,
                {},
                {region: 'ru'},
            ),
        );

        it(
            'should handle TocLabel array with when filter',
            test(
                dedent`
                    title: Test
                    label:
                      - title: RU
                        description: Available in Russia
                        theme: normal
                        when: region == "ru"
                      - title: KZ
                        description: Available in Kazakhstan
                        theme: info
                        when: region == "kz"
                `,
                {},
                {region: 'kz'},
            ),
        );

        it(
            'should handle old TextFilter array format for label',
            test(
                dedent`
                    title: Test
                    label:
                      - text: Label A
                        when: var == "A"
                      - text: Label B
                        when: var == "B"
                `,
                {},
                {var: 'B'},
            ),
        );

        it(
            'should interpolate liquid vars in TocLabel title and description',
            test(
                dedent`
                    title: Test
                    label:
                      title: "{{label_title}}"
                      description: "Service is {{label_status}}"
                      theme: warning
                `,
                {},
                {label_title: 'Preview', label_status: 'in preview'},
            ),
        );

        it(
            'should handle TocLabel without optional fields',
            test(dedent`
                title: Test
                label:
                  title: Beta
            `),
        );
    });

    describe('object validation', () => {
        it('should not throw error when toc item name is [object Object] but log it', async () => {
            const content = dedent`
                items:
                  - name: {{some_var}}
                    href: page.md
            `;

            // Проверяем, что метод не выбрасывает исключение, а возвращает undefined
            const {run, toc} = setupService({});
            const files = {'toc.yaml': content};
            mockData(run, '', {}, files, []);

            const result = await toc.init(['toc.yaml'] as NormalizedPath[]);
            // При наличии ошибок в файле toc, метод init должен вернуть пустой массив
            expect(result).toMatchSnapshot();
        });

        it('should not throw error when toc item items is [object Object] but log it', async () => {
            const content = dedent`
                items:
                  - name: Parent
                    items: {{some_var}}
            `;

            // Проверяем, что метод не выбрасывает исключение, а возвращает undefined
            const {run, toc} = setupService({});
            const files = {'toc.yaml': content};
            mockData(run, '', {}, files, []);

            const result = await toc.init(['toc.yaml'] as NormalizedPath[]);
            // При наличии ошибок в файле toc, метод init должен вернуть пустой массив
            expect(result).toMatchSnapshot();
        });

        it('should not throw error when nested toc item has [object Object] values but log it', async () => {
            const content = dedent`
                items:
                  - name: Parent
                    items:
                      - name: {{some_var}}
                        href: page.md
            `;

            // Проверяем, что метод не выбрасывает исключение, а возвращает undefined
            const {run, toc} = setupService({});
            const files = {'toc.yaml': content};
            mockData(run, '', {}, files, []);

            const result = await toc.init(['toc.yaml'] as NormalizedPath[]);
            // При наличии ошибок в файле toc, метод init должен вернуть пустой массив
            expect(result).toMatchSnapshot();
        });

        it('should not throw error when other toc item property is [object Object]', async () => {
            const content = dedent`
                items:
                  - name: Valid Name
                    custom: {{some_var}}
                    href: page.md
            `;

            await expect(test(content)()).resolves.not.toThrow();
        });

        it('should not throw error when toc items are valid', async () => {
            const content = dedent`
                items:
                  - name: Valid Item
                    href: page.md
                  - name: Parent
                    items:
                      - name: Valid Child
                        href: child.md
            `;

            await expect(test(content)()).resolves.not.toThrow();
        });
    });

    describe('toc format validation', () => {
        it('should log and throw for root array toc format', async () => {
            const content = dedent`
                - name: Broken root array
                  href: page.md
            `;
            const {run, toc} = setupService({});
            const loggerError = vi.spyOn(run.logger, 'error');

            mockData(run, content, {}, {}, []);

            await expect(toc.init(['toc.yaml'] as NormalizedPath[])).rejects.toMatchObject({
                message:
                    'Invalid TOC format in toc.yaml: root value must be an object, got array. Wrap items into an object with the items field.',
                logged: true,
            });
            expect(loggerError).toHaveBeenCalledWith(
                'Invalid TOC format in toc.yaml: root value must be an object, got array. Wrap items into an object with the items field.',
            );
        });

        it('should log and throw for non-object toc format', async () => {
            const content = 'true';
            const {run, toc} = setupService({});
            const loggerError = vi.spyOn(run.logger, 'error');

            mockData(run, content, {}, {}, []);

            await expect(toc.init(['toc.yaml'] as NormalizedPath[])).rejects.toMatchObject({
                message:
                    'Invalid TOC format in toc.yaml: root value must be an object, got boolean.',
                logged: true,
            });
            expect(loggerError).toHaveBeenCalledWith(
                'Invalid TOC format in toc.yaml: root value must be an object, got boolean.',
            );
        });

        it('should log and throw for invalid toc entry href', async () => {
            const {run, toc} = setupService({});
            const loggerError = vi.spyOn(run.logger, 'error');
            const content = {
                path: 'toc.yaml' as NormalizedPath,
                href: false,
            };
            await expect(
                toc.pushAdditionalEntries('toc.yaml' as NormalizedPath, content as never),
            ).rejects.toMatchObject({
                message:
                    'Invalid TOC entry href in toc.yaml: expected non-empty string, got false for item <unnamed>',
                logged: true,
            });
            expect(loggerError).toHaveBeenCalledWith(
                'Invalid TOC entry href in toc.yaml: expected non-empty string, got false for item <unnamed>',
            );
        });
    });

    describe('skipped tocs handling', () => {
        it('should not include skipped tocs in tocs getter', async () => {
            const {run, toc} = setupService({ignoreStage: ['skip']});

            // Mock valid toc file
            when(run.read).calledWith(
                normalizePath(join(run.input, './valid-toc.yaml')) as AbsolutePath,
            ).thenResolve(dedent`
                    title: Valid TOC
                    items:
                      - name: Item 1
                        href: page1.md
                `);

            // Mock skipped toc file
            when(run.read).calledWith(
                normalizePath(join(run.input, './skipped-toc.yaml')) as AbsolutePath,
            ).thenResolve(dedent`
                    title: Skipped TOC
                    stage: skip
                    items:
                      - name: Item 2
                        href: page2.md
                `);

            when(run.vars.for)
                .calledWith('valid-toc.yaml' as NormalizedPath)
                .thenReturn({});

            when(run.vars.for)
                .calledWith('skipped-toc.yaml' as NormalizedPath)
                .thenReturn({});

            // Initialize both files
            const result = await toc.init([
                'valid-toc.yaml',
                'skipped-toc.yaml',
            ] as NormalizedPath[]);

            // Check that only valid toc is returned
            expect(result).toHaveLength(1);
            expect(result[0].title).toBe('Valid TOC');

            // Check that tocs getter doesn't contain undefined
            const allTocs = toc.tocs;
            expect(allTocs.every((t) => t !== undefined)).toBe(true);
            expect(allTocs).toHaveLength(1);
        });

        it('should handle case when toc data is undefined', async () => {
            const {run, toc} = setupService({ignoreStage: ['skip']});

            // Mock skipped toc file
            when(run.read).calledWith(
                normalizePath(join(run.input, './skipped-toc.yaml')) as AbsolutePath,
            ).thenResolve(dedent`
                    title: Skipped TOC
                    stage: skip
                `);

            when(run.vars.for)
                .calledWith('skipped-toc.yaml' as NormalizedPath)
                .thenReturn({});

            // Initialize skipped file
            const result = await toc.init(['skipped-toc.yaml'] as NormalizedPath[]);

            // Should return empty array
            expect(result).toHaveLength(0);

            // tocs getter should also return empty array
            const allTocs = toc.tocs;
            expect(allTocs).toHaveLength(0);
        });

        it('should handle isToc method correctly for skipped files', async () => {
            const {run, toc} = setupService({ignoreStage: ['skip']});

            // Mock skipped toc file
            when(run.read).calledWith(
                normalizePath(join(run.input, './skipped-toc.yaml')) as AbsolutePath,
            ).thenResolve(dedent`
                    title: Skipped TOC
                    stage: skip
                `);

            when(run.vars.for)
                .calledWith('skipped-toc.yaml' as NormalizedPath)
                .thenReturn({});

            // Initialize skipped file
            await toc.init(['skipped-toc.yaml'] as NormalizedPath[]);

            // isToc should return falsy for skipped files with undefined data
            expect(toc.isToc('skipped-toc.yaml' as NormalizedPath)).toBeFalsy();
        });

        it('should return a boolean while a TOC is loading', () => {
            const {toc} = setupService();
            const path = 'toc.yaml' as NormalizedPath;

            toc.relations.addNode(path, {type: 'toc', data: Promise.resolve(undefined)});

            expect(toc.isToc(path)).toBe(true);
        });
    });
});

describe('entries filtering logic', () => {
    it('should collect entries without traversing TOC dependencies', () => {
        const {toc} = setupService();
        const root = normalizePath('toc.yaml');
        const nested = normalizePath('nested/toc.yaml');

        toc.relations.addNode(root, {type: 'toc', data: {path: root, id: 'root'}});
        toc.relations.addNode(nested, {type: 'toc', data: {path: nested, id: 'nested'}});
        toc.relations.addDependency(root, nested);

        const pages = Array.from({length: 30}, (_, index) => {
            return normalizePath(`nested/page${index}.md`);
        });

        for (const page of pages) {
            toc.relations.addNode(page, {type: 'entry', data: undefined});
            toc.relations.addDependency(nested, page);
        }

        const dependencies = vi.spyOn(toc.relations, 'dependenciesOf');

        try {
            expect(toc.entries).toEqual(pages);

            const traversedNodes = dependencies.mock.results.reduce((total, result) => {
                return total + (result.value as string[]).length;
            }, 0);

            expect(traversedNodes).toBe(0);
        } finally {
            dependencies.mockRestore();
        }
    });

    it('should exclude entries owned only by sources when TOCs are present', () => {
        const {toc} = setupService();
        const root = normalizePath('toc.yaml');
        const source = normalizePath('included/toc.yaml');
        const page = normalizePath('page.md');
        const sourcePage = normalizePath('source-page.md');
        const orphan = normalizePath('orphan.md');

        toc.relations.addNode(root, {type: 'toc', data: {path: root, id: 'root'}});
        toc.relations.addNode(source, {type: 'source', data: undefined});

        for (const entry of [page, sourcePage, orphan]) {
            toc.relations.addNode(entry, {type: 'entry', data: undefined});
        }

        toc.relations.addDependency(root, page);
        toc.relations.addDependency(source, sourcePage);

        expect(toc.entries).toEqual([page]);
    });

    it('should reflect graph changes between entries reads', () => {
        const {toc} = setupService();
        const root = normalizePath('toc.yaml');
        const first = normalizePath('first.md');
        const second = normalizePath('second.md');

        toc.relations.addNode(root, {type: 'toc', data: {path: root, id: 'root'}});
        toc.relations.addNode(first, {type: 'entry', data: undefined});
        toc.relations.addDependency(root, first);

        expect(toc.entries).toEqual([first]);

        toc.relations.addNode(second, {type: 'entry', data: undefined});
        toc.relations.addDependency(root, second);

        expect(toc.entries).toEqual([first, second]);

        toc.relations.removeDependency(root, first);

        expect(toc.entries).toEqual([second]);

        toc.relations.removeNode(root);

        expect(toc.entries).toEqual([first, second]);
    });

    it('should preserve shared entry order through cyclic TOC references', () => {
        const {toc} = setupService();
        const root = normalizePath('toc.yaml');
        const nested = normalizePath('nested/toc.yaml');
        const deeper = normalizePath('nested/deeper/toc.yaml');
        const shared = normalizePath('shared.md');
        const last = normalizePath('last.md');
        const orphan = normalizePath('orphan.md');

        for (const path of [root, nested, deeper]) {
            toc.relations.addNode(path, {type: 'toc', data: {path, id: path}});
        }

        for (const path of [shared, last, orphan]) {
            toc.relations.addNode(path, {type: 'entry', data: undefined});
        }

        toc.relations.addDependency(root, nested);
        toc.relations.addDependency(nested, deeper);
        toc.relations.addDependency(deeper, nested);
        toc.relations.addDependency(nested, shared);
        toc.relations.addDependency(deeper, shared);
        toc.relations.addDependency(deeper, last);

        expect(toc.entries).toEqual([shared, last]);
    });

    it('should include entries from root TOC files', async () => {
        const {run, toc} = setupService({});

        // Mock root TOC file
        when(run.read).calledWith(normalizePath(join(run.input, './toc.yaml')) as AbsolutePath)
            .thenResolve(dedent`
                title: Root TOC
                items:
                  - name: Root Item 1
                    href: page1.md
                  - name: Root Item 2
                    href: page2.md
            `);

        when(run.vars.for)
            .calledWith('toc.yaml' as NormalizedPath)
            .thenReturn({});

        await toc.init(['toc.yaml'] as NormalizedPath[]);

        const entries = toc.entries;
        expect(entries).toHaveLength(2);
        expect(entries).toContain('page1.md' as NormalizedPath);
        expect(entries).toContain('page2.md' as NormalizedPath);
    });

    it('should include entries from referenced TOC files', async () => {
        const {run, toc} = setupService({});

        // Mock root TOC that includes another TOC
        when(run.read).calledWith(normalizePath(join(run.input, './toc.yaml')) as AbsolutePath)
            .thenResolve(dedent`
                title: Root TOC
                items:
                  - name: Root Item
                    href: root-page.md
                  - include:
                      path: sub/toc.yaml
                      mode: link
            `);

        // Mock included TOC file
        when(run.read).calledWith(normalizePath(join(run.input, './sub/toc.yaml')) as AbsolutePath)
            .thenResolve(dedent`
                title: Sub TOC
                items:
                  - name: Sub Item 1
                    href: sub-page1.md
                  - name: Sub Item 2
                    href: sub-page2.md
            `);

        when(run.vars.for)
            .calledWith('toc.yaml' as NormalizedPath)
            .thenReturn({});

        when(run.vars.for)
            .calledWith('sub/toc.yaml' as NormalizedPath)
            .thenReturn({});

        await toc.init(['toc.yaml'] as NormalizedPath[]);

        const entries = toc.entries;
        // Should include entries from both root and referenced TOC
        expect(entries).toHaveLength(3);
        expect(entries).toContain('root-page.md' as NormalizedPath);
        expect(entries).toContain('sub/sub-page1.md' as NormalizedPath);
        expect(entries).toContain('sub/sub-page2.md' as NormalizedPath);
    });

    it('should include entries from independently initialized nested TOC files', async () => {
        const {run, toc} = setupService({});

        // Mock multiple TOC files at different nesting levels
        when(run.read).calledWith(normalizePath(join(run.input, './toc.yaml')) as AbsolutePath)
            .thenResolve(dedent`
                title: Root TOC
                items:
                  - name: Root Item
                    href: root-page.md
            `);

        // Mock unreferenced nested TOC file (not included by any other TOC)
        when(run.read).calledWith(
            normalizePath(join(run.input, './sub/unreferenced/toc.yaml')) as AbsolutePath,
        ).thenResolve(dedent`
                title: Unreferenced TOC
                items:
                  - name: Unreferenced Item
                    href: unreferenced-page.md
            `);

        when(run.vars.for)
            .calledWith('toc.yaml' as NormalizedPath)
            .thenReturn({});

        when(run.vars.for)
            .calledWith('sub/unreferenced/toc.yaml' as NormalizedPath)
            .thenReturn({});

        // Initialize both TOC files
        await toc.init(['toc.yaml', 'sub/unreferenced/toc.yaml'] as NormalizedPath[]);

        const entries = toc.entries;

        // Both initialized TOCs own their pages, even without an include between them.
        expect(entries).toHaveLength(2);
        expect(entries).toContain('root-page.md' as NormalizedPath);
        expect(entries).toContain('sub/unreferenced/unreferenced-page.md' as NormalizedPath);
    });

    it('should handle deeply nested referenced TOC files', async () => {
        const {run, toc} = setupService({});

        // Mock root TOC that includes a TOC which includes another TOC
        when(run.read).calledWith(normalizePath(join(run.input, './toc.yaml')) as AbsolutePath)
            .thenResolve(dedent`
                title: Root TOC
                items:
                  - include:
                      path: level1/toc.yaml
                      mode: link
            `);

        when(run.read).calledWith(
            normalizePath(join(run.input, './level1/toc.yaml')) as AbsolutePath,
        ).thenResolve(dedent`
                title: Level 1 TOC
                items:
                  - name: Level 1 Item
                    href: level1-page.md
                  - include:
                      path: level2/toc.yaml
                      mode: link
            `);

        when(run.read).calledWith(
            normalizePath(join(run.input, './level1/level2/toc.yaml')) as AbsolutePath,
        ).thenResolve(dedent`
                title: Level 2 TOC
                items:
                  - name: Level 2 Item
                    href: level2-page.md
            `);

        when(run.vars.for)
            .calledWith('toc.yaml' as NormalizedPath)
            .thenReturn({});

        when(run.vars.for)
            .calledWith('level1/toc.yaml' as NormalizedPath)
            .thenReturn({});

        when(run.vars.for)
            .calledWith('level1/level2/toc.yaml' as NormalizedPath)
            .thenReturn({});

        await toc.init(['toc.yaml'] as NormalizedPath[]);

        const entries = toc.entries;
        // Should include entries from all referenced TOC files
        expect(entries).toHaveLength(2);
        expect(entries).toContain('level1/level1-page.md' as NormalizedPath);
        expect(entries).toContain('level1/level2/level2-page.md' as NormalizedPath);
    });

    it('should handle case with no TOC files', async () => {
        const {run, toc} = setupService({});

        // Mock a regular file (not a TOC)
        when(run.read)
            .calledWith(normalizePath(join(run.input, './regular-file.md')) as AbsolutePath)
            .thenResolve('');

        when(run.vars.for)
            .calledWith('regular-file.md' as NormalizedPath)
            .thenReturn({});

        // Initialize with non-TOC file
        await toc.init(['regular-file.md'] as NormalizedPath[]);

        const entries = toc.entries;
        // Should return empty array when no TOC files are present
        expect(entries).toHaveLength(0);
    });
});

describe('include dependency handling', () => {
    it('should not create dependency for include operations', async () => {
        const {run, toc} = setupService({});

        // Mock TOC with include
        when(run.read).calledWith(normalizePath(join(run.input, './toc.yaml')) as AbsolutePath)
            .thenResolve(dedent`
                items:
                  - include:
                      path: included/toc.yaml
                      mode: link
            `);

        // Mock included TOC file
        when(run.read).calledWith(
            normalizePath(join(run.input, './included/toc.yaml')) as AbsolutePath,
        ).thenResolve(dedent`
                items:
                  - name: Included Item
                    href: included-page.md
            `);

        when(run.vars.for)
            .calledWith('toc.yaml' as NormalizedPath)
            .thenReturn({});

        when(run.vars.for)
            .calledWith('included/toc.yaml' as NormalizedPath)
            .thenReturn({});

        await toc.init(['toc.yaml'] as NormalizedPath[]);

        // Verify that the included TOC file is not considered "referenced"
        // (no dependency from include.from to the included file)
        const includedTocPath = 'included/toc.yaml' as NormalizedPath;
        const dependencies = toc.relations.dependenciesOf(includedTocPath);

        // The included TOC should not have any dependencies pointing to it
        // (since we commented out the dependency creation in the patch)
        expect(dependencies).toHaveLength(0);
    });

    it('should still create dependencies for regular entries', async () => {
        const {run, toc} = setupService({});

        // Mock TOC with regular entries
        when(run.read).calledWith(normalizePath(join(run.input, './toc.yaml')) as AbsolutePath)
            .thenResolve(dedent`
                items:
                  - name: Regular Item
                    href: regular-page.md
            `);

        when(run.vars.for)
            .calledWith('toc.yaml' as NormalizedPath)
            .thenReturn({});

        await toc.init(['toc.yaml'] as NormalizedPath[]);

        // Verify that regular entries still have dependencies from their TOC
        const entryPath = 'regular-page.md' as NormalizedPath;
        const dependants = toc.relations.dependantsOf(entryPath);

        // The entry should be referenced by the TOC file
        expect(dependants).toHaveLength(1);
        expect(dependants[0]).toBe('toc.yaml' as NormalizedPath);
    });
});

describe('pdfDebug entries', () => {
    it('should include endPages as entries when pdfDebug is true', async () => {
        const {run} = setupService({});
        const toc = new TocService(run, {pdfDebug: true});

        when(run.read).calledWith(normalizePath(join(run.input, './toc.yaml')) as AbsolutePath)
            .thenResolve(dedent`
                pdf:
                  endPages:
                    - end-page1.md
                    - end-page2.md
                items:
                  - name: Item
                    href: page.md
            `);

        when(run.vars.for)
            .calledWith('toc.yaml' as NormalizedPath)
            .thenReturn({});

        await toc.init(['toc.yaml'] as NormalizedPath[]);

        const entries = toc.entries;
        expect(entries).toContain('end-page1.md' as NormalizedPath);
        expect(entries).toContain('end-page2.md' as NormalizedPath);
    });

    it('should not include endPages as entries when pdfDebug is false', async () => {
        const {run, toc} = setupService({});

        when(run.read).calledWith(normalizePath(join(run.input, './toc.yaml')) as AbsolutePath)
            .thenResolve(dedent`
                pdf:
                  endPages:
                    - end-page1.md
                items:
                  - name: Item
                    href: page.md
            `);

        when(run.vars.for)
            .calledWith('toc.yaml' as NormalizedPath)
            .thenReturn({});

        await toc.init(['toc.yaml'] as NormalizedPath[]);

        expect(toc.entries).not.toContain('end-page1.md' as NormalizedPath);
    });

    it('should include startPages as entries when pdfDebug is true', async () => {
        const {run} = setupService({});
        const toc = new TocService(run, {pdfDebug: true});

        when(run.read).calledWith(normalizePath(join(run.input, './toc.yaml')) as AbsolutePath)
            .thenResolve(dedent`
                pdf:
                  startPages:
                    - start-page1.md
                items:
                  - name: Item
                    href: page.md
            `);

        when(run.vars.for)
            .calledWith('toc.yaml' as NormalizedPath)
            .thenReturn({});

        await toc.init(['toc.yaml'] as NormalizedPath[]);

        expect(toc.entries).toContain('start-page1.md' as NormalizedPath);
    });
});
