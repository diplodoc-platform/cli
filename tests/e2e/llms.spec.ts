import {access, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, expect, test} from 'vitest';
import MarkdownIt from 'markdown-it';

import {TestAdapter, compareDirectories, getTestPaths} from '../fixtures';
import {hasNoIndex, readArticle} from '../fixtures/article';

async function readHtmlPage(directory: string, page: string) {
    return readArticle(await readFile(join(directory, `${page}.html`), 'utf8'));
}

describe('llms.txt', () => {
    test.each([false, true])(
        'keeps setext headings formed across an include (source maps=%s)',
        async (maps) => {
            const root = await realpath(await mkdtemp(join(tmpdir(), 'llms-setext-include-')));
            const input = join(root, 'input');
            const output = join(root, 'output');
            try {
                await mkdir(join(input, '_includes'), {recursive: true});
                await writeFile(
                    join(input, 'toc.yaml'),
                    'title: Heading probe\nitems:\n  - name: Fallback\n    href: index.md\n',
                );
                await writeFile(
                    join(input, 'index.md'),
                    'A real title\n{% include [underline](_includes/underline.md) %}\n',
                );
                await writeFile(join(input, '_includes/underline.md'), '=======\n');
                await writeFile(
                    join(input, '.yfm'),
                    `preprocess:\n  mergeIncludes: true\n  mergeIncludesSourceMaps: ${maps}\n`,
                );
                await TestAdapter.testBuildPass(input, output, {
                    md2md: true,
                    md2html: false,
                    args: '--llms --llms-full-max-size 1 --jobs 2',
                });
                expect(await readFile(join(output, 'llms.txt'), 'utf8')).toContain(
                    '[A real title](index.md)',
                );
            } finally {
                await rm(root, {recursive: true, force: true});
            }
        },
    );

    // Builds the same fixture in both md and html with `--llms` (variant B):
    //   - md  output -> `${outputPath}`      (llms-full.txt has includes merged)
    //   - html output -> `${outputPath}-html` (llms-full.txt keeps include directives)
    // The fixture also has per-page frontmatter descriptions (surfaced in
    // llms.txt), a toc-level `noIndex` page that is built but excluded from both
    // LLM artifacts, and a `when: showBeta` page that the default version filters
    // out — proving the artifacts stay consistent with the built "version".
    test('generates llms.txt and llms-full.txt for md and html', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/llms');

        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: true,
            md2html: true,
            args: '--llms',
        });

        await compareDirectories(outputPath);
        await compareDirectories(`${outputPath}-html`);

        const humanContent = await readFile(join(outputPath, 'llms-full.txt'), 'utf8');
        const agentContent = await readFile(join(outputPath, 'llms-full-agent.txt'), 'utf8');
        const staticContent = await readFile(join(`${outputPath}-html`, 'llms-full.txt'), 'utf8');

        expect(humanContent).toContain('Instructions for a human reader.');
        expect(humanContent).not.toContain('Instructions for an autonomous agent.');
        expect(agentContent).toContain('Instructions for an autonomous agent.');
        expect(agentContent).not.toContain('Instructions for a human reader.');
        expect(staticContent).toContain('Instructions for a human reader.');
        expect(staticContent).not.toContain('Instructions for an autonomous agent.');
        await expect(access(join(`${outputPath}-html`, 'llms-full-agent.txt'))).rejects.toThrow();
    });

    test('toc noIndex remains excluded with worker processing', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/llms');
        const jobsOutputPath = `${outputPath}-jobs`;

        await TestAdapter.testBuildPass(inputPath, jobsOutputPath, {
            md2md: true,
            md2html: false,
            args: '--llms --jobs 2',
        });

        const [index, full, api] = await Promise.all([
            readFile(join(jobsOutputPath, 'llms.txt'), 'utf8'),
            readFile(join(jobsOutputPath, 'llms-full.txt'), 'utf8'),
            readFile(join(jobsOutputPath, 'api.md'), 'utf8'),
        ]);

        expect(index).not.toContain('API Reference');
        expect(full).not.toContain('GET /things');
        expect(api).toContain('noIndex: true');
    });

    test.each([
        {mode: 'plain', args: ''},
        {mode: 'workers', args: ' --jobs 2'},
    ])(
        'included toc noIndex excludes shared pages while hidden stays independent ($mode)',
        async ({mode, args}) => {
            const {inputPath, outputPath} = getTestPaths('mocks/llms-no-index');
            const modeOutputPath = `${outputPath}-${mode}`;

            await TestAdapter.testBuildPass(inputPath, modeOutputPath, {
                md2md: true,
                md2html: true,
                args: `--llms${args}`,
            });

            for (const {directory, extension} of [
                {directory: modeOutputPath, extension: 'md'},
                {directory: `${modeOutputPath}-html`, extension: 'html'},
            ]) {
                const [index, full, privatePage, hiddenPage] = await Promise.all([
                    readFile(join(directory, 'llms.txt'), 'utf8'),
                    readFile(join(directory, 'llms-full.txt'), 'utf8'),
                    readFile(join(directory, `_includes/private/private.${extension}`), 'utf8'),
                    readFile(join(directory, `hidden.${extension}`), 'utf8'),
                ]);

                expect(index).toContain('Public page');
                expect(index).not.toContain('Shared private page');
                expect(index).not.toContain('Included private page');
                expect(index).not.toContain('Hidden page');
                expect(full).toContain('Public content');
                expect(full).not.toContain('Private content');
                expect(full).not.toContain('Hidden content');

                if (extension === 'html') {
                    expect(hasNoIndex(privatePage)).toBe(true);
                    expect(hasNoIndex(hiddenPage)).toBe(false);
                } else {
                    expect(privatePage).toContain('noIndex: true');
                    expect(hiddenPage).not.toContain('noIndex: true');
                }
            }
        },
    );

    test.each([
        {mode: 'plain', args: ''},
        {mode: 'workers', args: ' --jobs 2'},
    ])('article title priority and Liquid work in md and html ($mode)', async ({mode, args}) => {
        const {inputPath, outputPath} = getTestPaths('mocks/llms-titles');
        const modeOutputPath = `${outputPath}-${mode}`;

        await TestAdapter.testBuildPass(inputPath, modeOutputPath, {
            md2md: true,
            md2html: true,
            args: `--llms${args}`,
        });

        for (const {directory, extension, leadingExtension} of [
            {directory: modeOutputPath, extension: 'md', leadingExtension: 'yaml'},
            {directory: `${modeOutputPath}-html`, extension: 'html', leadingExtension: 'html'},
        ]) {
            const index = await readFile(join(directory, 'llms.txt'), 'utf8');
            const full = await readFile(join(directory, 'llms-full.txt'), 'utf8');

            expect(full).toContain('# Alpha article H1');
            expect(full).toContain('# Beta article H1');
            if (extension === 'md') {
                const agentFull = await readFile(join(directory, 'llms-full-agent.txt'), 'utf8');
                expect(agentFull).toContain('# Alpha article H1');
                expect(agentFull).toContain('# Beta article H1');
            }

            expect(index).toContain(`- [Sample metadata](meta.${extension}): Original description`);
            expect(index).toContain(`- [Sample article H1](h1.${extension})`);
            expect(index).toContain(`- [TOC fallback](toc.${extension})`);
            expect(index).toContain(`- [Empty metadata H1](empty-meta.${extension})`);
            expect(index).toContain(`- [Setext article H1](setext.${extension})`);
            expect(index).toContain(`- [Sample leading H1](leading.${leadingExtension})`);
            expect(index).toContain(
                `- [Sample leading metadata](leading-meta.${leadingExtension}): Leading description`,
            );
            expect(index).toContain(`- [Array \\[x\\] \\\\ path](escaped.${extension})`);
            expect(index).toContain(`- [Attribute H1](attributes.${extension})`);
            expect(index).toContain(
                `- [Literal \\{#literal .literal key="value"\\}](literal-attributes.${extension})`,
            );
            expect(index).toContain(`- [Human article H1](visibility.${extension})`);
            expect(index).toContain(`- [Included Sample H1](include.${extension})`);
            expect(index).toContain(`- [Selected article H1](include-hash.${extension})`);
            expect(index).toContain(`- [Notitle article H1](include-notitle.${extension})`);
            expect(index).toContain(`- [Agent-only TOC](agent-only.${extension})`);
            expect(index).toContain(`- [Alpha article H1](alpha/page.${extension})`);
            expect(index).toContain(`- [Beta article H1](beta/page.${extension})`);
            expect(index).toContain(`- [Sample HTML \\& SDK](html.${extension})`);
            expect(index).toContain(`- [Sample HTML metadata](html-meta.${extension})`);
            expect(index).toContain(`- [First Markdown H1](html-after-markdown.${extension})`);
            expect(index).toContain(`- [Included Sample HTML H1](html-include.${extension})`);
            expect(index).toContain(`- [Actual HTML H1](html-code.${extension})`);
            expect(index).toContain(`- [Inline HTML API](html-inline.${extension})`);
            expect(index).toContain(`- [Use command with x2](yfm-inline.${extension})`);
            expect(index).not.toContain('Agent HTML H1');
            expect(index).not.toContain('Code example H1');
            expect(index).not.toContain('Commented HTML H1');
            expect(full).toContain('<h1 class="title">Sample <em>HTML</em> &amp; SDK</h1>');
            expect(new MarkdownIt({html: true}).render(index)).toContain(
                `<a href="literal-markup.${extension}">Literal &lt;T&gt; *required* &amp;copy;</a>`,
            );
            expect(index).not.toContain('Agent-only H1');
            expect(index).not.toContain('Agent include H1');
            expect(index).not.toContain('Hidden agent H1');
            expect(index).not.toContain('Unselected H1');
            expect(index).not.toContain('.doc-title');
            if (extension === 'html') {
                const html = await readFile(join(directory, 'yfm-inline.html'), 'utf8');
                const yfmPage = readArticle(html);
                const formatted = 'Use <samp>command</samp> with x<sup>2</sup>';

                expect(yfmPage.html).toContain(`<h1 class="dc-doc-page__title">${formatted}</h1>`);
                expect(yfmPage.title).toBe('Use command with x2');
                expect(html).toContain('<title>Use command with x2 | Title priority</title>');
                expect((await readHtmlPage(directory, 'attributes')).html).toContain(
                    'Attribute H1</h1>',
                );
                // The renderer retains inline attributes in its extracted title;
                // the index assertions above check the visible label separately.
                for (const [page, title] of [
                    ['visibility', 'Human article H1'],
                    ['include', 'Included Sample H1 {#included .doc-title}'],
                    ['include-hash', 'Selected article H1'],
                    ['alpha/page', 'Alpha article H1'],
                    ['beta/page', 'Beta article H1'],
                ]) {
                    expect((await readHtmlPage(directory, page)).title).toBe(title);
                }
                expect((await readHtmlPage(directory, 'include-notitle')).html).toContain(
                    'Notitle article H1</h1>',
                );
            }
            expect(index).not.toContain('Inactive H1');
            expect(index).not.toContain('Metadata TOC');
            expect(index).not.toContain('H1 TOC');
            expect(index).not.toContain('{{ product }}');
        }
    });

    test('keeps all article titles after the full corpus reaches its size limit', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/llms-titles');
        const limitedOutputPath = `${outputPath}-limited`;

        await TestAdapter.testBuildPass(inputPath, limitedOutputPath, {
            md2md: true,
            md2html: true,
            args: '--llms --llms-full-max-size 1 --jobs 2',
        });

        for (const {directory, extension} of [
            {directory: limitedOutputPath, extension: 'md'},
            {directory: `${limitedOutputPath}-html`, extension: 'html'},
        ]) {
            const index = await readFile(join(directory, 'llms.txt'), 'utf8');
            const full = await readFile(join(directory, 'llms-full.txt'), 'utf8');

            expect(index).toContain(`- [Sample metadata](meta.${extension})`);
            expect(index).toContain(`- [Sample article H1](h1.${extension})`);
            expect(index).toContain(`- [Alpha article H1](alpha/page.${extension})`);
            expect(index).toContain(`- [Beta article H1](beta/page.${extension})`);
            expect(index).toContain(`- [Sample HTML \\& SDK](html.${extension})`);
            expect(index).toContain(`- [Included Sample HTML H1](html-include.${extension})`);
            expect(full).not.toContain('# Alpha article H1');
            expect(full).not.toContain('# Beta article H1');
        }
    });

    test.each([
        {allowHtml: false, limited: false},
        {allowHtml: false, limited: true},
        {allowHtml: true, limited: false},
        {allowHtml: true, limited: true},
    ])(
        'article H1 respects HTML settings and inline elements (allowHtml=$allowHtml, limited=$limited)',
        async ({allowHtml, limited}) => {
            const tempPath = await realpath(await mkdtemp(join(tmpdir(), 'llms-html-titles-')));
            const inputPath = join(tempPath, 'input');
            const outputPath = join(tempPath, 'output');
            const article = allowHtml
                ? '# Before<br>After <img src="https://example.com/x.svg" alt="SDK">\n'
                : '<h1>Literal example</h1>\n\n# Actual H1\n';
            const title = allowHtml ? 'Before After SDK' : 'Actual H1';

            try {
                await mkdir(inputPath);
                await Promise.all([
                    writeFile(
                        join(inputPath, 'toc.yaml'),
                        'title: Documentation\nitems:\n  - name: TOC fallback\n    href: article.md\n',
                    ),
                    writeFile(join(inputPath, 'article.md'), article),
                ]);

                await TestAdapter.testBuildPass(inputPath, outputPath, {
                    md2md: true,
                    md2html: true,
                    args: [
                        '--llms',
                        '--no-lint',
                        allowHtml ? '--allow-html' : '--no-allow-html',
                        limited ? '--llms-full-max-size 1 --jobs 2' : '',
                    ].join(' '),
                });

                for (const {directory, extension} of [
                    {directory: outputPath, extension: 'md'},
                    {directory: `${outputPath}-html`, extension: 'html'},
                ]) {
                    const index = await readFile(join(directory, 'llms.txt'), 'utf8');
                    const full = await readFile(join(directory, 'llms-full.txt'), 'utf8');

                    expect(index).toContain(`- [${title}](article.${extension})`);
                    expect(index).not.toContain('Literal example');
                    if (limited) {
                        expect(full).not.toContain(article.trim());
                    } else {
                        expect(full).toContain(article.trim());
                    }
                }
            } finally {
                await rm(tempPath, {recursive: true, force: true});
            }
        },
    );

    test.each([
        {mode: 'plain', args: '', baseHref: ''},
        {mode: 'workers', args: ' --jobs 2', baseHref: ''},
        {
            mode: 'publication-root',
            args: ' --base-href https://example.com/docs/ --skip-html-extension',
            baseHref: 'https://example.com/docs/',
        },
    ])(
        'resolves LLMS metadata per language and nearest TOC ($mode)',
        async ({mode, args, baseHref}) => {
            const {inputPath, outputPath} = getTestPaths('mocks/llms-toc');
            const modeOutputPath = `${outputPath}-${mode}`;
            await TestAdapter.testBuildPass(inputPath, modeOutputPath, {
                args: `--llms${args}`,
            });

            for (const directory of [modeOutputPath, `${modeOutputPath}-html`]) {
                const [english, russian, nested, full] = await Promise.all([
                    readFile(join(directory, 'en/llms.txt'), 'utf8'),
                    readFile(join(directory, 'ru/llms.txt'), 'utf8'),
                    readFile(join(directory, 'en/nested/llms.txt'), 'utf8'),
                    readFile(join(directory, 'en/llms-full.txt'), 'utf8'),
                ]);

                expect(english).toContain('> English summary.\n\nProject details.');
                expect(english).toContain('- Shared guidance.\n\n## Documentation');
                expect(english).toContain('Included');
                expect(english).not.toContain('Included summary');
                expect(english).not.toContain('Included details');
                expect(russian).toContain('> Project summary.\n\nRussian details.');
                expect(russian).not.toContain('Project details.');
                expect(nested).toContain('# Nested docs\n\n## Documentation');
                expect(nested).not.toContain('Project summary.');
                expect(nested).not.toContain('Project details.');
                expect(full).not.toContain('Shared guidance.');

                const nestedFull = await readFile(
                    join(directory, 'en/nested/llms-full.txt'),
                    'utf8',
                );
                const root = baseHref ? `${baseHref}en/` : '';
                const home = baseHref ? `${root}index.md` : '../index.md';
                const self = baseHref ? `${root}nested/page.md` : 'page.md';

                expect(full).toContain(`[Home](${root}index.md?mode=raw#intro)`);
                expect(full).toContain(`[Local](${root}nested/page.md#details)`);
                expect(full).toContain(`[home]: ${root}index.md#intro`);
                expect(full).toContain(`[Included home](${root}index.md#intro)`);
                expect(full).toContain('`[Example](../index.md)`');
                expect(nestedFull).toContain(`[Home](${home}?mode=raw#intro)`);
                expect(nestedFull).toContain(`[Local](${self}#details)`);
            }

            for (const {page, url, markdownUrl = url} of [
                {page: 'en/index', url: 'https://example.com/en/llms.txt'},
                {page: 'ru/index', url: 'https://example.com/root/llms.txt'},
                {
                    page: 'en/nested/page',
                    url: `${baseHref}en/nested/llms.txt`,
                    markdownUrl: baseHref ? `${baseHref}en/nested/llms.txt` : 'llms.txt',
                },
            ]) {
                const markdown = await readFile(join(modeOutputPath, `${page}.md`), 'utf8');
                const companion = await readFile(
                    join(`${modeOutputPath}-html`, `${page}.md`),
                    'utf8',
                );
                const html = await readFile(join(`${modeOutputPath}-html`, `${page}.html`), 'utf8');
                for (const content of [markdown, companion]) {
                    expect(content).toContain(`href: ${markdownUrl}\n    rel: describedby`);
                }
                const describedby = html.match(/<link\b[^>]*rel="describedby"[^>]*>/)?.[0];
                expect(describedby).toContain(`href="${url}"`);
            }
        },
    );

    test('TOC URL overrides remain active with project generation disabled', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/llms-toc');
        const disabledOutputPath = `${outputPath}-disabled`;
        await TestAdapter.testBuildPass(inputPath, disabledOutputPath, {
            args: `-c ${join(inputPath, 'disabled.yfm')}`,
        });

        for (const directory of [disabledOutputPath, `${disabledOutputPath}-html`]) {
            await expect(access(join(directory, 'en/llms.txt'))).rejects.toThrow();
            const english = await readFile(join(directory, 'en/index.md'), 'utf8');
            const russian = await readFile(join(directory, 'ru/index.md'), 'utf8');
            const nested = await readFile(join(directory, 'en/nested/page.md'), 'utf8');
            expect(english).toContain('href: https://example.com/en/llms.txt');
            expect(russian).toContain('href: https://example.com/root/llms.txt');
            expect(nested).not.toContain('rel: describedby');
            if (directory.endsWith('-html')) {
                const englishHtml = await readFile(join(directory, 'en/index.html'), 'utf8');
                const russianHtml = await readFile(join(directory, 'ru/index.html'), 'utf8');
                const nestedHtml = await readFile(join(directory, 'en/nested/page.html'), 'utf8');
                expect(englishHtml).toContain(
                    'rel="describedby" href="https://example.com/en/llms.txt"',
                );
                expect(russianHtml).toContain(
                    'rel="describedby" href="https://example.com/root/llms.txt"',
                );
                expect(nestedHtml).not.toContain('rel="describedby"');
            }
        }
    });

    test('llms-full.txt respects --llms-full-max-size limit', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/llms');

        // Set a very small limit (1K) — after the first article
        // adding should stop, YFM022 is logged as info
        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: true,
            md2html: false,
            args: '--llms --llms-full-max-size 1K',
        });

        // Verify that llms-full.txt exists and its size does not exceed the limit
        const fullContent = await readFile(join(outputPath, 'llms-full.txt'), 'utf8');
        const fullSize = Buffer.byteLength(fullContent, 'utf8');

        // The file should contain the title and at most one article
        expect(fullContent).toContain('# My Product');
        expect(fullSize).toBeLessThanOrEqual(1024);
    });

    test('llms-full.txt respects llms.llmsFullMaxSize from .yfm config', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/llms-max-size');

        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: true,
            md2html: false,
            args: '--llms',
        });

        // Verify that llms-full.txt exists and its size does not exceed the 2K limit
        const fullContent = await readFile(join(outputPath, 'llms-full.txt'), 'utf8');
        const fullSize = Buffer.byteLength(fullContent, 'utf8');

        expect(fullContent).toContain('# My Product');
        expect(fullSize).toBeLessThanOrEqual(2 * 1024);
    });
});
