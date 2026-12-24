import type * as Liquid from '@diplodoc/liquid';
import type {Mock} from 'vitest';
import type {AssetInfo, Collect} from './types';
import type {LoaderContext} from './loader';
import type * as CoreUtils from '~/core/utils';

import {describe, expect, it, vi} from 'vitest';
import {dedent} from 'ts-dedent';
import {SourceMap, extractFrontMatter} from '@diplodoc/liquid';

import {Logger} from '~/core/logger';

import {inspectMarkdown, loader} from './loader';
import {createLatexPlugin} from './extension-plugins';
import {extractIncludedBlocks} from './included';
import {resolveNoTranslate} from './loader/resolve-no-translate';

vi.mock('~/core/logger');
vi.mock('@diplodoc/liquid', async (importOriginal) => {
    const actual = await importOriginal<typeof Liquid>();
    return {...actual, extractFrontMatter: vi.fn(actual.extractFrontMatter)};
});
vi.mock('~/core/utils', async (importOriginal) => {
    const actual = (await importOriginal()) as typeof CoreUtils;
    return {
        ...actual,
        fs: {
            ...actual.fs,
            statSync: vi.fn(() => ({size: 1024})),
        },
    };
});

function bucket() {
    let _value: unknown;

    return {
        get: vi.fn(() => _value),
        set: vi.fn((value) => {
            _value = value;
        }),
    };
}

function loaderContext(
    raw: string,
    {
        vars = {},
        options = {},
        settings = {},
        collects = [] as Collect[],
    }: DeepPartial<LoaderContext> = {},
) {
    return {
        path: 'file.md' as NormalizedPath,
        vars,
        logger: new Logger(),
        emitFile: vi.fn(),
        readFile: vi.fn(),
        fullPath: (path: RelativePath) => path,
        input: '/' as AbsolutePath,
        api: {
            deps: bucket(),
            codeSources: bucket(),
            assets: bucket(),
            meta: bucket(),
            info: bucket(),
            headings: bucket(),
            comments: bucket(),
            sourcemap: bucket(),
        },
        collects: collects as Collect[],
        sourcemap: new SourceMap(raw),
        settings,
        options: {
            disableLiquid: false,
            mergeContentParts: true,
            ...options,
        },
        mode: 'build',
    } as LoaderContext;
}

describe('Markdown loader', () => {
    it('indexes SVG assets relative to their embedded colon-chain source', () => {
        const content = [
            '{% included (_includes/outer.md:deep/button.md) %}',
            '![Plus](../../_assets/plus.svg)',
            '{% endincluded %}',
        ].join('\n');
        const {files} = extractIncludedBlocks(content, 'ru/page.md' as NormalizedPath);
        const [path, body] = Object.entries(files)[0];
        const context = loaderContext(body, {options: {mergeContentParts: false}});
        context.path = path as NormalizedPath;

        const {assets} = inspectMarkdown.call(context, body);

        expect(path).toBe('ru/_includes/deep/button.md');
        expect(assets.map(({path}) => path)).toEqual(['ru/_assets/plus.svg']);
    });

    it('does not inspect SVG examples in embedded code and comments or replay templates', () => {
        const content = [
            '![Real](../_assets/real.svg)',
            '`![Inline](../_assets/missing-inline.svg)`',
            '```md',
            '![Fenced](../_assets/missing-fenced.svg)',
            '```',
            '<!-- ![Comment](../_assets/missing-comment.svg) -->',
            'Literal {{ variable }}.',
        ].join('\n');
        const collect = vi.fn(() => 'Changed by collect');
        const context = loaderContext(content, {
            options: {mergeContentParts: false},
            collects: [collect],
        });
        context.path = '_includes/button.md' as NormalizedPath;

        const {assets} = inspectMarkdown.call(context, content);

        expect(assets.map(({path}) => path)).toEqual(['_assets/real.svg']);
        expect(collect).not.toHaveBeenCalled();
    });

    it('should process simple text', async () => {
        const content = dedent`
            Simple text
        `;
        const context = loaderContext(content);

        const result = await loader.call(context, content);

        expect(result).toEqual(content);
    });

    describe('mangleFrontMatter', () => {
        it.each([true, false])(
            'forwards only likely YAML errors as page info (build: %s)',
            async (build) => {
                const content = '---\ntitle: [broken\n---\nBody';
                const context = loaderContext(content);
                const info = vi.fn();
                if (build) {
                    context.reportPageInfo = info;
                } else {
                    context.logger.info = Object.assign(info, {count: 0});
                }
                vi.mocked(extractFrontMatter).mockImplementationOnce((source, options) => {
                    const {onInvalidFrontMatter} = options as {
                        onInvalidFrontMatter: (line: number) => void;
                    };
                    onInvalidFrontMatter(2);
                    return [{}, source, ''];
                });

                expect(await loader.call(context, content)).toBe(content);
                expect(info).toHaveBeenCalledOnce();
                expect(info).toHaveBeenCalledWith(
                    '[POSSIBLE_INVALID_FRONT_MATTER] file.md:2 — This block looks like YAML front matter but contains a syntax error.',
                );
            },
        );

        it('removes a leading BOM before computing include offsets', async () => {
            const marker = '{% include [part](part.md) %}';
            const body = marker + '\n\nA\uFEFFB';
            const content = '\uFEFF' + body;
            const context = loaderContext(content);

            const result = await loader.call(context, content);

            expect(result).toBe(body);
            expect(context.api.deps.get()[0].location).toEqual([0, marker.length]);
        });

        it('preserves the source BOM for translation without front matter', async () => {
            const content = '\uFEFF# Test';
            const context = loaderContext(content);
            context.mode = 'translate';

            expect(await loader.call(context, content)).toBe(content);
        });

        it('keeps BOM-prefixed front matter out of the Markdown body', async () => {
            const content = '\uFEFF---\nvcsPath: docs/test.md\n---\n# Test';
            const context = loaderContext(content);

            const result = await loader.call(context, content);

            expect(context.api.meta.get()).toEqual({vcsPath: 'docs/test.md'});
            expect(result).toBe('# Test');
        });

        it('should extract frontmatter', async () => {
            const content = dedent`
                ---
                prop: value
                ---
                Simple text
            `;
            const context = loaderContext(content);

            const result = await loader.call(context, content);

            expect(context.api.meta.set).toBeCalledWith({prop: 'value'});
            expect(result).toEqual('Simple text');
        });

        it('should template frontmatter', async () => {
            const content = dedent`
                ---
                prop: {{text}}
                ---
                Simple text
            `;
            const context = loaderContext(content, {
                vars: {text: 'text'},
            });

            const result = await loader.call(context, content);

            expect(context.api.meta.set).toBeCalledWith({prop: 'text'});
            expect(result).toEqual('Simple text');
        });

        it('should error on duplicated key in frontmatter', async () => {
            const content = dedent`
                ---
                title: Test Document
                title: Duplicate Key
                ---
                Simple text
            `;
            const context = loaderContext(content);
            context.logger.error = Object.assign(vi.fn(), {count: 0});

            await loader.call(context, content);

            expect(context.logger.error).toBeCalledWith(
                'file.md: 2: YFM017 / invalid front matter format [Reason: "duplicated mapping key"; Line: 2; Key: "title"]',
            );
        });

        it('should not error on duplicated vcsPath in frontmatter', async () => {
            const content = dedent`
                ---
                title: Test Document
                vcsPath: path/one.md
                vcsPath: path/two.md
                ---
                Simple text
            `;
            const context = loaderContext(content);
            context.logger.error = Object.assign(vi.fn(), {count: 0});

            await loader.call(context, content);

            expect(context.logger.error).not.toBeCalled();
        });

        it('should not template frontmatter if disabled', async () => {
            const content = dedent`
                ---
                prop: {{text}}
                ---
                Simple text
            `;
            const context = loaderContext(content, {
                vars: {text: 'text'},
                options: {disableLiquid: true},
            });

            const result = await loader.call(context, content);

            expect(context.api.meta.set).toBeCalledWith({prop: '{{text}}'});
            expect(result).toEqual('Simple text');
        });
    });

    describe('resolveBlockCodes', () => {
        it.each(['\n', '\r\n'])(
            'isolates fences in embedded sources from page downloads with line ending %j',
            async (newline) => {
                const content = [
                    '[Download](before.txt)',
                    '',
                    '{% included (_includes/cached.md) %}',
                    '~~~md',
                    '[Example](cached.txt)',
                    '{% endincluded %}',
                    '{% included (another.md) %}',
                    'Extra content.',
                    '{% endincluded %}',
                    '',
                    '[Download](after.txt)',
                    '',
                    '~~~md',
                    '[Example](literal.txt)',
                    '~~~',
                    '',
                    '[Download](last.txt)',
                ].join(newline);
                const context = loaderContext(content, {options: {mergeContentParts: false}});

                expect(await loader.call(context, content)).toBe(content);
                const assets = context.api.assets.get();
                expect(assets.map(({path}) => path)).toEqual([
                    'before.txt',
                    'after.txt',
                    'last.txt',
                ]);
                expect(inspectMarkdown.call(context, content).assets).toEqual(assets);
            },
        );

        it('keeps an outer fence open across embedded sources', async () => {
            const content = [
                '~~~md',
                '{% included (part.md) %}',
                '~~~',
                '{% endincluded %}',
                '[Example](literal.txt)',
                '~~~',
                '',
                '![Image](real.svg)',
            ].join('\n');
            const context = loaderContext(content);

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual(['real.svg']);
        });

        it.each([false, true])(
            'ignores links in fenced examples with mergeContentParts=%s',
            async (mergeContentParts) => {
                const content = [
                    '```markdown',
                    '[llms-full.txt](llms-full.txt)',
                    '```',
                    '[Download](guide.txt)',
                    '',
                    '> ~~~md',
                    '> [Example](quoted.txt)',
                    '> ~~~',
                    '',
                    '[Another download](another.txt)',
                ].join('\n');
                const context = loaderContext(content, {options: {mergeContentParts}});

                expect(await loader.call(context, content)).toBe(content);
                const assets = context.api.assets.get();
                expect(assets.map(({path}) => path)).toEqual(['guide.txt', 'another.txt']);
                expect(inspectMarkdown.call(context, content).assets).toEqual(assets);
            },
        );

        it('keeps links in table cells next to a fenced example', async () => {
            const content = [
                '#|',
                '||',
                '[Download](before.txt) |```md',
                '[Example](literal.txt)',
                '``` | [Download](after.txt) ||',
                '|#',
            ].join('\n');
            const context = loaderContext(content, {options: {mergeContentParts: false}});

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual([
                'before.txt',
                'after.txt',
            ]);
        });

        it.each(['\n', '\r\n'])(
            'keeps a table link that repeats the fence opener with line ending %j',
            async (newline) => {
                const content = ['#|', '||~~~md|[Download](real~~~md.txt)||', '|#'].join(newline);
                const context = loaderContext(content, {options: {mergeContentParts: false}});

                expect(await loader.call(context, content)).toBe(content);
                expect(context.api.assets.get().map(({path}) => path)).toEqual(['real~~~md.txt']);
            },
        );

        it.each([
            ['\n', false],
            ['\n', true],
            ['\r\n', true],
        ])(
            'ignores fenced downloads in terms and footnotes with line ending %j, multiline=%s',
            async (newline, multilineTermDefinitions) => {
                const content = [
                    'See [term](*demo) and the footnote.[^example]',
                    '',
                    '[Download](before.txt)',
                    '',
                    '[*demo]: ~~~md',
                    '[Example](literal-term.txt)',
                    '~~~',
                    '',
                    '[^example]: ~~~md',
                    '    [Example](literal-footnote.txt)',
                    '    ~~~',
                    '',
                    '[Download](after.txt)',
                ].join(newline);
                const context = loaderContext(content, {
                    options: {mergeContentParts: false, multilineTermDefinitions},
                });

                expect(await loader.call(context, content)).toBe(content);
                const downloads = context.api.assets
                    .get()
                    .map(({path}) => path)
                    .filter((path) => path?.endsWith('.txt'));
                expect(downloads).toEqual(['before.txt', 'after.txt']);
            },
        );

        it('keeps downloads after a formula containing a tilde sequence', async () => {
            const content = [
                '[Download](before.txt)',
                '',
                '$$',
                '\\text{a',
                '~~~ text',
                'b}',
                '$$',
                '',
                '[Download](after.txt)',
            ].join('\n');
            const context = loaderContext(content, {
                options: {mergeContentParts: false, mathPlugin: createLatexPlugin()},
            });

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual([
                'before.txt',
                'after.txt',
            ]);
        });

        it('keeps a download near a backtick in an inline formula', async () => {
            const content = ['$`$', '[Download](inside.txt)', '`', '', '![Image](real.svg)'].join(
                '\n',
            );
            const context = loaderContext(content, {options: {mathPlugin: createLatexPlugin()}});

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual([
                'inside.txt',
                'real.svg',
            ]);
        });

        it.each([
            ['colored text', '{red}(` )', {}],
            ['video', '@[url](https://example.test/a` foo)', {}],
            ['file', '{% file src="source.txt" name="Ex` ample" %}', {}],
            ['no-translate', ':NO_TRANSLATE[Test]{label="a` b"}', {}],
            ['automatic link', 'https://example.test/a`', {linkify: true}],
            [
                'automatic link with URL authentication',
                'https://reader@example.test/a`',
                {linkify: true},
            ],
            [
                'inline SVG marker',
                '<!-- diplodoc:svg ![Visible ` label](real.svg) --><svg xmlns="http://www.w3.org/2000/svg"></svg>',
                {allowHtml: false},
            ],
        ])('keeps a download after a backtick in %s', async (_title, prefix, options) => {
            const content = [`${prefix} [Download](inside.txt) \``, '', '![Image](real.svg)'].join(
                '\n',
            );
            const context = loaderContext(content, {options});

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toContain('inside.txt');
        });

        it.each([
            ['note title', ':::note [`![Example](literal.svg)`] {type=info}', ['', 'Body', ':::']],
            ['no-translate leaf', '::NO_TRANSLATE[`![Example](literal.svg)`]', []],
        ] as const)('ignores a literal image in a %s', async (_title, opener, body) => {
            const content = [
                '> ' + opener,
                ...body.map((line) => '> ' + line),
                '',
                '![Image](real.svg)',
            ].join('\r\n');
            const context = loaderContext(content);

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual(['real.svg']);
        });

        it('keeps a download after a fenced example when HTML is disabled', async () => {
            const content = [
                '<!--',
                '~~~md',
                '[Example](literal.txt)',
                '-->',
                '~~~',
                '',
                '[Download](after.txt)',
            ].join('\n');
            const context = loaderContext(content, {
                options: {allowHtml: false, mergeContentParts: false},
            });

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual(['after.txt']);
        });

        it.each([
            ':::note {type=info}',
            ':::cut [Title]',
            ':::visibility agent',
            ':::NO_TRANSLATE',
            '::: no_translate',
        ])('keeps table links inside %s and real links after it', async (directive) => {
            const content = [
                directive,
                '#|',
                '||',
                '[Download](before.txt) |```md',
                '[Example](literal.txt)',
                '``` | [Download](after.txt) ||',
                '|#',
                ':::',
                '',
                '[Download](outside.txt)',
            ].join('\n');
            const context = loaderContext(content, {options: {mergeContentParts: false}});

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual([
                'before.txt',
                'after.txt',
                'outside.txt',
            ]);
        });

        it('keeps a table link that shares the last code line', async () => {
            const content = [
                '#|',
                '||',
                '```md',
                '[Example](literal.txt)``` | [Download](after.txt) ||',
                '|#',
            ].join('\n');
            const context = loaderContext(content, {options: {mergeContentParts: false}});

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual(['after.txt']);
        });

        it.each([':::note {type=warning}', ':::NO_TRANSLATE'])(
            'keeps a table link next to indented code inside %s',
            async (directive) => {
                const content = [
                    directive,
                    '#|',
                    '|| [Download](early.txt) | ',
                    '    [Download](inside.txt) | [Example](literal.txt) ||',
                    '|#',
                    ':::',
                    '',
                    '![Image](real.svg)',
                ].join('\n');
                const context = loaderContext(content);

                expect(await loader.call(context, content)).toBe(content);
                expect(context.api.assets.get().map(({path}) => path)).toEqual([
                    'early.txt',
                    'inside.txt',
                    'real.svg',
                ]);
            },
        );

        it('ignores a link in a fence prompt when merging SVG', async () => {
            const content = [
                '```bash prompt="[Example](literal.txt)"',
                'sample',
                '```',
                '',
                '![Image](real.svg)',
            ].join('\n');
            const context = loaderContext(content);

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual(['real.svg']);
        });

        it('ignores a link on the last line of an unclosed fence', async () => {
            const content = ['```md', '` ``` ` [Example](literal.txt)'].join('\n');
            const context = loaderContext(content, {options: {mergeContentParts: false}});

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get()).toEqual([]);
        });

        it('keeps Page Constructor images when a card contains a fenced example', async () => {
            const card = (icon: string) => [
                '::: page-constructor',
                'blocks:',
                '  - type: basic-card',
                '    title: Example',
                '    text: |',
                '      ~~~md',
                '      [Example](literal.txt)',
                '      ~~~',
                `    icon: ${icon}`,
                ':::',
            ];
            const content = [
                ...card('real.svg'),
                '',
                '```markdown',
                ...card('example.svg'),
                '```',
            ].join('\n');
            const context = loaderContext(content, {options: {mergeContentParts: false}});

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual(['real.svg']);
        });

        it('keeps resources in different Page Constructor fields and after the directive', async () => {
            const content = [
                '::: page-constructor',
                'blocks:',
                '  - type: header-block',
                '    title: |',
                '          ~~~md',
                '          [Example](literal.txt)',
                '    description: "[Download](inside.txt)"',
                '  - type: header-block',
                '    title: Example',
                '    description: |',
                '      ```md',
                '      [Example](second-field-literal.txt)',
                '      ```',
                ':::',
                '',
                '[Download](after.txt)',
                '',
                '```md',
                '[Example](later-example.txt)',
                '```',
            ].join('\n');
            const context = loaderContext(content, {options: {mergeContentParts: false}});

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual([
                'inside.txt',
                'after.txt',
            ]);
        });

        it.each(['page-constructor', 'PAGE-CONSTRUCTOR', 'page_constructor'])(
            'keeps real links in a folded %s field',
            async (directive) => {
                const content = [
                    `::: ${directive}`,
                    'blocks:',
                    '  - type: header-block',
                    '    title: Example',
                    '    description: >',
                    '      Ordinary paragraph',
                    '      ~~~md',
                    '      [Download](inside.txt)',
                    ':::',
                ].join('\n');
                const context = loaderContext(content, {options: {mergeContentParts: false}});

                expect(await loader.call(context, content)).toBe(content);
                expect(context.api.assets.get().map(({path}) => path)).toEqual(['inside.txt']);
            },
        );

        it('detects an encoded fence in a PAGE_CONSTRUCTOR field without SVG preprocessing', async () => {
            const content = [
                ':::PAGE_CONSTRUCTOR',
                'blocks:',
                '  - type: basic-card',
                '    title: Example',
                '    text: "\\x7e\\x7e\\x7emd\\n[Example](literal.txt)\\n\\x7e\\x7e\\x7e\\n\\n[Download](inside.txt)"',
                ':::',
            ].join('\n');
            const context = loaderContext(content, {options: {mergeContentParts: false}});

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual(['inside.txt']);
        });

        it.each([
            'text: >\n            Ordinary paragraph\n            ~~~md\n            [Download](inside.txt)',
            'text: "\\x7e\\x7e\\x7emd\\n[Example](literal.txt)\\n\\x7e\\x7e\\x7e\\n\\n[Download](inside.txt)"',
        ])('keeps real links inside a nested Page Constructor field', async (innerText) => {
            const content = [
                ':::: page-constructor',
                'blocks:',
                '  - type: basic-card',
                '    title: Outer',
                '    text: |',
                '      ::: page-constructor',
                '      blocks:',
                '        - type: basic-card',
                '          title: Inner',
                `          ${innerText}`,
                '      :::',
                '',
                '      [Download](outer.txt)',
                '::::',
                '',
                '[Download](after.txt)',
            ].join('\n');
            const context = loaderContext(content, {options: {mergeContentParts: false}});

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual([
                'inside.txt',
                'outer.txt',
                'after.txt',
            ]);
        });

        it.each(['\n', '\r\n'])(
            'ignores fenced links in a Page Constructor inside a term with line ending %j',
            async (newline) => {
                const content = [
                    '![Current](real.svg)',
                    '',
                    '[Download](real.txt)',
                    '',
                    'See [term](*term).',
                    '',
                    '[*term]:',
                    '::: page-constructor',
                    'blocks:',
                    '  - type: basic-card',
                    '    title: Example',
                    '    text: |',
                    '      ~~~md',
                    '      [Example](literal.txt)',
                    '      ~~~',
                    '',
                    '      [Download](inner.txt)',
                    ':::',
                ].join(newline);
                const context = loaderContext(content, {options: {multilineTermDefinitions: true}});

                expect(await loader.call(context, content)).toBe(content);
                const downloads = context.api.assets
                    .get()
                    .map(({path}) => path)
                    .filter((path) => path?.endsWith('.txt'));
                expect(downloads.sort()).toEqual(['inner.txt', 'real.txt']);
            },
        );

        it('ignores indented Page Constructor image fields inside a fenced example', async () => {
            const content = [
                ':::: page-constructor',
                'blocks:',
                '  - type: basic-card',
                '    title: Example',
                '    text: |',
                '      ~~~md',
                '      ::: page-constructor',
                '      blocks:',
                '        - type: basic-card',
                '          title: Example',
                '          icon: literal.svg',
                '      :::',
                '      ~~~',
                '',
                '      [Download](inside.txt)',
                '::::',
                '',
                '![Image](real.svg)',
            ].join('\n');
            const context = loaderContext(content);

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual([
                'inside.txt',
                'real.svg',
            ]);
        });

        it.each([
            [
                'indented code',
                [
                    '    text: |',
                    '      Normal text',
                    '',
                    '          [Example](literal.txt)',
                    '',
                    '      [Download](inside.txt)',
                ],
                'inside.txt',
            ],
            [
                'inline code that repeats the real URL',
                ['    text: "[Download](download`variant`.txt) \\x60variant\\x60"'],
                'download`variant`.txt',
            ],
            [
                'inline code in a heading with closing hashes',
                ['    text: "# [Download](download`variant`.txt) \\x60variant\\x60 ##"'],
                'download`variant`.txt',
            ],
        ])('keeps a download near %s in a Page Constructor field', async (_title, field, file) => {
            const content = [
                '::: page-constructor',
                'blocks:',
                '  - type: basic-card',
                '    title: Example',
                ...field,
                ':::',
                '',
                '![Image](real.svg)',
            ].join('\n');
            const context = loaderContext(content);

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual([file, 'real.svg']);
        });

        it('ignores code in a trimmed glossary term while preserving its download', async () => {
            const content = [
                'See [term](*demo).',
                '',
                '[*demo]:',
                '',
                '<a href="adjacent.txt" data-example="`[Example](literal.txt)`" download>After</a>',
                '',
                '`[Example](literal.txt)`',
                '',
                '    [Example](indented.txt)',
                '',
                '![Image](real.svg)',
            ].join('\n');
            const context = loaderContext(content, {options: {multilineTermDefinitions: true}});

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toContain('adjacent.txt');
            expect(context.api.assets.get().map(({path}) => path)).not.toContain('indented.txt');
        });

        it('ignores inline examples followed by an unmatched backtick run', async () => {
            const content = [
                '`![Example](literal.svg)` ``',
                '',
                '![Image](real.svg)',
                '',
                '[Download](inside.txt)',
            ].join('\n');
            const context = loaderContext(content);

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual([
                'real.svg',
                'inside.txt',
            ]);
        });

        it('ignores a fence preserved by blank lines in a folded Page Constructor field', async () => {
            const content = [
                '::: page-constructor',
                'blocks:',
                '  - type: basic-card',
                '    title: Example',
                '    text: >',
                '      ~~~md',
                '',
                '      [Example](literal.txt)',
                '',
                '      ~~~',
                ':::',
                '',
                '![Image](real.svg)',
            ].join('\n');
            const context = loaderContext(content);

            expect(await loader.call(context, content)).toBe(content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual(['real.svg']);
        });

        it.each([
            ['a fence', '~~~md\\n[Example](literal.txt)\\n~~~'],
            ['an escaped fence', '\\x7e\\x7e\\x7emd\\n[Example](literal.txt)\\n\\x7e\\x7e\\x7e'],
            ['inline code', '`[Example](literal.txt)`'],
        ])(
            'ignores %s while keeping a real link in a quoted Page Constructor field',
            async (_title, example) => {
                const content = [
                    '::: page-constructor',
                    'blocks:',
                    '  - type: basic-card',
                    '    title: Example',
                    '    text:',
                    '',
                    `          "${example}\\n\\n[Download](inside.txt)"`,
                    ':::',
                    '',
                    '![Image](real.svg)',
                ].join('\n');
                const context = loaderContext(content);

                expect(await loader.call(context, content)).toBe(content);
                expect(context.api.assets.get().map(({path}) => path)).toEqual([
                    'inside.txt',
                    'real.svg',
                ]);
            },
        );

        it('should skip assets in fenced code blocks', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png)
                \`\`\`
                ![img](./some2.png)
                \`\`\`
                ![img](./some3.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should detect asset in inline code with text', async () => {
            const content = dedent`
                Simple text with \`![img](./some.png)\` in the middle
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should detect asset in multiline definition list', async () => {
            const content = dedent`
                Term
                :   Definition with 
                
                    ![img](./some.png)
                    and more text
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should skip assets in code blocks inside multiline definition list', async () => {
            const content = dedent`
                Term
                :   Definition with code:
                    \`\`\`
                    ![img](./some.png)
                    \`\`\`
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should skip assets in code blocks with mixed indentation', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png)
                    \`\`\`
                    ![img](./some2.png)
                        ![img](./some3.png)
                    \`\`\`
                ![img](./some4.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should skip assets in code blocks with special characters', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png)
                \`\`\`
                const regex = /[\w]+/g;
                const str = 'Hello {name}!';
                console.log(\`Result: \${str}\`);
                \`\`\`
                ![img](./some2.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should handle empty code blocks', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png)
                \`\`\`
                \`\`\`
                ![img](./some2.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should skip assets in fenced code blocks with tildes', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png)
                ~~~
                ![img](./some2.png)
                ~~~
                ![img](./some3.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should handle code blocks with only whitespace', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png)
                \`\`\`
                    
                     
                \`\`\`
                ![img](./some2.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should skip assets in code blocks inside lists', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png)
                - Item 1
                    \`\`\`
                    ![img](./some2.png)
                    \`\`\`
                - Item 2 
                  ![img](./some3.png)
                ![img](./some4.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should handle adjacent code blocks', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png)
                \`\`\`
                code block 1
                \`\`\`
                \`\`\`
                code block 2
                \`\`\`
                ![img](./some2.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should skip assets in indented code blocks', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png)
                    ![img](./some2.png)
                    ![img](./some3.png)
                ![img](./some4.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should skip assets in inline code with double backticks', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png)
                \`\`![img](./some2.png)\`\`
                ![img](./some3.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should skip assets in code blocks with language specification', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png)
                \`\`\`javascript
                ![img](./some2.png)
                \`\`\`
                ![img](./some3.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should skip assets in inline code', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png)
                \`![img](./some2.png)\`
                ![img](./some3.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should add assets in definition list', async () => {
            const content = dedent`
                Title
                :   Simple text:
                
                    ![img](./some1.png)

                    #|
                    || ![img](./some2.png) | col2

                    ||
                    |#
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should add assets in definition list with note', async () => {
            const content = dedent`
                {% note warning %}
                Text warning. 

                ![img](./some1.png)

                \`\`\`shell
                some text in block
                ![img](./some2.png)
                \`\`\`
                {% endnote %}
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });
    });

    describe('findComments', () => {
        it('should find comment', async () => {
            const content = dedent`
                Simple text

                <!-- commented content -->

                end of text
            `;
            const context = loaderContext(content, {vars: {text: 'text'}});

            await loader.call(context, content);

            expect(context.api.comments.set).toHaveBeenCalledWith([[13, 39]]);
        });
    });

    describe('templateContent', () => {
        it('should template substitutions', async () => {
            const content = dedent`
                Simple {{text}}
            `;
            const context = loaderContext(content, {vars: {text: 'text'}});

            const result = await loader.call(context, content);

            expect(result).toEqual('Simple text');
        });

        it('should not template substitutions if disabled 1', async () => {
            const content = dedent`
                Simple {{text}}
            `;
            const context = loaderContext(content, {
                vars: {text: 'text'},
                options: {disableLiquid: true},
            });

            const result = await loader.call(context, content);

            expect(result).toEqual('Simple {{text}}');
        });

        it('should not template substitutions if disabled 2', async () => {
            const content = dedent`
                Simple {{text}}
            `;
            const context = loaderContext(content, {
                vars: {text: 'text'},
                settings: {substitutions: false},
            });

            const result = await loader.call(context, content);

            expect(result).toEqual('Simple {{text}}');
        });

        it('should template conditions', async () => {
            const content = dedent`
                {% if locale == "ru" %}Simple ru text{% endif %}
                {% if locale == "en" %}Simple en text{% endif %}
                Simple text
            `;
            const context = loaderContext(content, {
                vars: {locale: 'ru'},
            });

            const result = await loader.call(context, content);

            expect(result).toEqual('Simple ru text\nSimple text');
        });

        it('should not template conditions if disabled 1', async () => {
            const content = dedent`
                {% if locale == "ru" %}Simple ru text{% endif %}
                {% if locale == "en" %}Simple en text{% endif %}
                Simple text
            `;
            const context = loaderContext(content, {
                vars: {locale: 'ru'},
                options: {disableLiquid: true},
            });

            const result = await loader.call(context, content);

            expect(result).toEqual(content);
        });

        it('should not template conditions if disabled 2', async () => {
            const content = dedent`
                {% if locale == "ru" %}Simple ru text{% endif %}
                {% if locale == "en" %}Simple en text{% endif %}
                Simple text
            `;
            const context = loaderContext(content, {
                vars: {locale: 'ru'},
                settings: {conditions: false},
            });

            const result = await loader.call(context, content);

            expect(result).toEqual(content);
        });
    });

    describe('resolveDependencies', () => {
        it('should detect dependency', async () => {
            const content = dedent`
                Simple text
                {% include [](./include.md) %}
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect(context.api.deps.set).toBeCalledWith([
                {
                    path: 'include.md',
                    link: './include.md',
                    location: [12, 42],
                    match: '{% include [](./include.md) %}',
                    hash: null,
                    search: null,
                },
            ]);
            expect(result).toEqual(content);
        });

        it('should detect dependencies', async () => {
            const content = dedent`
                Simple text
                {% include [](./include1.md) %}

                {% include [some text (with) braces](./include2.md) %}

                    {% include [](./deep/include.md) %}

                text
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect(context.api.deps.set).toBeCalledWith([
                {
                    path: 'include1.md',
                    link: './include1.md',
                    location: [12, 43],
                    match: '{% include [](./include1.md) %}',
                    hash: null,
                    search: null,
                },
                {
                    path: 'include2.md',
                    link: './include2.md',
                    location: [45, 99],
                    match: '{% include [some text (with) braces](./include2.md) %}',
                    hash: null,
                    search: null,
                },
                {
                    path: 'deep/include.md',
                    link: './deep/include.md',
                    location: [105, 140],
                    match: '{% include [](./deep/include.md) %}',
                    hash: null,
                    search: null,
                },
            ]);
            expect(result).toEqual(content);
        });

        it('should filter commented dependencies', async () => {
            const content = dedent`
                Simple text
                {% include [](./include1.md) %}

                {% include [some text (with) braces](./include2.md) %}

                    <!-- {% include [](./deep/include.md) %} -->

                text
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect(context.api.deps.set).toBeCalledWith([
                {
                    path: 'include1.md',
                    link: './include1.md',
                    location: [12, 43],
                    match: '{% include [](./include1.md) %}',
                    hash: null,
                    search: null,
                },
                {
                    path: 'include2.md',
                    link: './include2.md',
                    location: [45, 99],
                    match: '{% include [some text (with) braces](./include2.md) %}',
                    hash: null,
                    search: null,
                },
            ]);
            expect(result).toEqual(content);
        });

        it('should filter dependencies inside fenced code blocks', async () => {
            const content = dedent`
                Simple text
                {% include [](./include1.md) %}

                {% include [some text (with) braces](./include2.md) %}

                \`\`\`
                {% include [](./deep/include.md) %}
                \`\`\`

                text
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps).toHaveLength(2);
            expect(deps.map((d: {path: string}) => d.path)).toEqual(['include1.md', 'include2.md']);
            expect(result).toEqual(content);
        });

        it('should filter dependencies inside fenced code blocks indented in lists', async () => {
            // Real-world scenario from intranet/idm/internal/concepts/documentation.md:
            // a `{% include %}` shown as a code example inside an ordered list
            // (the fence itself is indented by 4 spaces under `1.`) must NOT
            // be treated as a real dependency.
            const content = dedent`
                Simple text
                {% include [](./include1.md) %}

                1. Step one:

                    \`\`\`plaintext
                    {% include [](./inside-fence.md) %}
                    [*glossary]: text
                    \`\`\`

                {% include [](./include2.md) %}
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual(['include1.md', 'include2.md']);
            expect(result).toEqual(content);
        });

        it('should filter dependencies inside tilde-fenced code blocks', async () => {
            const content = dedent`
                {% include [](./real.md) %}

                ~~~yaml
                {% include [](./fake.md) %}
                ~~~
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual(['real.md']);
            expect(result).toEqual(content);
        });

        it('should keep an include that starts on the line right after a closing fence', async () => {
            // Regression for the "Include skipped in" failure observed on
            // ~50 real metrika pages: an `{% include %}` placed immediately
            // after a closing ``` fence (no blank line in between) used to
            // be dropped because the fence range ended exactly at the
            // start of the include line and `filterRanges` treats touching
            // ranges as overlapping.
            const content = dedent`
                Pre text

                \`\`\`javascript
                <script>console.log(1)</script>
                \`\`\`
                {% include [chat-button](./chat.md) %}

                {% include [next](./next.md) %}
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual(['chat.md', 'next.md']);
            expect(result).toEqual(content);
        });

        it('should keep includes after an unterminated ``` opener with content-like info string', async () => {
            // Regression for metrika `pt/objects/first-party-params.md`:
            // an inline-styled fence written as ` \`\`\`javascript foo({...} ` that is
            // never closed (the line ends with `})\`\`\``, which is NOT a valid
            // CommonMark closer because text precedes the backticks) used to
            // extend a fence range to EOF and silently drop every real
            // `{% include %}` after it.  Now an unterminated opener is
            // discarded and includes after it are preserved.
            const content = dedent`
                # Title

                \`\`\`javascript
                ym(XXX, 'init');
                \`\`\`

                \`\`\`javascript ym(XXX, 'firstPartyParams', {
                    "e-mail": 'a@b.com',
                });\`\`\`

                {% include [chat-button](./chat.md) %}

                {% include [support-button](./support.md) %}

                {% include [footer-links](./footer.md) %}
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual([
                'chat.md',
                'support.md',
                'footer.md',
            ]);
            expect(result).toEqual(content);
        });

        it('should treat a ```` |` line as a valid closer (YFM table cell separator after fence)', async () => {
            // Regression for browser-corporate `ru/policy/cookies-allowed-for-urls.md`:
            // a code fence inside a YFM shorthand cell often ends with the
            // table separator on the same line as the closer (e.g. ` ``` |`).
            // CommonMark forbids non-whitespace content after the closer, so
            // our detector used to refuse to pair this as a closer — and
            // then later (`\`\`\``) line in the next cell was wrongly
            // treated as the closer, swallowing all `{% include %}` between.
            const content = dedent`
                #|
                || **Header** | **Content** ||
                || row1 |
                \`\`\`json
                {"a": 1}
                \`\`\` |
                paragraph

                {% include [a](./a.md) %}
                {% include [b](./b.md) %}

                \`\`\`json
                {"b": 2}
                \`\`\`
                ||
                |#
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual(['a.md', 'b.md']);
            expect(result).toEqual(content);
        });

        it('should not treat fence runs inside an HTML comment as a real fence', async () => {
            // Regression for yateam `datasync/http/ru/dg/concepts/data-structure.md`:
            // an HTML comment contains a sample code fence (` ```javascript … ``` `),
            // and the regex-based detector saw the `\`\`\` -->` line as a
            // fence opener (info string `-->`).  The next real `\`\`\``
            // closed it, producing a phantom range that swallowed the
            // deflist `{% include %}` blocks between them.
            const content = dedent`
                Some intro paragraph.

                <!-- \`\`\`javascript
                code-like
                \`\`\` -->

                #### record
                 
                :   {% include [record](./_includes/record.md) %}

                #### fields
                 
                :   {% include [fields](./_includes/fields.md) %}

                \`\`\`javascript
                actual code
                \`\`\`
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual([
                '_includes/record.md',
                '_includes/fields.md',
            ]);
            expect(result).toEqual(content);
        });

        it('should treat ``` glued to end of content line with YFM separator as a closer', async () => {
            // Regression for alice-dev-guide `concepts/test-integration.md`:
            // an YFM shorthand-table cell uses ` ``` ` on its own line as
            // the opener and `   text ```|| ` (closer at the END of a
            // content line + cell separator) instead of putting the closer
            // on its own line.  Our scanner only recognised closers at the
            // start of a line, so the opener stayed open and the next real
            // ` ``` ` (in a different cell) was paired with it, swallowing
            // every `{% include %}` between them.
            const content = dedent`
                #|
                || **Header** | **Cell** ||
                || row1 |
                \`\`\`
                content line 1
                content line 2 \`\`\`||
                || row2 cell

                {% include [a](./a.md) %}

                {% include [b](./b.md) %}

                \`\`\`
                more code
                final \`\`\`||
                |#
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual(['a.md', 'b.md']);
            expect(result).toEqual(content);
        });

        it('should treat ``` glued after a deflist `:` marker as an opener', async () => {
            // Regression for rosreestr-games `rosreestr-games-use.md`:
            // the document uses the canonical YFM deflist body pattern
            // `:   \`\`\`javascript … \`\`\`` for examples, then later has
            // an unrelated top-level ` ```javascript … ``` ` block followed
            // by `{% include %}`.  Our scanner missed the deflist opener
            // (line starts with `:`), then mistakenly paired the deflist
            // closer ` ``` ` with the next top-level opener, swallowing
            // the include between the two top-level fences.
            const content = dedent`
                **Example**

                 
                :   \`\`\`javascript
                    one();
                    two();
                    \`\`\`

                ##### Section heading

                {% include [auth](./_includes/auth.md) %}

                Use the method below:

                \`\`\`javascript
                example();
                \`\`\`
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual(['_includes/auth.md']);
            expect(result).toEqual(content);
        });

        it('should NOT treat ``` opener glued to a blockquote `>` marker as a fence opener', async () => {
            // Regression for Bug 30 — five real-world docs (tracker
            // create-filter.md, forms send-request.md, webmaster
            // host-verification-get.md, xml response.md, sky-list
            // response-format.md).  Inside a blockquote, both the opener
            // ` > \`\`\`` and the closer ` > \`\`\` ` carry the `>`
            // marker.  If we strip `>` only for opener detection, the
            // matching ` > \`\`\` ` closer no longer matches (still
            // starts with `>` after trimStart) and the first downstream
            // top-level ` ``` ` would close a long phantom fence range
            // that swallows every `{% include %}` in between.
            //
            // Markdown-it would parse the inner fence correctly, but
            // ignoring blockquote-fences entirely is strictly safer for
            // our purpose (the only cost is an `{% include %}` shown as
            // code inside a blockquoted fence — never observed in real
            // docs).
            const content = dedent`
                Some intro.

                > \`\`\`json
                > POST /v1/items HTTP/1.1
                > Host: example.com
                > \`\`\`

                > \`\`\`json
                > GET /v1/items HTTP/1.1
                > \`\`\`

                {% include [response](./_includes/response.md) %}

                \`\`\`json
                {"ok": true}
                \`\`\`

                Trailing text.
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual(['_includes/response.md']);
            expect(result).toEqual(content);
        });

        it('should NOT treat ``` opener glued to a blockquote with extra indent (`>   ` + ```)', async () => {
            // Regression for Bug 30 specifically on forms send-request.md
            // and webmaster host-verification-get.md, where the
            // blockquote-wrapped fence sits inside a tab-list and uses
            // `>   ` (blockquote + 3 spaces) on the opener and closer.
            const content = dedent`
                > Example:
                >
                >* **URL** — \`api/v3/entities\`.
                >
                >   \`\`\`json
                >
                >       {
                >           "name": "x"
                >       }
                >    \`\`\`
                >

                ## Section

                {% include notitle [errors](_includes/errors.md) %}

                Next paragraph.

                \`\`\`json
                {"y": 1}
                \`\`\`
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual(['_includes/errors.md']);
            expect(result).toEqual(content);
        });

        it('should keep all includes between two blockquote-wrapped fences and a later top-level fence', async () => {
            // Regression for Bug 30 — webmaster
            // host-verification-get.md case with 4 includes between the
            // blockquote-fences and the next top-level ``` (Response
            // codes example).  Without the fix the first ` > \`\`\` `
            // opener stayed unterminated and the next ``` swallowed all
            // four includes.
            const content = dedent`
                # Title

                > \`\`\`javascript
                > {
                >   "verification_uin": "abc"
                > }
                > \`\`\`
                >
                > \`\`\`xml
                > <Data></Data>
                > \`\`\`

                {% include [a](../_includes/a.md) %}

                {% include [b](../_includes/b.md) %}

                {% include [c](../_includes/c.md) %}

                {% include [d](../_includes/d.md) %}

                \`\`\`no-highlight
                example
                \`\`\`
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual([
                '../_includes/a.md',
                '../_includes/b.md',
                '../_includes/c.md',
                '../_includes/d.md',
            ]);
            expect(result).toEqual(content);
        });

        it('should keep two adjacent blockquote-wrapped includes around a blockquote-wrapped fence', async () => {
            // Regression for Bug 30 — sky-list response-format pattern
            // from the user: ` > {% include %} ` ... ` > \`\`\` ` ...
            // ` > \`\`\` ` ... ` > {% include %} `.  Without the fix the
            // opening ` > \`\`\` ` was caught by the (incorrect)
            // blockquote-opener stripping, the closer ` > \`\`\` ` was
            // missed, and the second include later in the document was
            // pulled into a phantom fence range.
            const content = dedent`
                > {% include [cmd](_includes/sky-list/id-response-format/the-following-command.md) %}
                >
                >
                > \`\`\`
                > sky ping G@ws40-055 G@ws40-004
                > \`\`\`
                >
                > {% include [ans](_includes/sky-list/id-response-format/the-following-answer.md) %}

                Trailing paragraph.

                \`\`\`
                code
                \`\`\`
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual([
                '_includes/sky-list/id-response-format/the-following-command.md',
                '_includes/sky-list/id-response-format/the-following-answer.md',
            ]);
            expect(result).toEqual(content);
        });

        it('should treat ``` glued after a list-item marker as an opener', async () => {
            // User-reported pattern: a list item containing a fenced code
            // block with the opener on the same line as the bullet
            // (`- \`\`\``).  Markdown-it parses this as a list item that
            // *contains* a code fence; our scanner ignored the line
            // because it starts with `-`, then paired the inner closer
            // with the outer opener of the next list item, swallowing
            // every `{% include %}` between the two code blocks.
            const content = dedent`
                - \`\`\`
                    config=['0:1024']
                    \`\`\`

                    {% include [feature_borders](./_includes/feature_borders.md) %}

                    The next example is equivalent:

                    \`\`\`
                    config=['0:border_count=1024']
                    \`\`\`

                - \`\`\`
                    config=['0:border_count=1024','1:border_count=1024']
                    \`\`\`
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual([
                '_includes/feature_borders.md',
            ]);
            expect(result).toEqual(content);
        });

        it('should keep includes when a fence is mis-paired in deeply indented deflist context', async () => {
            // Regression for webmaster `ru/search-appearance/images-goods.md`:
            // a definition list (`:   ` marker) opens a fence on the SAME
            // line as the marker.  Our regex-based detector cannot pair
            // that opener (the line starts with `:`, not a backtick), so
            // the real closer was treated as a fresh opener and the next
            // fence cycle ended up "unterminated", extending to EOF and
            // dropping every include below it.  Dropping the unterminated
            // branch keeps those includes in deps.
            const content = dedent`
                **Heading**

                 
                :   \`\`\`
                    <html>code</html>
                    \`\`\`

                    \`\`\`
                    more code
                    \`\`\`

                    {% include [validate](./validate.md) %}

                {% include [footer](./footer.md) %}
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const deps = (context.api.deps.set as Mock).mock.calls[0][0];
            expect(deps.map((d: {path: string}) => d.path)).toEqual(['validate.md', 'footer.md']);
            expect(result).toEqual(content);
        });
    });

    describe('resolveAssets', () => {
        it('should detect asset', async () => {
            const content = dedent`
                Simple text
                ![img](./some.png)
                ![img](\\_images/auth\\_3.png)
                ![img](<link.png>)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should detect link asset', async () => {
            const content = dedent`
                Simple text
                [link](./some.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);

            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should detect link image asset', async () => {
            const content = dedent`
                Simple text
                [![img](./some.png)](./some-big.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should detect gallery image asset', async () => {
            const content = dedent`
                Simple text
                ![img](./some.png){gallery-src=./some-big.png}
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const [assets] = (context.api.assets.set as Mock).mock.calls[0];

            expect(assets.map((asset: AssetInfo) => asset.path)).toEqual([
                'some.png',
                'some-big.png',
            ]);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should skip gallery image asset in fenced code block', async () => {
            const content = dedent`
                Simple text
                \`\`\`
                ![img](./some.png){gallery-src=./some-big.png}
                \`\`\`
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            const [assets] = (context.api.assets.set as Mock).mock.calls[0];

            expect(assets).toEqual([]);
            expect(result).toEqual(content);
        });

        it('should skip commented content', async () => {
            const content = dedent`
                Simple text
                [![img](./some.png)](./some-big.png)
                <!-- [link](./some1.png) -->
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('keeps a linked image but skips a download inside a fence', async () => {
            const content = dedent`
                Simple text
                [![img](./some.png)](./some-big.png)
                \`\`\`
                [link](./some1.png)
                \`\`\`
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect(context.api.assets.get().map(({path}) => path)).toEqual([
                'some.png',
                'some-big.png',
            ]);
            expect(result).toEqual(content);
        });

        it('should skip external content', async () => {
            const content = dedent`
                Simple text
                [link1](//example.com/some.png)
                [link2](https://example.com/some.png)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should work with sized images', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png =100x100)
                ![img](./some2.png =x100)
                ![img](./some3.png =100x)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should work with sized images format options', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png){width=100 height=100}
                ![img](./some2.png){width=100}
                ![img](./some3.png){height=100}
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should work with inline svg images', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.svg){inline=true}
                ![img](./some2.svg){inline=false}
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should work with spaced images', async () => {
            const content = dedent`
                Simple text
                ![img]( ./some1.png)
                ![img](./some2.png )
                ![img]( ./some3.png )
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should work with case sensitive images', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.PNG)
                ![img](./some2.pnG)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should work with references', async () => {
            const content = dedent`
                Simple text
                [img]: ./some1.png
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should work with deflists', async () => {
            const content = dedent`
                **Term 1**

                :   Definition 1

                    ![](image.jpeg)

            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should skip assets in nested code blocks', async () => {
            const content = dedent`
                Simple text
                ![img](./some1.png)
                \`\`\`\`
                \`\`\`
                ![img](./some2.png)
                \`\`\`
                ![img](./some3.png)
                \`\`\`\`
                ![img](./some4.png)
            `;
            const context = loaderContext(content, {});
            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0][0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should not detect asset with long fence', async () => {
            const content = dedent`
                Simple text
                \`\`\`\`\`\`\`\`\`
                ![img](./some.png)
                \`\`\`\`\`\`\`\`\`
                Simple text
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should not detect asset with language and translate=no directive', async () => {
            const content = dedent`
                Simple text
                \`\`\`javascript translate=no
                ![img](./some.png)
                \`\`\`
                Simple text
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should detect link to anchor', async () => {
            const content = dedent`
                Simple text
                [link](#anchor)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);

            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should work with reference images with title', async () => {
            const content = dedent`
                Simple text
                ![title][code]
                ![code][]

                [code]: ./some.png
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should work with images with parameters', async () => {
            const content = dedent`
                Simple text
                ![title](./some1.png){width=100 height=200}
                ![title](./some2.png){width=100}
                ![title](./some3.png){height=200}
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should work with reference images with parameters', async () => {
            const content = dedent`
                Simple text
                ![title][code]{width=100 height=200}
                ![code][]{width=100}

                [code]: ./some.png
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should detect html anchor with download attribute (href first)', async () => {
            const content = dedent`
                Simple text
                <a href="_assets/test.txt" download="Config">Download</a>
                <a href="_assets/test.docx" download>Download</a>
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should detect html anchor with download attribute (download first)', async () => {
            const content = dedent`
                Simple text
                <a download="Config" href="_assets/test.csv">Download</a>
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should not detect html anchor without download attribute', async () => {
            const content = dedent`
                Simple text
                <a href="_assets/test.txt">Not a download</a>
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should not detect html anchor with external href and download', async () => {
            const content = dedent`
                Simple text
                <a href="https://example.com/file.txt" download>External</a>
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should not detect html anchor with download but unsupported format', async () => {
            const content = dedent`
                Simple text
                <a href="_assets/archive.zip" download>Download</a>
                <a href="_assets/report.pdf" download>Download</a>
                <a href="_assets/data.xlsx" download>Download</a>
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should work with images with title backtick', async () => {
            const content = dedent`
                Simple text
                ![Text link \`backtick\`](./some1.png "Text link title \`backtick\`"){ width="800" }

                ![Text link \`backtick\`](./some2.png "Text link title \`backtick\`"){ width="800" }
                Text on next row with inline code \`backtick\`.

                ![Text link \`backtick1\`](./some3.png "Text link title \`backtick\`" =800x)
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should work with images in yfm table after code block', async () => {
            const content = dedent`
                #|
                || **col1** | **col2** | **col3** ||
                || col1 | 
                \`\`\`swift 
                some code
                \`\`\` | ![](./some.png =120x) ||
                |#
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });

        it('should work with popup with % in name or text', async () => {
            const content = dedent`
                [link 1](*link1)
                [link 2%](*link2%)

                [*link1]: 100% text with
                [*link2%]: some text
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect((context.api.assets.set as Mock).mock.calls[0]).toMatchSnapshot();
            expect(result).toEqual(content);
        });
    });

    describe('resolveHeadings', () => {
        it('should detect common heading', async () => {
            const content = dedent`
                # Heading 1

                Text
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect(context.api.headings.set).toBeCalledWith([
                {content: '# Heading 1', location: [0, 11]},
            ]);
            expect(result).toEqual(content);
        });

        it('should detect alternate heading', async () => {
            const content = dedent`
                Heading 1
                Multiline
                =========

                Text
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect(context.api.headings.set).toBeCalledWith([
                {content: 'Heading 1\nMultiline\n=========', location: [0, 29]},
            ]);
            expect(result).toEqual(content);
        });

        it('should detect mixed headings', async () => {
            const content = dedent`
                # Heading 1

                Heading 2
                Multiline
                =========

                # Heading 3

                Text
            `;
            const context = loaderContext(content, {});

            const result = await loader.call(context, content);
            expect(context.api.headings.set).toBeCalledWith([
                {content: '# Heading 1', location: [0, 11]},
                {content: 'Heading 2\nMultiline\n=========', location: [13, 42]},
                {content: '# Heading 3', location: [44, 55]},
            ]);
            expect(result).toEqual(content);
        });
    });

    describe('applyPlugins', () => {
        it('should apply plugins', async () => {
            const content = dedent`
                Text
            `;
            const context = loaderContext(content, {
                collects: [
                    async function (input: string) {
                        return input + '\nPlugin 1';
                    } as Collect,
                    async function (input: string) {
                        return input + '\nPlugin 2';
                    } as Collect,
                ],
            });

            const result = await loader.call(context, content);
            expect(result).toEqual('Text\nPlugin 1\nPlugin 2');
        });
    });

    describe('no-translate code protection', () => {
        it('preserves literal directives in code while resolving authored directives', () => {
            const source = [
                ':::note {type=info}',
                '',
                '#|',
                '||```md',
                ':::',
                ':::no-translate',
                'literal',
                ':::',
                '```',
                '||',
                '|#',
                '',
                ':::',
                '',
                '`::no-translate[inline]` and ::no-translate[real]',
                '',
                ':::no-translate',
                'actual',
                ':::',
                '',
                '::: ',
            ].join('\r\n');
            const expected = source
                .replace('and ::no-translate[real]', 'and real')
                .replace(':::no-translate\r\nactual\r\n:::', 'actual');
            const result = resolveNoTranslate.call(loaderContext(source), source);
            expect(result).toBe(expected);
        });

        it('does not preprocess translation input', () => {
            const source = ':::no-translate\n:no-translate[example]\n:::';
            const context = {...loaderContext(source), mode: 'translate' as const};
            expect(resolveNoTranslate.call(context, source)).toBe(source);
        });

        it('protects a table fence immediately inside no-translate', () => {
            const source =
                ':::no-translate\n#|\n||```md\n:::\n:no-translate[literal]\n```\n||\n|#\n:::';
            expect(resolveNoTranslate.call(loaderContext(source), source)).toBe(
                '#|\n||```md\n:::\n:no-translate[literal]\n```\n||\n|#',
            );
        });

        it('unwraps real no-translate nested in another directive and preserves unmatched closers', () => {
            const source = ':::note {type=info}\n\n:::no-translate\nActual\n:::\n\n:::\n\n:::';
            expect(resolveNoTranslate.call(loaderContext(source), source)).toBe(
                ':::note {type=info}\n\nActual\n\n:::\n\n:::',
            );
        });

        it('preserves code with padded delimiters', () => {
            const source = '`` :no-translate[x] `` and `::no-translate[y]` and :no-translate[z]';
            expect(resolveNoTranslate.call(loaderContext(source), source)).toBe(
                '`` :no-translate[x] `` and `::no-translate[y]` and z',
            );
        });

        it('preserves nested list and quote code fences with CRLF', () => {
            const source =
                '> ```md\r\n> :::\r\n> :no-translate[literal]\r\n> ```\r\n\r\n' +
                '- ```md\r\n  ::no-translate[also literal]\r\n  ```\r\n\r\n:no-translate[real]';
            expect(resolveNoTranslate.call(loaderContext(source), source)).toBe(
                source.replace(':no-translate[real]', 'real'),
            );
        });

        it('preserves a code span when matching text also occurs in an HTML attribute', () => {
            const source =
                '<a title="`:no-translate[x]`">link</a> `:no-translate[x]` :no-translate[real]';
            expect(resolveNoTranslate.call(loaderContext(source), source)).toBe(
                '<a title="`x`">link</a> `:no-translate[x]` real',
            );
        });

        it('keeps original offsets across emoji, NUL and CRLF', () => {
            const source = '😀\0\r\n\r\n`::no-translate[code]` :no-translate[actual]';
            expect(resolveNoTranslate.call(loaderContext(source), source)).toBe(
                '😀\0\r\n\r\n`::no-translate[code]` actual',
            );
        });

        it.each([
            ['quote', '> `code`\n> :no-translate[real]', '> `code`\n> real'],
            ['list', '- `code`\n  :no-translate[real]', '- `code`\n  real'],
        ])('unwraps a live directive after code in a multiline %s', (_name, source, expected) => {
            expect(resolveNoTranslate.call(loaderContext(source), source)).toBe(expected);
        });

        it('preserves indented directive examples as code', () => {
            const source = '    :::no-translate\n    literal\n    :::';
            expect(resolveNoTranslate.call(loaderContext(source), source)).toBe(source);
        });

        it('does not consume a code closing bracket for an unclosed directive', () => {
            const source = ':no-translate[unclosed\n\n```md\nliteral]\n```';
            expect(resolveNoTranslate.call(loaderContext(source), source)).toBe(source);
        });

        it('does not consume an entire fenced block inside an unclosed directive', () => {
            const source = ':no-translate[unclosed\n\n```md\nliteral\n```\n\n]';
            expect(resolveNoTranslate.call(loaderContext(source), source)).toBe(source);
        });

        it.each([
            ['single', ':::no-translate\r\nA\r\n:::', 'A'],
            [
                'nested',
                'prefix\r\n:::no-translate\r\n:::no-translate\r\nA\r\n:::\r\n:::',
                'prefix\r\nA',
            ],
        ])(
            'removes %s CRLF wrappers at EOF without a stray carriage return',
            (_name, source, expected) => {
                expect(resolveNoTranslate.call(loaderContext(source), source)).toBe(expected);
            },
        );

        it('removes nested no-translate wrappers at EOF without adding a newline', () => {
            const source = ':::no-translate\n:::no-translate\nbody\n:::\n:::';
            expect(resolveNoTranslate.call(loaderContext(source), source)).toBe('body');
        });

        it('unwraps an authored directive around inline code', () => {
            const source = 'Before :no-translate[`literal`] after';
            expect(resolveNoTranslate.call(loaderContext(source), source)).toBe(
                'Before `literal` after',
            );
        });

        it('preserves fenced and inline code while resolving neighboring forms', () => {
            const source =
                '```md\n:::\n:no-translate[example]\n```\n\n' +
                '`` :no-translate[inline] `` :no-translate[real]';
            expect(resolveNoTranslate.call(loaderContext(source), source)).toBe(
                source.replace(':no-translate[real]', 'real'),
            );
        });
    });

    describe('resolve no-translate directive', () => {
        it('should remove no-translate directive but leave its content', async () => {
            const content = dedent`
                ::: no-translate
                Should not be
                translated
                :::
            `;
            const context = loaderContext(content);

            const result = await loader.call(context, content);

            expect(result).toEqual(
                dedent`
                    Should not be
                    translated
                `,
            );
        });

        it('should remove no-translate directive but leave nested directives unchanged', async () => {
            const content = dedent`
                ::: no-translate
                Should not be
                translated
                ::: some-other-directive
                Some other directive
                :: some-other-inline-directive with text. : item-directive [attr]
                content
                :::
                :::
            `;
            const context = loaderContext(content);

            const result = await loader.call(context, content);

            expect(result).toEqual(
                dedent`
                    Should not be
                    translated
                    ::: some-other-directive
                    Some other directive
                    :: some-other-inline-directive with text. : item-directive [attr]
                    content
                    :::
                `,
            );
        });
    });
});
