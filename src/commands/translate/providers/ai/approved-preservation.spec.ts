import type {AITranslationConfig} from './index';
import type {LLMClient} from './clients/types';

import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {seedTranslations} from '../../commands/seed';

import {Provider} from './provider';
import {FRAGMENT_SEPARATOR, splitFragments} from './prompts';

const directories: string[] = [];
afterEach(() => {
    for (const directory of directories.splice(0)) {
        rmSync(directory, {recursive: true, force: true});
    }
});

describe('approved translation preservation', () => {
    it('translates added releases while preserving the existing introduction and link padding', async () => {
        const directory = mkdtempSync(join(tmpdir(), 'approved-release-regression-'));
        directories.push(directory);
        const input = join(directory, 'input');
        const output = join(directory, 'output');
        const cacheDir = join(directory, 'cache');
        mkdirSync(join(input, 'en'), {recursive: true});
        mkdirSync(join(input, 'ru'), {recursive: true});

        const introduction =
            '## Server\n\nAll components are released as docker images.\n\n**Releases:**\n\n';
        const oldSource =
            '{% cut "**1.0**" %}\n\n- Fix the handler, [abc123](https://example.com/commit/abc123).\n\n{% endcut %}\n';
        const unseededRelease = '{% cut "**2.0**" %}\n\n- New feature 2.0.\n\n{% endcut %}\n\n';
        const approved =
            '## Сервер\n\nВсе компоненты поставляются в виде docker-образов.\n\n**Релизы:**\n\n{% cut "**1.0**" %}\n\n- Исправление обработчика, [abc123]( https://example.com/commit/abc123).\n\n{% endcut %}\n';
        writeFileSync(join(input, 'en/page.md'), introduction + unseededRelease + oldSource);
        writeFileSync(join(input, 'ru/page.md'), approved);
        await seedTranslations({
            input: input as AbsolutePath,
            files: ['en/page.md'],
            sourceLanguage: 'en',
            targetLanguage: 'ru',
            cacheDir: cacheDir as AbsolutePath,
        });
        const addedRelease = '{% cut "**3.0**" %}\n\n- New feature 3.0.\n\n{% endcut %}\n\n';
        writeFileSync(
            join(input, 'en/page.md'),
            introduction + addedRelease + unseededRelease + oldSource,
        );

        const client: LLMClient = {
            name: 'preservation-fixture',
            complete: vi.fn(async (messages) => ({
                text: splitFragments(messages[messages.length - 1].content)
                    .map((fragment) =>
                        fragment
                            .replace('New feature', 'Новая возможность')
                            .replace(
                                'All components are released as docker images.',
                                'Все компоненты выпускаются в виде Docker-образов.',
                            ),
                    )
                    .join(`\n${FRAGMENT_SEPARATOR}\n`),
            })),
        };
        const provider = new Provider(() => client, {} as never);
        Object.assign(provider, {
            logger: {
                translate: vi.fn(),
                translated: vi.fn(),
                request: vi.fn(),
                stat: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
                info: vi.fn(),
            },
        });
        await provider.translate(['en/page.md'], {
            input,
            output,
            cacheDir,
            source: {language: 'en', locale: 'US'},
            target: [{language: 'ru', locale: 'RU'}],
            vars: {},
            dryRun: false,
            model: 'fixture',
            userPrompt: '{{fragments}}',
            promptMode: 'append',
            glossaryPairs: [],
            temperature: 0,
            maxOutputTokens: 1000,
            maxBatchTokens: 3000,
            maxConcurrency: 1,
            retry: 0,
            memoryHints: false,
        } as unknown as AITranslationConfig);

        const expected =
            '## Сервер\n\nВсе компоненты поставляются в виде docker-образов.\n\n**Релизы:**\n\n{% cut "**3.0**" %}\n\n- Новая возможность 3.0.\n\n{% endcut %}\n\n{% cut "**2.0**" %}\n\n- Новая возможность 2.0.\n\n{% endcut %}\n\n{% cut "**1.0**" %}\n\n- Исправление обработчика, [abc123]( https://example.com/commit/abc123).\n\n{% endcut %}\n';
        expect(readFileSync(join(output, 'ru/page.md'), 'utf8')).toBe(expected);
        expect(
            vi
                .mocked(client.complete)
                .mock.calls.flatMap(([messages]) =>
                    splitFragments(messages[messages.length - 1].content),
                ),
        ).toEqual(['3.0', 'New feature 3.0.', '2.0', 'New feature 2.0.']);
    });
});

const copiedSource =
    '- [Включение шифрования на существующем кластере](#existing)\n\n#### Включение шифрования на существующем кластере {#existing}\n\nОбычный текст.\n';
const copiedTarget =
    '- [Enabling encryption on an existing cluster](#existing)\n\n#### Configuring encryption on an existing cluster {#existing}\n\n**Approved wording.**  \n';

async function translateCopy(
    options: {
        source?: string;
        oldSource?: string;
        oldTarget?: string;
        code?: 'no' | 'adaptive';
        ambiguous?: boolean;
        seedVars?: Hash;
        vars?: Hash;
    } = {},
) {
    const directory = mkdtempSync(join(tmpdir(), 'approved-copy-regression-'));
    directories.push(directory);
    const input = join(directory, 'input');
    const output = join(directory, 'output');
    const cacheDir = join(directory, 'cache');
    for (const [path, text] of Object.entries({
        'ru/old.md': options.oldSource || copiedSource,
        'en/old.md': options.oldTarget || copiedTarget,
        ...(options.ambiguous
            ? {
                  'ru/other.md': copiedSource,
                  'en/other.md': copiedTarget.replace('Configuring', 'Setting up'),
              }
            : {}),
    })) {
        mkdirSync(dirname(join(input, path)), {recursive: true});
        writeFileSync(join(input, path), text);
    }
    await seedTranslations({
        input: input as AbsolutePath,
        files: options.ambiguous ? ['ru/old.md', 'ru/other.md'] : ['ru/old.md'],
        sourceLanguage: 'ru',
        targetLanguage: 'en',
        vars: options.seedVars || {},
        code: options.code,
        cacheDir: cacheDir as AbsolutePath,
    });
    writeFileSync(join(input, 'ru/copied.md'), options.source || options.oldSource || copiedSource);
    // A move must work after the original file has disappeared from the input.
    rmSync(join(input, 'ru/old.md'));
    const client: LLMClient = {
        name: 'copy-fixture',
        complete: vi.fn(async (messages) => ({
            text: splitFragments(messages[messages.length - 1].content)
                .map((fragment) =>
                    fragment
                        .replace('Новое описание.', 'New description.')
                        .replace('Обычный текст.', 'Plain wording.'),
                )
                .join(`\n${FRAGMENT_SEPARATOR}\n`),
        })),
    };
    const provider = new Provider(() => client, {} as never);
    Object.assign(provider, {
        logger: Object.fromEntries(
            ['translate', 'translated', 'request', 'stat', 'warn', 'error', 'info'].map((key) => [
                key,
                vi.fn(),
            ]),
        ),
    });
    await provider.translate(['ru/copied.md'], {
        input,
        output,
        cacheDir,
        report: join(directory, 'report.json'),
        source: {language: 'ru', locale: 'RU'},
        target: [{language: 'en', locale: 'US'}],
        vars: options.vars || {},
        code: options.code,
        dryRun: false,
        model: 'fixture',
        userPrompt: '{{fragments}}',
        promptMode: 'append',
        glossaryPairs: [],
        temperature: 0,
        maxOutputTokens: 1000,
        maxBatchTokens: 3000,
        maxConcurrency: 1,
        retry: 0,
        memoryHints: false,
    } as unknown as AITranslationConfig);
    return {
        text: readFileSync(join(output, 'en/copied.md'), 'utf8'),
        requests: vi.mocked(client.complete).mock.calls,
        report: JSON.parse(readFileSync(join(directory, 'report.json'), 'utf8')),
    };
}

describe('exact copied translation preservation', () => {
    it('keeps occurrence-specific headings and approved formatting byte for byte after a move', async () => {
        const result = await translateCopy();
        expect(result.text).toBe(copiedTarget);
        expect(result.requests).toHaveLength(0);
    });

    it.each([
        ['inline directive', 'Обычный текст. :no-translate[FORMAT-A]\n', ':no-translate[FORMAT-A]'],
        [
            'leaf directive',
            'Обычный текст.\n\n::no-translate[FORMAT-A]\n',
            '::no-translate[FORMAT-A]',
        ],
        [
            'block directive',
            'Обычный текст.\n\n:::no-translate\nFORMAT-A\n:::\n',
            ':::no-translate\nFORMAT-A\n:::',
        ],
        [
            'nested brackets',
            'Обычный текст. :no-translate[FORMAT [v2]]\n',
            ':no-translate[FORMAT [v2]]',
        ],
        [
            'wide-table cell',
            '#|\n||:no-translate[**FORMAT-A**]|Обычный текст.||\n|#\n',
            ':no-translate[**FORMAT-A**]',
        ],
    ])(
        'restores a missing protected %s instead of copying the incomplete target',
        async (_name, source, protectedText) => {
            const result = await translateCopy({
                oldSource: source,
                oldTarget: 'Plain wording.\n',
            });

            expect(result.text).toContain(protectedText);
            expect(result.text).toContain('Plain wording.');
        },
    );

    it.each([
        ['link destination', '[Plain wording.](https://example.test/FORMAT-A)\n'],
        ['comment', 'Plain wording.\n\n<!-- FORMAT-A -->\n'],
        ['different paragraph', 'Plain wording.\n\nFORMAT-A\n'],
        ['different line', 'Plain wording.\nFORMAT-A\n'],
        ['different identifier', 'Plain wording. FORMAT-AB\n'],
    ])(
        'restores a protected term found in the old target only in a %s',
        async (_type, oldTarget) => {
            const result = await translateCopy({
                oldSource: 'Обычный текст. :no-translate[FORMAT-A]\n',
                oldTarget,
            });

            expect(result.text).toContain(':no-translate[FORMAT-A]');
        },
    );

    it('preserves a protected block inside a quote when reusing the complete target', async () => {
        const block = '> :::no-translate\n> FORMAT-A\n> FORMAT-B\n> :::\n';
        const result = await translateCopy({
            oldSource: 'Обычный текст.\n\n' + block,
            oldTarget: '**Approved phrasing.**\n\n' + block,
        });

        expect(result.text).toBe('**Approved phrasing.**\n\n' + block);
        expect(result.requests).toHaveLength(0);
    });

    it('preserves a complete approved copy whose protected term is already unwrapped', async () => {
        const result = await translateCopy({
            oldSource: 'Обычный текст. :no-translate[FORMAT-A]\n',
            oldTarget: '**Approved phrasing.** FORMAT-A\n',
        });

        expect(result.text).toBe('**Approved phrasing.** FORMAT-A\n');
        expect(result.requests).toHaveLength(0);
    });

    it('does not count the unprotected mention as the restored protected occurrence', async () => {
        const result = await translateCopy({
            oldSource: 'Обычный текст. FORMAT-A и :no-translate[FORMAT-A]\n',
            oldTarget: 'Plain wording. FORMAT-A\n',
        });

        expect(result.text).toContain(':no-translate[FORMAT-A]');
    });

    it('preserves the approved copy when its protected text is in a disabled condition', async () => {
        const result = await translateCopy({
            oldSource:
                'Обычный текст.\n\n{% if feature %}\n\n:no-translate[FORMAT-A]\n\n{% endif %}\n',
            oldTarget: '**Approved phrasing.**\n',
            seedVars: {feature: false},
            vars: {feature: false},
        });

        expect(result.text).toBe('**Approved phrasing.**\n');
        expect(result.requests).toHaveLength(0);
    });

    it('preserves approved code containing an example directive', async () => {
        const result = await translateCopy({
            oldSource: '```text\n:no-translate[example]\n```\n',
            oldTarget: '```text\napproved example\n```\n',
            code: 'no',
        });

        expect(result.text).toBe('```text\napproved example\n```\n');
        expect(result.requests).toHaveLength(0);
    });

    it('does not copy the whole approved target when a source sentence changed', async () => {
        const result = await translateCopy({
            source: copiedSource.replace('Обычный текст.', 'Новое описание.'),
        });
        expect(result.text).toContain('New description.');
        expect(result.text).not.toContain('Approved wording.');
        expect(result.requests.length).toBeGreaterThan(0);
    });

    it('does not restore old target markup in a copied file with added text', async () => {
        const result = await translateCopy({source: copiedSource + '\nНовое описание.\n'});
        expect(result.text).toContain('New description.');
        expect(result.text).not.toContain('**Approved wording.**');
    });

    it('does not choose between different approved translations of identical source files', async () => {
        const result = await translateCopy({ambiguous: true});
        expect(result.text).not.toBe(copiedTarget);
        expect(result.text).not.toContain('#### Configuring');
        expect(result.text).not.toContain('#### Setting up');
    });

    it('does not reuse a whole target under different condition variables', async () => {
        const result = await translateCopy({seedVars: {edition: 'old'}, vars: {edition: 'new'}});
        expect(result.text).not.toBe(copiedTarget);
        expect(result.text).not.toContain('**Approved wording.**');
    });
    it('keeps a complete copied target even when its merged prose cannot seed individual units', async () => {
        const result = await translateCopy({
            oldSource: 'Первое. Второе.\n',
            oldTarget: '**Approved merged translation.**\n',
        });
        expect(result.text).toBe('**Approved merged translation.**\n');
        expect(result.requests).toHaveLength(0);
    });

    it('keeps a complete copied target with no extractable units in no code mode', async () => {
        const result = await translateCopy({
            oldSource: '```text\nexample\n```\n',
            oldTarget: '```text\napproved example\n```\n',
            code: 'no',
        });
        expect(result.text).toBe('```text\napproved example\n```\n');
        expect(result.requests).toHaveLength(0);
    });

    it('counts all reused document units in the run report', async () => {
        const result = await translateCopy();
        expect(result.report.totals.units.total).toBe(3);
        expect(result.report.totals.units.fromCache).toBe(3);
        expect(result.report.totals.chars.source).toBeGreaterThan(0);
        expect(result.report.totals.requests.total).toBe(0);
    });
});
