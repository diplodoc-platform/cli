import type {TranslateLogger} from '../../logger';
import type {AITranslationConfig} from './index';
import type {LLMClient} from './clients/types';
import type {Defer} from './utils';

import {existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, expect, it, vi} from 'vitest';
import {compose, extract} from '@diplodoc/translation';

import {createTargetStat} from '../../report';
import {markTableTitle} from '../../utils/table-title';

import {
    Provider,
    extractTitle,
    healCached,
    makeStore,
    makeTranslator,
    normalizeCached,
    untranslatedMarker,
    unwrapUnit,
} from './provider';
import {
    DEFAULT_SYSTEM_PROMPT,
    DEFAULT_USER_PROMPT,
    FRAGMENT_SEPARATOR,
    splitFragments,
} from './prompts';
import {
    LLMAuthError,
    LLMRateLimitError,
    LLMRequestError,
    SeedStore,
    TranslationStore,
    cacheFingerprint,
    estimateTokens,
    seedFilePath,
} from './utils';

type FakeComplete = (fragments: string[], call: number) => string[] | Error;

// The `{{fragments}}` user prompt makes the user message contain exactly
// the joined fragments, so the fake client can parse them back.
function makeClient(complete: FakeComplete) {
    let call = 0;

    const client: LLMClient = {
        name: 'fake',
        complete: vi.fn(async (messages) => {
            const fragments = splitFragments(messages[messages.length - 1].content);
            const result = complete(fragments, call++);

            if (result instanceof Error) {
                throw result;
            }

            return {text: result.join(`\n${FRAGMENT_SEPARATOR}\n`)};
        }),
    };

    return client;
}

function makeParams(
    client: LLMClient,
    config: Partial<AITranslationConfig> = {},
    store?: TranslationStore,
    fallbackClient?: LLMClient,
) {
    const warn = vi.fn();
    const request = vi.fn();
    const stat = createTargetStat();
    const cache = new Map<string, Defer>();

    return {
        params: {
            store,
            client,
            fallbackClient,
            config: {
                userPrompt: '{{fragments}}',
                promptMode: 'append',
                glossaryPairs: [],
                temperature: 0,
                maxOutputTokens: 100,
                maxBatchTokens: 20,
                maxConcurrency: 2,
                retry: 0,
                dryRun: false,
                ...config,
            } as AITranslationConfig,
            sourceLanguage: 'ru',
            targetLanguage: 'en',
            cache,
            stat,
            logger: {warn, request} as unknown as TranslateLogger,
        },
        warn,
        request,
        stat,
        cache,
    };
}

const translated = (fragments: string[]) => fragments.map((text) => `T:${text}`);

// A bold opening the line leaves its markers in the skeleton, so the unit
// only carries the closing tag - see `stripAddedMarkup`.
const BOLD_CLOSE = '<x ctype="bold_close" equiv-text="**" id="x-1"/>';
const CODE_OPEN = '<x ctype="code_open" equiv-text="`" id="x-1"/>';
const CODE_CLOSE = '<x ctype="code_close" equiv-text="`" id="x-2"/>';

const wrap = (text: string) => `<source xml:space="preserve">${text}</source>`;
const codeWrap = (text: string) =>
    `<source data-yfm-context="code" xml:space="preserve">${text}</source>`;

// Links as `extract` leaves them in a unit: contained in the fragment, and
// crossing its edge, where `]`, `(`, the address and `)` stand side by side.
const COMMIT = 'https://github.com/ytsaurus/ytsaurus/commit/8013fee';
const ISSUE = 'https://github.com/ytsaurus/ytsaurus/issues/930';
const LINK_OPEN = `<g ctype="link" equiv-text="[{{text}}](${COMMIT})" id="g-1" x-begin="[" x-end="](${COMMIT})">`;
const LINK_TAIL =
    '<x ctype="link_text_part_close" equiv-text="]" id="x-1"/>' +
    '<x ctype="link_attributes_part_open" equiv-text="(" id="x-2"/>' +
    `<x ctype="link_attributes_href" equiv-text="${ISSUE}" id="x-3"/>` +
    '<x ctype="link_attributes_part_close" equiv-text=")" id="x-4"/>';
// What the model gets for LINK_TAIL.
const LINK_TAIL_MASKED = '<x ctype="link_text_part_close" id="x-1"/>';
// The address gpt-5.6-sol wrote for the commit link.
const BROKEN_COMMIT = 'https://github.com/ytsaurus/ytsaurus/ytsaurus/commit/8013fee';

function makeFullClient() {
    const examples: Record<string, string> = {
        Заголовок: 'Title',
        'Привет, мир.': 'Hello, world.',
        'Яндекс Формы': 'Yandex Forms',
        Почта: 'Mail',
    };
    return {
        name: 'fake',
        complete: vi.fn(async (messages: {role: string; content: string}[]) => {
            // Judge requests are recognized by the reviewer system prompt.
            if (messages[0].content.includes('strict reviewer')) {
                const count = (messages[1].content.match(/^\[\d+\]$/gm) || []).length;
                const scores = Array.from({length: count}, (_, i) => ({
                    index: i + 1,
                    score: 50 + i,
                    issue: 'test issue',
                }));
                return {text: JSON.stringify(scores)};
            }

            const fragments = splitFragments(messages[messages.length - 1].content);
            return {
                text: fragments
                    .map((text) => examples[text] ?? 'T:' + text)
                    .join(`\n${FRAGMENT_SEPARATOR}\n`),
            };
        }),
    } as LLMClient;
}

describe('translate ai provider', () => {
    describe('Provider.translate', () => {
        it('rejects an approved seed that duplicates a protected OpenAPI link label', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-openapi-seed-'));
            const input = join(root, 'docs') as AbsolutePath;
            const output = join(root, 'out') as AbsolutePath;
            const cacheDir = join(root, 'cache') as AbsolutePath;
            const file = 'ru/api.yaml';
            const source = wrap('Формат ключа');
            const approved = wrap(
                '[Key format <x ctype="no_translate_inline" equiv-text=":no-translate[UUID]" id="x-1"/>]',
            );
            const seeds = new SeedStore(seedFilePath(cacheDir, 'ru', 'en'));
            seeds.record(file, [[source, approved]]);
            seeds.flush();

            mkdirSync(join(input, 'ru'), {recursive: true});
            writeFileSync(
                join(input, file),
                JSON.stringify({
                    openapi: '3.0.3',
                    info: {
                        title: 'API',
                        version: '1.0.0',
                        description: '[Формат ключа :no-translate[UUID]](*uuid)',
                    },
                    paths: {},
                }),
            );

            const client = makeClient((fragments) =>
                fragments.map((fragment) => fragment.replace('Формат ключа', 'Key format')),
            );
            const provider = new Provider(() => client, {} as never);
            Object.assign(provider, {
                logger: {
                    translate: vi.fn(),
                    translated: vi.fn(),
                    request: vi.fn(),
                    stat: vi.fn(),
                    warn: vi.fn(),
                    error: vi.fn(),
                },
            });
            const {params} = makeParams(client);
            await provider.translate([file], {
                ...params.config,
                input,
                output,
                cacheDir,
                model: 'fixture',
                source: {language: 'ru', locale: 'RU'},
                target: [{language: 'en', locale: 'US'}],
                vars: {},
            });

            expect(readFileSync(join(output, 'en', 'api.yaml'), 'utf8')).toContain(
                '[Key format :no-translate[UUID]](*uuid)',
            );
            expect(client.complete).toHaveBeenCalled();
        });

        it('should translate files end to end and write a judge report', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-e2e-'));
            const input = join(root, 'docs');
            const output = join(root, 'out');
            mkdirSync(join(input, 'ru'), {recursive: true});
            writeFileSync(join(input, 'ru', 'test.md'), '# Заголовок\n\nПривет, мир.\n');

            const client = makeFullClient();
            const provider = new Provider(() => client, {} as never);
            const logger = {
                translate: vi.fn(),
                translated: vi.fn(),
                request: vi.fn(),
                stat: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
            };
            Object.assign(provider, {logger});

            await provider.translate(['ru/test.md'], {
                input,
                output,
                source: {language: 'ru', locale: 'RU'},
                target: [{language: 'en', locale: 'US'}],
                vars: {},
                dryRun: false,
                judge: true,
                judgeThreshold: 80,
                userPrompt: '{{fragments}}',
                promptMode: 'append',
                glossaryPairs: [],
                temperature: 0,
                maxOutputTokens: 200,
                maxBatchTokens: 100,
                maxConcurrency: 2,
                retry: 0,
            } as unknown as AITranslationConfig);

            const result = readFileSync(join(output, 'en', 'test.md'), 'utf8');
            expect(result).toContain('Title');
            expect(result).toContain('Hello, world.');
            expect(logger.error).not.toHaveBeenCalled();

            const report = JSON.parse(
                readFileSync(join(output, 'translate-quality.en.json'), 'utf8'),
            );
            expect(report.scored).toBeGreaterThan(0);
            expect(report.low).toBeGreaterThan(0);
            expect(logger.warn).toHaveBeenCalledWith('ru/test.md', expect.stringContaining('/100'));
        });

        it('should translate page-constructor cards around liquid conditions and report blocks left untranslated', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-pc-'));
            const input = join(root, 'docs');
            const output = join(root, 'out');
            mkdirSync(join(input, 'ru'), {recursive: true});
            writeFileSync(
                join(input, 'ru', 'test.md'),
                [
                    '::: page-constructor',
                    'blocks:',
                    '  - type: card-layout-block',
                    '    children:',
                    '      - type: basic-card',
                    '        title: Яндекс Формы',
                    '',
                    '        {% if distr != "on-prem" %}',
                    '      - type: basic-card',
                    '        title: Почта',
                    '        {% endif %}',
                    ':::',
                    '',
                    '::: page-constructor',
                    'blocks:',
                    '  - type: basic-card',
                    "    title: {% if distr == 'saas' %}Формы{% endif %}",
                    ':::',
                    '',
                ].join('\n'),
            );

            const provider = new Provider(() => makeFullClient(), {} as never);
            const logger = {
                translate: vi.fn(),
                translated: vi.fn(),
                request: vi.fn(),
                stat: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
            };
            Object.assign(provider, {logger});

            await provider.translate(['ru/test.md'], {
                input,
                output,
                source: {language: 'ru', locale: 'RU'},
                target: [{language: 'en', locale: 'US'}],
                vars: {},
                dryRun: false,
                userPrompt: '{{fragments}}',
                promptMode: 'append',
                glossaryPairs: [],
                temperature: 0,
                maxOutputTokens: 200,
                maxBatchTokens: 100,
                maxConcurrency: 2,
                retry: 0,
                report: join(root, 'report.json'),
            } as unknown as AITranslationConfig);

            const result = readFileSync(join(output, 'en', 'test.md'), 'utf8');
            expect(result).toContain('        title: Yandex Forms\n');
            expect(result).toContain(
                '        {% if distr != "on-prem" %}\n' +
                    '      - type: basic-card\n' +
                    '        title: Mail\n' +
                    '        {% endif %}\n',
            );
            expect(result).toContain("    title: {% if distr == 'saas' %}Формы{% endif %}\n");
            expect(logger.warn).toHaveBeenCalledTimes(1);
            expect(logger.warn).toHaveBeenCalledWith(
                'ru/test.md',
                expect.stringMatching(/^page-constructor block at line 14 is left untranslated: /),
            );
            expect(logger.error).not.toHaveBeenCalled();

            // The file is written, but the run is partial.
            const report = JSON.parse(readFileSync(join(root, 'report.json'), 'utf8'));
            expect(report.status).toBe('partial');
            expect(report.totals.files).toEqual({translated: 1, failed: 0, retried: 0, partial: 1});
            expect(report.errors).toEqual([
                {
                    target: 'en',
                    path: 'ru/test.md',
                    code: 'EXTRACT_WARNING',
                    message: expect.stringMatching(
                        /^page-constructor block at line 14 is left untranslated: /,
                    ),
                },
            ]);
        });

        it('should write a machine-readable run report when configured', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-report-'));
            const input = join(root, 'docs');
            const output = join(root, 'out');
            mkdirSync(join(input, 'ru'), {recursive: true});
            writeFileSync(join(input, 'ru', 'test.md'), '# Заголовок\n\nПривет, мир.\n');

            const inner = makeFullClient();
            const client: LLMClient = {
                name: 'fake',
                complete: vi.fn(async (messages, options) => {
                    const result = await inner.complete(messages, options);
                    return {...result, usage: {inputTokens: 10, outputTokens: 12}};
                }),
            };

            const reportPath = join(root, 'stats', 'report.json');
            const provider = new Provider(() => client, {} as never);
            const logger = {
                translate: vi.fn(),
                translated: vi.fn(),
                request: vi.fn(),
                stat: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
                skipped: vi.fn(),
            };
            Object.assign(provider, {logger});

            await provider.skip([['not-matched', 'ru/skipped.md']]);
            await provider.translate(['ru/test.md'], {
                provider: 'openai',
                model: 'test-model',
                input,
                output,
                source: {language: 'ru', locale: 'RU'},
                target: [{language: 'en', locale: 'US'}],
                vars: {},
                dryRun: false,
                judge: true,
                judgeThreshold: 80,
                userPrompt: '{{fragments}}',
                promptMode: 'append',
                glossaryPairs: [],
                temperature: 0,
                maxOutputTokens: 200,
                maxBatchTokens: 100,
                maxConcurrency: 2,
                retry: 0,
                report: reportPath,
            } as unknown as AITranslationConfig);

            const report = JSON.parse(readFileSync(reportPath, 'utf8'));

            expect(report.schemaVersion).toBe(1);
            expect(report.status).toBe('success');
            expect(report.provider).toBe('openai');
            expect(report.model).toBe('test-model');
            expect(report.fallbackUsed).toBe(false);
            expect(report.dryRun).toBe(false);
            expect(report.sourceLanguage).toBe('ru');
            expect(report.targetLanguages).toEqual(['en']);
            expect(report.files).toEqual({selected: 1, skipped: 1});
            expect(report.durationMs).toBeGreaterThanOrEqual(0);
            expect(report.errors).toEqual([]);

            const target = report.targets[0];
            expect(target.language).toBe('en');
            expect(target.files.translated).toBe(1);
            expect(target.units.total).toBe(2);
            expect(target.units.translated).toBe(2);
            expect(target.chars.source).toBeGreaterThan(0);
            expect(target.chars.translated).toBeGreaterThan(0);
            expect(target.tokens.input).toBeGreaterThan(0);
            expect(target.tokens.output).toBeGreaterThan(0);
            expect(target.cache).toEqual({
                enabled: false,
                hits: 0,
                misses: 0,
                hitRate: null,
                hints: 0,
            });
            expect(target.judge.scored).toBe(2);
            expect(target.judge.threshold).toBe(80);
            expect(target.judge.belowThreshold).toBe(2);
            expect(Object.keys(target.judge.distribution)).toHaveLength(11);

            expect(logger.stat).toHaveBeenCalledWith(expect.stringContaining('run success'));
        });

        it('reports every written file that keeps an untranslated model unit as partial', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-partial-'));
            const input = join(root, 'docs');
            const output = join(root, 'out');
            const reportPath = join(root, 'report.json');
            mkdirSync(join(input, 'ru'), {recursive: true});
            writeFileSync(join(input, 'ru', 'first.md'), 'Текст для повтора.\n');
            writeFileSync(join(input, 'ru', 'second.md'), 'Текст для повтора.\n');
            writeFileSync(join(input, 'ru', 'complete.md'), 'Готовый текст.\n');
            const client = makeClient((fragments) =>
                fragments.map((part) => part.replace('Готовый текст.', 'Complete text.')),
            );
            const provider = new Provider(() => client, {} as never);
            Object.assign(provider, {
                logger: {
                    translate: vi.fn(),
                    translated: vi.fn(),
                    request: vi.fn(),
                    stat: vi.fn(),
                    warn: vi.fn(),
                    error: vi.fn(),
                },
            });

            await provider.translate(['ru/first.md', 'ru/second.md', 'ru/complete.md'], {
                input,
                output,
                source: {language: 'ru', locale: 'RU'},
                target: [{language: 'en', locale: 'US'}],
                vars: {},
                dryRun: false,
                userPrompt: '{{fragments}}',
                promptMode: 'append',
                glossaryPairs: [],
                temperature: 0,
                maxOutputTokens: 200,
                maxBatchTokens: 100,
                maxConcurrency: 2,
                retry: 0,
                report: reportPath,
            } as unknown as AITranslationConfig);

            expect(readFileSync(join(output, 'en', 'first.md'), 'utf8')).toContain(
                'Текст для повтора.',
            );
            expect(readFileSync(join(output, 'en', 'second.md'), 'utf8')).toContain(
                'Текст для повтора.',
            );
            expect(readFileSync(join(output, 'en', 'complete.md'), 'utf8')).toContain(
                'Complete text.',
            );
            const report = JSON.parse(readFileSync(reportPath, 'utf8'));
            expect(report.status).toBe('partial');
            expect(report.totals.files).toEqual({translated: 3, failed: 0, retried: 0, partial: 2});
            expect(report.totals.units.untranslated).toBe(1);
            expect(report.errors).toHaveLength(2);
            expect(report.errors).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({path: 'ru/first.md', code: 'UNTRANSLATED_UNITS'}),
                    expect.objectContaining({path: 'ru/second.md', code: 'UNTRANSLATED_UNITS'}),
                ]),
            );
        });

        it('should not double the markup a model puts back around a bold line', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-markup-'));
            const input = join(root, 'docs');
            const output = join(root, 'out');
            mkdirSync(join(input, 'ru'), {recursive: true});
            writeFileSync(join(input, 'ru', 'test.md'), '**Дата релиза: 2026-08-25**\n');

            // The bold wraps the whole line, so its markers live in the
            // skeleton and the fragment is `Дата релиза: 2026-08-25`. The
            // model translates the text and writes the markers back.
            const client: LLMClient = {
                name: 'fake',
                complete: vi.fn(async () => ({text: '**Release date: 2026-08-25**'})),
            };

            const reportPath = join(root, 'report.json');
            const provider = new Provider(() => client, {} as never);
            const logger = {
                translate: vi.fn(),
                translated: vi.fn(),
                request: vi.fn(),
                stat: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
                skipped: vi.fn(),
            };
            Object.assign(provider, {logger});

            await provider.translate(['ru/test.md'], {
                provider: 'openai',
                model: 'test-model',
                input,
                output,
                source: {language: 'ru', locale: 'RU'},
                target: [{language: 'en', locale: 'US'}],
                vars: {},
                dryRun: false,
                userPrompt: '{{fragments}}',
                promptMode: 'append',
                glossaryPairs: [],
                temperature: 0,
                maxOutputTokens: 200,
                maxBatchTokens: 100,
                maxConcurrency: 2,
                retry: 0,
                report: reportPath,
            } as unknown as AITranslationConfig);

            expect(readFileSync(join(output, 'en', 'test.md'), 'utf8')).toBe(
                '**Release date: 2026-08-25**\n',
            );

            // Both runs the model added are cut: the opening and the closing one.
            const report = JSON.parse(readFileSync(reportPath, 'utf8'));
            expect(report.totals.fixes).toEqual({
                markupStripped: 2,
                markupRetried: 0,
                markupDamaged: 0,
                untranslatedRetried: 0,
                untranslatedKept: 0,
            });
            expect(logger.stat).toHaveBeenCalledWith(
                expect.stringContaining('added-markup-stripped: 2'),
            );
        });

        it('should compose links with the source addresses whatever the model writes', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-links-'));
            const input = join(root, 'docs');
            const output = join(root, 'out');
            mkdirSync(join(input, 'ru'), {recursive: true});
            writeFileSync(
                join(input, 'ru', 'test.md'),
                `- Исправлено в [8013fee](${COMMIT}).\n- [Issue](${ISSUE} "Задача") исправлен.\n`,
            );

            // A model that puts an address of its own into every link
            // placeholder it gets.
            const client = makeClient((fragments) =>
                fragments.map((fragment) =>
                    fragment
                        .replace('Исправлено в', 'Fixed in')
                        .replace('исправлен', 'fixed')
                        .replace(
                            / id="/g,
                            ` equiv-text="${BROKEN_COMMIT}" x-end="](${BROKEN_COMMIT})" id="`,
                        ),
                ),
            );
            const provider = new Provider(() => client, {} as never);
            Object.assign(provider, {
                logger: {
                    translate: vi.fn(),
                    translated: vi.fn(),
                    request: vi.fn(),
                    stat: vi.fn(),
                    warn: vi.fn(),
                    error: vi.fn(),
                    skipped: vi.fn(),
                },
            });

            await provider.translate(['ru/test.md'], {
                provider: 'openai',
                model: 'test-model',
                input,
                output,
                source: {language: 'ru', locale: 'RU'},
                target: [{language: 'en', locale: 'US'}],
                vars: {},
                dryRun: false,
                userPrompt: '{{fragments}}',
                promptMode: 'append',
                glossaryPairs: [],
                temperature: 0,
                maxOutputTokens: 200,
                maxBatchTokens: 200,
                maxConcurrency: 2,
                retry: 0,
            } as unknown as AITranslationConfig);

            expect(readFileSync(join(output, 'en', 'test.md'), 'utf8')).toBe(
                `- Fixed in [8013fee](${COMMIT}).\n- [Issue](${ISSUE} "Задача") fixed.\n`,
            );
        });

        it('should record errors in the run report and mark the run partial', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-report-err-'));
            const input = join(root, 'docs');
            const output = join(root, 'out');
            mkdirSync(join(input, 'ru'), {recursive: true});
            writeFileSync(join(input, 'ru', 'test.md'), 'Привет, мир.\n');

            const client: LLMClient = {
                name: 'fake',
                complete: vi.fn(async () => {
                    throw new LLMRateLimitError('Too Many Requests');
                }),
            };

            const reportPath = join(root, 'report.json');
            const provider = new Provider(() => client, {} as never);
            const logger = {
                translate: vi.fn(),
                translated: vi.fn(),
                request: vi.fn(),
                stat: vi.fn(),
                info: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
            };
            Object.assign(provider, {logger});

            await provider.translate(['ru/test.md'], {
                provider: 'openai',
                model: 'test-model',
                input,
                output,
                source: {language: 'ru', locale: 'RU'},
                target: [{language: 'en', locale: 'US'}],
                vars: {},
                dryRun: false,
                judge: false,
                userPrompt: '{{fragments}}',
                promptMode: 'append',
                glossaryPairs: [],
                temperature: 0,
                maxOutputTokens: 200,
                maxBatchTokens: 100,
                maxConcurrency: 2,
                retry: 0,
                report: reportPath,
            } as unknown as AITranslationConfig);

            const report = JSON.parse(readFileSync(reportPath, 'utf8'));

            expect(report.status).toBe('partial');
            expect(report.errors).toEqual([
                {
                    target: 'en',
                    path: 'ru/test.md',
                    code: 'LLM_RATE_LIMIT',
                    message: 'Too Many Requests',
                },
            ]);
            expect(report.targets[0].files.failed).toBe(1);
            expect(report.targets[0].files.retried).toBe(1);
            expect(logger.stat).toHaveBeenCalledWith(expect.stringContaining('run partial'));
        });

        it('should retry files that failed with transient errors after the main pass', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-sweep-'));
            const input = join(root, 'docs');
            const output = join(root, 'out');
            mkdirSync(join(input, 'ru'), {recursive: true});
            writeFileSync(join(input, 'ru', 'test.md'), '# Заголовок\n\nПривет, мир.\n');

            let calls = 0;
            const client: LLMClient = {
                name: 'fake',
                complete: vi.fn(async (messages) => {
                    if (calls++ === 0) {
                        throw new LLMRateLimitError('Too Many Requests');
                    }
                    const fragments = splitFragments(messages[messages.length - 1].content);
                    return {
                        text: fragments
                            .map((text) => 'T:' + text)
                            .join(`\n${FRAGMENT_SEPARATOR}\n`),
                    };
                }),
            };

            const provider = new Provider(() => client, {} as never);
            const logger = {
                translate: vi.fn(),
                translated: vi.fn(),
                request: vi.fn(),
                stat: vi.fn(),
                info: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
            };
            Object.assign(provider, {logger});

            await provider.translate(['ru/test.md'], {
                input,
                output,
                source: {language: 'ru', locale: 'RU'},
                target: [{language: 'en', locale: 'US'}],
                vars: {},
                dryRun: false,
                judge: false,
                userPrompt: '{{fragments}}',
                promptMode: 'append',
                glossaryPairs: [],
                temperature: 0,
                maxOutputTokens: 200,
                maxBatchTokens: 100,
                maxConcurrency: 2,
                retry: 0,
            } as unknown as AITranslationConfig);

            const result = readFileSync(join(output, 'en', 'test.md'), 'utf8');
            expect(result).toContain('T:Привет, мир.');
            expect(logger.error).not.toHaveBeenCalled();
            expect(logger.warn).toHaveBeenCalledWith(
                'ru/test.md',
                expect.stringContaining('retried after the main pass'),
            );
        });

        it('should translate through the fallback model when the primary keeps failing', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-fallback-'));
            const input = join(root, 'docs');
            const output = join(root, 'out');
            mkdirSync(join(input, 'ru'), {recursive: true});
            writeFileSync(join(input, 'ru', 'test.md'), '# Заголовок\n\nПривет, мир.\n');

            const primary: LLMClient = {
                name: 'fake',
                complete: vi.fn(async () => {
                    throw new LLMRateLimitError('Too Many Requests');
                }),
            };
            const fallback = makeFullClient();
            const factory = vi.fn((config: AITranslationConfig) =>
                config.model === 'reserve' ? fallback : primary,
            );

            const provider = new Provider(factory, {} as never);
            const logger = {
                translate: vi.fn(),
                translated: vi.fn(),
                request: vi.fn(),
                stat: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
            };
            Object.assign(provider, {logger});

            await provider.translate(['ru/test.md'], {
                input,
                output,
                source: {language: 'ru', locale: 'RU'},
                target: [{language: 'en', locale: 'US'}],
                vars: {},
                dryRun: false,
                judge: false,
                model: 'main',
                fallbackModel: 'reserve',
                userPrompt: '{{fragments}}',
                promptMode: 'append',
                glossaryPairs: [],
                temperature: 0,
                maxOutputTokens: 200,
                maxBatchTokens: 100,
                maxConcurrency: 2,
                retry: 0,
                rateLimitRetry: 0,
            } as unknown as AITranslationConfig);

            const result = readFileSync(join(output, 'en', 'test.md'), 'utf8');
            expect(result).toContain('Hello, world.');
            expect(logger.error).not.toHaveBeenCalled();
            expect(logger.warn).toHaveBeenCalledWith(
                'ru/test.md',
                expect.stringContaining('fallback model'),
            );
            expect(logger.stat).toHaveBeenCalledWith(
                expect.stringContaining('fallback-requests: 1'),
            );
        });

        it('should warn once when the model refused temperature', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-temp-'));
            const input = join(root, 'docs');
            const output = join(root, 'out');
            mkdirSync(join(input, 'ru'), {recursive: true});
            writeFileSync(join(input, 'ru', 'one.md'), 'Привет, мир.\n');
            writeFileSync(join(input, 'ru', 'two.md'), 'Ещё текст.\n');

            const client = {...makeFullClient(), temperatureDropped: true};
            const provider = new Provider(() => client, {} as never);
            const logger = {
                translate: vi.fn(),
                translated: vi.fn(),
                request: vi.fn(),
                stat: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
            };
            Object.assign(provider, {logger});

            await provider.translate(['ru/one.md', 'ru/two.md'], {
                input,
                output,
                source: {language: 'ru', locale: 'RU'},
                target: [{language: 'en', locale: 'US'}],
                vars: {},
                dryRun: false,
                judge: false,
                model: 'main',
                userPrompt: '{{fragments}}',
                promptMode: 'append',
                glossaryPairs: [],
                temperature: 0,
                maxOutputTokens: 200,
                maxBatchTokens: 100,
                maxConcurrency: 1,
                retry: 0,
                rateLimitRetry: 0,
            } as unknown as AITranslationConfig);

            const temperatureWarnings = logger.warn.mock.calls.filter(([, message]) =>
                String(message).includes('temperature'),
            );
            expect(temperatureWarnings).toHaveLength(1);
        });

        it('should build the fallback client on its own endpoint when configured', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-fallback-base-'));
            const input = join(root, 'docs');
            const output = join(root, 'out');
            mkdirSync(join(input, 'ru'), {recursive: true});
            writeFileSync(join(input, 'ru', 'test.md'), 'Привет, мир.\n');

            const factory = vi.fn(() => makeFullClient());

            const provider = new Provider(factory, {} as never);
            Object.assign(provider, {
                logger: {
                    translate: vi.fn(),
                    translated: vi.fn(),
                    request: vi.fn(),
                    stat: vi.fn(),
                    warn: vi.fn(),
                    error: vi.fn(),
                },
            });

            await provider.translate(['ru/test.md'], {
                input,
                output,
                source: {language: 'ru', locale: 'RU'},
                target: [{language: 'en', locale: 'US'}],
                vars: {},
                dryRun: false,
                judge: false,
                model: 'main',
                apiBase: 'https://gateway/anthropic/v1',
                fallbackModel: 'reserve',
                fallbackApiBase: 'https://gateway/openai/v1',
                userPrompt: '{{fragments}}',
                promptMode: 'append',
                glossaryPairs: [],
                temperature: 0,
                maxOutputTokens: 200,
                maxBatchTokens: 100,
                maxConcurrency: 2,
                retry: 0,
                rateLimitRetry: 0,
            } as unknown as AITranslationConfig);

            expect(factory).toHaveBeenCalledWith(
                expect.objectContaining({
                    model: 'main',
                    apiBase: 'https://gateway/anthropic/v1',
                }),
            );
            expect(factory).toHaveBeenCalledWith(
                expect.objectContaining({
                    model: 'reserve',
                    apiBase: 'https://gateway/openai/v1',
                }),
            );
        });

        it('should report files that keep failing on the final retry as errors', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-sweep-'));
            const input = join(root, 'docs');
            const output = join(root, 'out');
            mkdirSync(join(input, 'ru'), {recursive: true});
            writeFileSync(join(input, 'ru', 'test.md'), 'Привет, мир.\n');

            const client: LLMClient = {
                name: 'fake',
                complete: vi.fn(async () => {
                    throw new LLMRateLimitError('Too Many Requests');
                }),
            };

            const provider = new Provider(() => client, {} as never);
            const logger = {
                translate: vi.fn(),
                translated: vi.fn(),
                request: vi.fn(),
                stat: vi.fn(),
                info: vi.fn(),
                warn: vi.fn(),
                error: vi.fn(),
            };
            Object.assign(provider, {logger});

            await provider.translate(['ru/test.md'], {
                input,
                output,
                source: {language: 'ru', locale: 'RU'},
                target: [{language: 'en', locale: 'US'}],
                vars: {},
                dryRun: false,
                judge: false,
                userPrompt: '{{fragments}}',
                promptMode: 'append',
                glossaryPairs: [],
                temperature: 0,
                maxOutputTokens: 200,
                maxBatchTokens: 100,
                maxConcurrency: 2,
                retry: 0,
            } as unknown as AITranslationConfig);

            expect(logger.error).toHaveBeenCalledWith(
                'ru/test.md',
                'Too Many Requests',
                'LLM_RATE_LIMIT',
            );
        });
    });

    describe('extractTitle', () => {
        it('should extract the first H1 from markdown', () => {
            expect(extractTitle('Intro\n\n# Page title\n\n## Sub')).toBe('Page title');
        });

        it('should extract the title field from yaml documents', () => {
            expect(extractTitle({title: 'Toc title', items: []})).toBe('Toc title');
        });

        it('should return undefined when there is no title', () => {
            expect(extractTitle('plain text')).toBeUndefined();
            expect(extractTitle({items: []})).toBeUndefined();
        });
    });

    describe('makeStore', () => {
        it('does not reuse model answers from before literal and edited-prose validation', () => {
            const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-old-policy-'));
            const client = makeClient(translated);
            const config = {
                cacheDir: dir,
                model: 'model',
                promptMode: 'append',
                glossaryPairs: [],
            } as unknown as AITranslationConfig;
            const old = new TranslationStore(
                join(dir, 'fake.model.ru-en.json'),
                cacheFingerprint({
                    provider: 'fake',
                    model: 'model',
                    source: 'ru',
                    target: 'en',
                    promptMode: 'append',
                    defaultSystemPrompt: DEFAULT_SYSTEM_PROMPT,
                    defaultUserPrompt: DEFAULT_USER_PROMPT,
                    glossaryPairs: [],
                }),
            );
            old.set('Важное уточнение: Текст.', 'Важное уточнение: Text.');
            old.flush();
            const current = makeStore(client, config, 'ru', 'en');
            current?.load();
            expect(current?.get('Важное уточнение: Текст.')).toBeUndefined();
        });

        it('should return undefined without cacheDir', () => {
            const client = makeClient(translated);

            expect(makeStore(client, {} as AITranslationConfig, 'ru', 'en')).toBeUndefined();
        });

        it('should create a store file per provider and language pair', async () => {
            const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-store-'));
            const client = makeClient(translated);
            const config = {
                cacheDir: dir,
                model: 'model',
                promptMode: 'append',
                glossaryPairs: [],
            } as unknown as AITranslationConfig;

            const store = makeStore(client, config, 'ru', 'en');

            expect(store).toBeDefined();
            store?.load();
            store?.set('Привет', 'Hello');
            store?.flush();

            const reopened = makeStore(client, config, 'ru', 'en');
            reopened?.load();

            expect(reopened?.get('Привет')).toBe('Hello');
            expect(existsSync(join(dir, 'fake.model.ru-en.json'))).toBe(true);
        });

        it('should sanitize model names in the cache file name', () => {
            const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-store-'));
            const client = makeClient(translated);
            const config = {
                cacheDir: dir,
                model: 'gpt://b1g/yandexgpt/latest',
                promptMode: 'append',
                glossaryPairs: [],
            } as unknown as AITranslationConfig;

            const store = makeStore(client, config, 'ru', 'en');
            store?.load();
            store?.set('Привет', 'Hello');
            store?.flush();

            expect(existsSync(join(dir, 'fake.gpt-b1g-yandexgpt-latest.ru-en.json'))).toBe(true);
        });

        it('should pick up seeds for the language pair from the cache dir', () => {
            const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-store-'));
            const seeds = new SeedStore(seedFilePath(dir, 'ru', 'en'));
            seeds.set('Привет', 'Hello');
            seeds.flush();

            const client = makeClient(translated);
            const config = {
                cacheDir: dir,
                model: 'model',
                promptMode: 'append',
                glossaryPairs: [],
            } as unknown as AITranslationConfig;

            const store = makeStore(client, config, 'ru', 'en');
            store?.load();

            expect(store?.get('Привет')).toBe('Hello');
        });

        it('should keep separate caches per model', () => {
            const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-store-'));
            const client = makeClient(translated);
            const base = {
                cacheDir: dir,
                promptMode: 'append',
                glossaryPairs: [],
            };

            const lite = makeStore(
                client,
                {...base, model: 'lite'} as unknown as AITranslationConfig,
                'ru',
                'en',
            );
            lite?.load();
            lite?.set('Привет', 'Hello');
            lite?.flush();

            const pro = makeStore(
                client,
                {...base, model: 'pro'} as unknown as AITranslationConfig,
                'ru',
                'en',
            );
            pro?.load();
            pro?.set('Привет', 'Hi there');
            pro?.flush();

            // Switching back to the first model must not lose its translations.
            const liteAgain = makeStore(
                client,
                {...base, model: 'lite'} as unknown as AITranslationConfig,
                'ru',
                'en',
            );
            liteAgain?.load();

            expect(liteAgain?.get('Привет')).toBe('Hello');
        });
    });

    describe('unwrapUnit', () => {
        it('should split the xliff source wrapper from the text', () => {
            const unit = '<source xml:space="preserve">Привет, <g id="g-1">мир</g></source>';

            expect(unwrapUnit(unit)).toEqual({
                open: '<source xml:space="preserve">',
                text: 'Привет, <g id="g-1">мир</g>',
                close: '</source>',
            });
        });

        it('should pass plain text through unchanged', () => {
            expect(unwrapUnit('Просто текст')).toEqual({
                open: '',
                text: 'Просто текст',
                close: '',
            });
        });
    });

    describe('untranslatedMarker', () => {
        it('should mark source-script text for cross-script pairs', () => {
            const marker = untranslatedMarker('ru', 'en');

            expect(marker?.test('Привет')).toBe(true);
            expect(marker?.test('Hello')).toBe(false);
        });

        it('should not discriminate a Latin source', () => {
            expect(untranslatedMarker('en', 'ru')).toBeNull();
        });

        it('should not discriminate same-script pairs', () => {
            expect(untranslatedMarker('ru', 'uk')).toBeNull();
        });

        it('should ignore scripts shared with the target', () => {
            const marker = untranslatedMarker('ja', 'zh');

            expect(marker?.test('ドキュメント')).toBe(true);
            expect(marker?.test('文档')).toBe(false);
        });

        it('should disable the check for unknown languages', () => {
            expect(untranslatedMarker('!!', 'en')).toBeNull();
        });
    });

    describe('normalizeCached', () => {
        it('should strip a tilde fence', () => {
            expect(normalizeCached('Исходный текст', '~~~\nПеревод\n~~~')).toBe('Перевод');
        });

        it('should strip fences longer than three characters', () => {
            expect(normalizeCached('Исходный текст', '````\nПеревод\n````')).toBe('Перевод');
            expect(normalizeCached('Исходный текст', '~~~~~\nПеревод\n~~~~~')).toBe('Перевод');
        });

        it('should accept a closing fence longer than the opening one', () => {
            expect(normalizeCached('Исходный текст', '```\nПеревод\n`````')).toBe('Перевод');
        });

        it('should strip fences with an arbitrary info string', () => {
            expect(normalizeCached('Исходный текст', '```js title="a.js"\nПеревод\n```')).toBe(
                'Перевод',
            );
        });

        it('should keep fences nested inside a longer wrapper', () => {
            const stored = '````markdown\nПеревод\n\n```bash\nls\n```\n````';

            expect(normalizeCached('Исходный текст', stored)).toBe('Перевод\n\n```bash\nls\n```');
        });

        it('should keep an unbalanced fence as is', () => {
            const shortClose = '````\nПеревод\n```';
            const otherChar = '```\nПеревод\n~~~';

            expect(normalizeCached('Исходный текст', shortClose)).toBe(shortClose);
            expect(normalizeCached('Исходный текст', otherChar)).toBe(otherChar);
        });

        it('should keep a value without a fence as is', () => {
            expect(normalizeCached('Исходный текст', 'Перевод')).toBe('Перевод');
        });
    });

    describe('healCached', () => {
        const unit = wrap(`Дата релиза:${BOLD_CLOSE} 2026-08-25`);

        it('should cut markup added around a cached fragment', () => {
            const stored = wrap('**Release date:** 2026-08-25');

            expect(healCached(unit, stored)).toEqual({
                text: wrap('Release date:** 2026-08-25'),
                normalized: stored,
                stripped: 1,
            });
        });

        it('should heal a seeded value stored without the wrapper', () => {
            expect(healCached(unit, '**Release date:** 2026-08-25')).toEqual({
                text: wrap('Release date:** 2026-08-25'),
                normalized: wrap('**Release date:** 2026-08-25'),
                stripped: 1,
            });
        });

        it('should keep a cached value the repair cannot make composable', () => {
            // Nowhere to retry from here, so a repair that would leave the
            // fragment without markup it needs must not be applied.
            const stored = wrap('**Дата релиза: 2026-08-25');

            expect(healCached(unit, stored)).toEqual({
                text: stored,
                normalized: stored,
                stripped: 0,
            });
        });

        it('should keep a sound cached value as is', () => {
            const stored = wrap(`Release date:${BOLD_CLOSE} 2026-08-25`);

            expect(healCached(unit, stored)).toEqual({
                text: stored,
                normalized: stored,
                stripped: 0,
            });
        });
    });

    describe('makeTranslator', () => {
        describe.skipIf(
            !(
                'tableTitles' in
                extract('{wide-content title="Имя"}', {
                    source: {language: 'ru', locale: 'RU'},
                    target: {language: 'en', locale: 'US'},
                })
            ),
        )('wide-table title cache validation', () => {
            it.each([false, true])(
                'rejects incompatible cached titles (seeded=%s)',
                async (seeded) => {
                    const dir = mkdtempSync(join(tmpdir(), 'yfm-title-cache-'));
                    const source = markTableTitle(wrap('Имя'));
                    const bad = markTableTitle(wrap('Example } details'));
                    const seeds = new SeedStore(seedFilePath(dir, 'ru', 'en'));
                    if (seeded) {
                        seeds.record('ru/a.md', [[source, bad]]);
                    }
                    const store = new TranslationStore(join(dir, 'store.json'), 'fp', seeds);
                    if (!seeded) {
                        store.set(source, bad);
                    }
                    const client = makeClient(() => ['Table title']);
                    const {params, stat} = makeParams(client, {maxBatchTokens: 1000}, store);
                    expect(await makeTranslator(params)('ru/a.md', [source])).toEqual([
                        markTableTitle(wrap('Table title')),
                    ]);
                    expect(stat.cached).toBe(0);
                    expect(stat.requests).toBe(1);
                },
            );

            it('does not reuse an ordinary prose answer for the same text in a title', async () => {
                const client = makeClient((_, call) => [
                    call === 0 ? 'Owner\'s "x" table' : 'Table title',
                ]);
                const {params, stat} = makeParams(client, {maxBatchTokens: 1000});
                const translate = makeTranslator(params);
                expect(await translate('ru/a.md', [wrap('Имя')])).toEqual([
                    wrap('Owner\'s "x" table'),
                ]);
                expect(await translate('ru/b.md', [markTableTitle(wrap('Имя'))])).toEqual([
                    markTableTitle(wrap('Table title')),
                ]);
                expect(stat.requests).toBe(2);
            });
        });
        it.each([false, true])(
            'preserves source-owned inline literals before generated cache: %s',
            async (cached) => {
                const unit = wrap('limit');
                const client = makeClient(() => ['限制']);
                const store = new TranslationStore(
                    join(mkdtempSync(join(tmpdir(), 'literal-inline-')), 'cache.json'),
                    'fp',
                );
                if (cached) store.set(unit, wrap('限制'));
                const {params, stat} = makeParams(client, {maxBatchTokens: 1000}, store);
                params.targetLanguage = 'zh';
                expect(
                    await makeTranslator(params)('ru/a.md', [unit], {literalUnitIds: new Set([0])}),
                ).toEqual([unit]);
                expect(client.complete).not.toHaveBeenCalled();
                expect(stat.untranslated).toBe(0);
                expect(stat.markupDamaged).toBe(0);
                expect(store.get(unit)).toBe(cached ? wrap('限制') : undefined);
            },
        );

        it.each([
            [true, true],
            [true, false],
            [false, true],
            [false, false],
        ])(
            'preserves only same-file approved inline literals: %s, hints=%s',
            async (sameFile, memoryHints) => {
                const unit = wrap('limit');
                const approved = wrap('ApprovedLimit');
                const dir = mkdtempSync(join(tmpdir(), 'literal-inline-seed-'));
                const seeds = new SeedStore(seedFilePath(dir, 'ru', 'zh'));
                seeds.record(sameFile ? 'ru/a.md' : 'ru/other.md', [[unit, approved]]);
                const store = new TranslationStore(join(dir, 'cache.json'), 'fp', seeds);
                const client = makeClient(() => ['限制']);
                const {params} = makeParams(client, {maxBatchTokens: 1000, memoryHints}, store);
                params.targetLanguage = 'zh';
                expect(
                    await makeTranslator(params)('ru/a.md', [unit], {literalUnitIds: new Set([0])}),
                ).toEqual([sameFile ? approved : unit]);
                expect(client.complete).not.toHaveBeenCalled();
            },
        );

        it('translates prose without sharing its in-flight result with an inline literal', async () => {
            const unit = wrap('limit');
            let sent: string[] = [];
            const client = makeClient((parts) => {
                sent = parts;
                return parts.map(() => '限制');
            });
            const {params} = makeParams(client, {maxBatchTokens: 1000});
            params.targetLanguage = 'zh';
            expect(
                await makeTranslator(params)('ru/a.md', [unit, unit], {
                    literalUnitIds: new Set([1]),
                }),
            ).toEqual([wrap('限制'), unit]);
            expect(sent).toEqual(['limit']);
        });

        it('does not assign an approved prose occurrence to a newly added literal', async () => {
            const unit = wrap('limit');
            const intro = wrap('Introduction.');
            const end = wrap('Conclusion.');
            const dir = mkdtempSync(join(tmpdir(), 'literal-occurrence-'));
            const seeds = new SeedStore(seedFilePath(dir, 'ru', 'zh'));
            seeds.record('ru/a.md', [
                [intro, wrap('介绍。')],
                [unit, wrap('限制')],
                [end, wrap('结论。')],
            ]);
            const store = new TranslationStore(join(dir, 'cache.json'), 'fp', seeds);
            const client = makeClient(() => ['限制']);
            const {params} = makeParams(client, {maxBatchTokens: 1000}, store);
            params.targetLanguage = 'zh';
            expect(
                await makeTranslator(params)('ru/a.md', [intro, unit, end, unit], {
                    literalUnitIds: new Set([3]),
                }),
            ).toEqual([wrap('介绍。'), wrap('限制'), wrap('结论。'), unit]);
            expect(client.complete).not.toHaveBeenCalled();
        });

        it('preserves an approved literal moved outside the common subsequence', async () => {
            const literal = wrap('limit');
            const anchors = ['AnchorA', 'AnchorB', 'AnchorC'].map(wrap);
            const dir = mkdtempSync(join(tmpdir(), 'moved-literal-'));
            const seeds = new SeedStore(seedFilePath(dir, 'ru', 'zh'));
            seeds.record('ru/a.md', [
                [literal, wrap('ApprovedLimit')],
                ...anchors.map((text) => [text, text] as [string, string]),
            ]);
            const store = new TranslationStore(join(dir, 'cache.json'), 'fp', seeds);
            const client = makeClient(() => ['限制']);
            const {params} = makeParams(client, {maxBatchTokens: 1000, memoryHints: true}, store);
            params.targetLanguage = 'zh';
            expect(
                await makeTranslator(params)('ru/a.md', [...anchors, literal], {
                    literalUnitIds: new Set([3]),
                }),
            ).toEqual([...anchors, wrap('ApprovedLimit')]);
            expect(client.complete).not.toHaveBeenCalled();
        });

        it.each([true, false])(
            'keeps all approved literals when their order reverses: hints=%s',
            async (memoryHints) => {
                const units = ['A', 'B', 'C'].map(wrap);
                const approved = ['ApprovedA', 'ApprovedB', 'ApprovedC'].map(wrap);
                const dir = mkdtempSync(join(tmpdir(), 'reversed-literals-'));
                const seeds = new SeedStore(seedFilePath(dir, 'ru', 'zh'));
                seeds.record(
                    'ru/a.md',
                    units.map((source, index) => [source, approved[index]]),
                );
                const store = new TranslationStore(join(dir, 'cache.json'), 'fp', seeds);
                const client = makeClient(() => ['限制']);
                const {params} = makeParams(client, {maxBatchTokens: 1000, memoryHints}, store);
                params.targetLanguage = 'zh';
                expect(
                    await makeTranslator(params)('ru/a.md', [...units].reverse(), {
                        literalUnitIds: new Set([0, 1, 2]),
                    }),
                ).toEqual([...approved].reverse());
                expect(client.complete).not.toHaveBeenCalled();
            },
        );

        it('reserves seed hints for prose instead of source-owned inline literals', async () => {
            const old = wrap('limit old wording');
            const literal = wrap('limit new wording');
            const prose = wrap('limit old wording changed');
            const dir = mkdtempSync(join(tmpdir(), 'literal-hints-'));
            const seeds = new SeedStore(seedFilePath(dir, 'ru', 'zh'));
            seeds.record('ru/a.md', [[old, wrap('Old approved translation')]]);
            const store = new TranslationStore(join(dir, 'cache.json'), 'fp', seeds);
            const client = makeClient(() => ['新措辞']);
            const {params, stat} = makeParams(
                client,
                {maxBatchTokens: 1000, memoryHints: true},
                store,
            );
            params.targetLanguage = 'zh';
            expect(
                await makeTranslator(params)('ru/a.md', [literal, prose], {
                    literalUnitIds: new Set([0]),
                }),
            ).toEqual([literal, wrap('新措辞')]);
            expect(vi.mocked(client.complete).mock.calls[0][0].at(-1)?.content).toContain(
                'Old approved translation',
            );
            expect(stat.memoryHints).toBe(1);
        });

        describe('memory hints', () => {
            const previous = 'Чтобы настроить колонкам по статусам:';
            const edited = 'Чтобы настроить колонки по статусам:';

            it('preserves approved seed formatting without retranslating an unchanged unit', async () => {
                const dir = mkdtempSync(join(tmpdir(), 'yfm-approved-seed-'));
                const seeds = new SeedStore(seedFilePath(dir, 'ru', 'en'));
                const source = wrap('Выберите другое значение.');
                const approved = wrap('Select **another value**.');
                seeds.record('ru/a.md', [[source, approved]]);
                const store = new TranslationStore(join(dir, 'store.json'), 'fp', seeds);
                const client = makeClient(() => ['Select another value.']);
                const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store);

                expect(await makeTranslator(params)('ru/a.md', [source])).toEqual([approved]);
                expect(stat.cached).toBe(1);
                expect(stat.requests).toBe(0);
            });

            it.each([
                '**Connection setup** - details.',
                '*Connection setup* - details.',
                '- Connection setup - details.',
                '# Connection setup - details.',
            ])('retranslates formatting borrowed from another file: %s', async (answer) => {
                const dir = mkdtempSync(join(tmpdir(), 'yfm-cross-file-seed-'));
                const seeds = new SeedStore(seedFilePath(dir, 'ru', 'en'));
                const source = wrap('Установка соединения - подробности.');
                seeds.record('ru/existing.md', [[source, wrap(answer)]]);
                const store = new TranslationStore(join(dir, 'store.json'), 'fp', seeds);
                const client = makeClient(() => ['Connection setup - details.']);
                const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store);

                expect(await makeTranslator(params)('ru/new.md', [source])).toEqual([
                    wrap('Connection setup - details.'),
                ]);
                expect(stat.cached).toBe(0);
                expect(stat.requests).toBe(1);
            });

            it('reuses a cross-file seed with a localized link address', async () => {
                const dir = mkdtempSync(join(tmpdir(), 'yfm-cross-file-link-'));
                const seeds = new SeedStore(seedFilePath(dir, 'ru', 'en'));
                const source = wrap(`${LINK_OPEN}Документация</g>`);
                const target = wrap(
                    `${LINK_OPEN.split(COMMIT).join('https://example.com/en/guide')}Documentation</g>`,
                );
                seeds.record('ru/existing.md', [[source, target]]);
                const store = new TranslationStore(join(dir, 'store.json'), 'fp', seeds);
                const client = makeClient(() => {
                    throw new Error('Valid seeded links must not be translated again');
                });
                const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store);

                expect(await makeTranslator(params)('ru/new.md', [source])).toEqual([target]);
                expect(stat.cached).toBe(1);
                expect(stat.requests).toBe(0);
            });

            function seededStore() {
                const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-hints-'));
                const seeds = new SeedStore(seedFilePath(dir, 'ru', 'en'));
                seeds.record('ru/a.md', [
                    ['Привет', 'Hi'],
                    [previous, 'To set up columns by status:'],
                ]);
                const store = new TranslationStore(
                    join(dir, 'store.json'),
                    cacheFingerprint({}),
                    seeds,
                );
                store.load();
                return store;
            }

            // Answers by call, whatever the request says: the memory block
            // precedes the fragments in the user message, so the fragments
            // cannot be parsed back the way `makeClient` does it.
            function answering(answers: string[][]) {
                let call = 0;
                const client: LLMClient = {
                    name: 'fake',
                    complete: vi.fn(async () => ({
                        text: answers[call++].join(`\n${FRAGMENT_SEPARATOR}\n`),
                    })),
                };
                return client;
            }

            function userMessage(client: LLMClient, call: number): string {
                const messages = vi.mocked(client.complete).mock.calls[call][0];
                return messages[messages.length - 1].content;
            }

            it('should send a changed unit with its previous version from the seed', async () => {
                const client = answering([['To set up the columns by status:']]);
                const {params, stat} = makeParams(client, {}, seededStore());
                const translate = makeTranslator(params);

                const result = await translate('ru/a.md', ['Привет', edited]);

                expect(result).toEqual(['Hi', 'To set up the columns by status:']);
                expect(client.complete).toHaveBeenCalledTimes(1);
                const user = userMessage(client, 0);
                expect(user).toContain('Translation memory.');
                expect(user).toContain(`Previous source:\n${previous}`);
                expect(user).toContain('Existing translation:\nTo set up columns by status:');
                expect(user).toContain('Changes in the source: replaced "колонкам" with "колонки"');
                expect(user.indexOf('Translation memory.')).toBeLessThan(user.indexOf(edited));
                expect(stat.memoryHints).toBe(1);
            });

            it('retries an echoed edit without the memory that failed to translate it', async () => {
                const client = answering([[edited], ['To set up the columns by status:']]);
                const {params} = makeParams(client, {}, seededStore());
                const translate = makeTranslator(params);

                const result = await translate('ru/a.md', [edited]);

                expect(result).toEqual(['To set up the columns by status:']);
                expect(client.complete).toHaveBeenCalledTimes(2);
                expect(userMessage(client, 0)).toContain('Translation memory.');
                expect(userMessage(client, 1)).not.toContain('Translation memory.');
            });

            it('drops memory for an echoed edit made only of previously seen words', async () => {
                const source = 'Чтобы настроить колонкам по статусам.';
                const complete = 'Column setup by status:';
                const client = answering([[source], [complete]]);
                const {params} = makeParams(client, {}, seededStore());

                expect(await makeTranslator(params)('ru/a.md', [source])).toEqual([complete]);
                expect(userMessage(client, 0)).toContain('Translation memory.');
                expect(userMessage(client, 1)).toBe(source);
            });

            it('retries an untranslated inserted phrase without the misleading memory', async () => {
                const source = 'Важное уточнение: ' + previous;
                const complete = 'Important clarification: To set up columns by status:';
                const client = answering([
                    ['Важное уточнение: To set up columns by status:'],
                    [complete],
                ]);
                const store = seededStore();
                const {params, stat} = makeParams(
                    client,
                    {maxBatchTokens: 500, userPrompt: DEFAULT_USER_PROMPT},
                    store,
                );

                expect(await makeTranslator(params)('ru/a.md', [source])).toEqual([complete]);
                expect(stat.untranslatedRetried).toBe(1);
                expect(store.get(source)).toBe(complete);
                expect(userMessage(client, 0)).toContain('Document context:');
                expect(userMessage(client, 1)).not.toContain('Translation memory.');
                expect(userMessage(client, 1)).not.toContain('Document context:');
            });

            it('does not persist a partial translation that keeps an inserted source phrase', async () => {
                const source = 'Важное уточнение: ' + previous;
                const partial = 'Важное уточнение: To set up columns by status:';
                const client = answering([[partial], [partial]]);
                const store = seededStore();
                const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store);

                expect(await makeTranslator(params)('ru/a.md', [source])).toEqual([partial]);
                expect(store.get(source)).toBeUndefined();
                expect(stat.untranslatedKept).toBe(1);
            });

            it('should send no memory when disabled', async () => {
                const client = answering([['To set up the columns by status:']]);
                const store = seededStore();
                const lookup = vi.spyOn(store, 'lookup');
                const {params, stat} = makeParams(client, {memoryHints: false}, store);
                const translate = makeTranslator(params);

                await translate('ru/a.md', [edited]);

                expect(userMessage(client, 0)).not.toContain('Translation memory');
                expect(stat.memoryHints).toBe(0);
                expect(lookup).not.toHaveBeenCalled();
            });

            it('should count the memory towards the batch budget', async () => {
                const first = 'Чтобы настроить колонки доски, откройте её настройки.';
                const second = 'Чтобы удалить колонку доски, откройте её меню.';
                // A store per run: the first run stores its translations.
                const store = () => {
                    const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-hints-'));
                    const seeds = new SeedStore(seedFilePath(dir, 'ru', 'en'));
                    seeds.record('ru/a.md', [
                        [
                            'Чтобы настроить колонки доски, откройте настройки.',
                            'To set up columns, open the settings.',
                        ],
                        [
                            'Чтобы удалить колонку доски, откройте меню.',
                            'To delete a column, open the menu.',
                        ],
                    ]);
                    return new TranslationStore(
                        join(dir, 'store.json'),
                        cacheFingerprint({}),
                        seeds,
                    );
                };
                // Both units fit one batch by their own size, not with their memory.
                const maxBatchTokens = estimateTokens(first) + estimateTokens(second) + 1;

                const hinted = answering([['One.'], ['Two.']]);
                const withHints = makeParams(hinted, {maxBatchTokens}, store());
                await makeTranslator(withHints.params)('ru/a.md', [first, second]);

                expect(withHints.stat.memoryHints).toBe(2);
                expect(hinted.complete).toHaveBeenCalledTimes(2);

                const plain = answering([['One.', 'Two.']]);
                const withoutHints = makeParams(
                    plain,
                    {maxBatchTokens, memoryHints: false},
                    store(),
                );
                await makeTranslator(withoutHints.params)('ru/a.md', [first, second]);

                expect(plain.complete).toHaveBeenCalledTimes(1);
            });

            it('should give the memory the placeholder ids of the fragment', async () => {
                const link = (id: number, href: string) =>
                    `<g ctype="link" equiv-text="[{{text}}](${href})" id="g-${id}" x-begin="[" x-end="](${href})">`;
                const sentence = (end: string) =>
                    wrap(
                        `Откройте ${link(1, 'stream.md')}вычисление</g> и ` +
                            `${link(2, 'spec.md')}спеку</g> ${end}.`,
                    );
                // The existing translation has the links in the other order,
                // so its own ids are the other way round.
                const existing = wrap(
                    `Open ${link(1, 'spec.md')}the spec</g> of ` +
                        `${link(2, 'stream.md')}the computation</g> here.`,
                );
                const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-hint-ids-'));
                const seeds = new SeedStore(seedFilePath(dir, 'ru', 'en'));
                seeds.record('ru/a.md', [[sentence('здесь'), existing]]);
                const store = new TranslationStore(
                    join(dir, 'store.json'),
                    cacheFingerprint({}),
                    seeds,
                );
                // The model applies the edit to the memory as it got it.
                const client = answering([
                    [
                        'Open <g ctype="link" id="g-2">the spec</g> of ' +
                            '<g ctype="link" id="g-1">the computation</g> there.',
                    ],
                ]);
                const {params} = makeParams(client, {maxBatchTokens: 500}, store);
                const translate = makeTranslator(params);

                const result = await translate('ru/a.md', [sentence('там')]);

                expect(userMessage(client, 0)).toContain(
                    'Existing translation:\nOpen <g ctype="link" id="g-2">the spec</g> of ' +
                        '<g ctype="link" id="g-1">the computation</g> here.',
                );
                expect(result).toEqual([
                    wrap(
                        `Open ${link(2, 'spec.md')}the spec</g> of ` +
                            `${link(1, 'stream.md')}the computation</g> there.`,
                    ),
                ]);
            });

            it('should send a new sentence without memory', async () => {
                const client = answering([['Something else entirely.']]);
                const {params, stat} = makeParams(client, {}, seededStore());
                const translate = makeTranslator(params);

                await translate('ru/a.md', ['Совсем другое предложение.']);

                expect(userMessage(client, 0)).not.toContain('Translation memory');
                expect(stat.memoryHints).toBe(0);
            });
        });

        it('should translate texts through the client', async () => {
            const client = makeClient(translated);
            const {params} = makeParams(client);
            const translate = makeTranslator(params);

            const result = await translate('file.md', ['One', 'Two']);

            expect(result).toEqual(['T:One', 'T:Two']);
            expect(client.complete).toHaveBeenCalledTimes(1);
        });

        it('should split batches by token budget', async () => {
            const client = makeClient(translated);
            // ~10 tokens each with a 15 tokens budget - one text per batch.
            const {params} = makeParams(client, {maxBatchTokens: 15});
            const translate = makeTranslator(params);

            const result = await translate('file.md', ['a'.repeat(40), 'b'.repeat(40)]);

            expect(result).toEqual(['T:' + 'a'.repeat(40), 'T:' + 'b'.repeat(40)]);
            expect(client.complete).toHaveBeenCalledTimes(2);
        });

        it('should count report counters for units, chars and the cache', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-stat-'));
            const store = new TranslationStore(join(root, 'cache.json'), 'fp');
            store.set('Cached', 'T:Cached');

            const client = makeClient(translated);
            const {params, stat} = makeParams(client, {}, store);
            const translate = makeTranslator(params);

            const result = await translate('file.md', ['Cached', 'Fresh', 'Fresh']);

            expect(result).toEqual(['T:Cached', 'T:Fresh', 'T:Fresh']);
            expect(stat.unitsTotal).toBe(3);
            expect(stat.sourceChars).toBe('Cached'.length + 'Fresh'.length * 2);
            expect(stat.cached).toBe(1);
            // Both occurrences of the fresh unit miss the store: the second
            // one is deduped via the in-flight map, not the persistent cache.
            expect(stat.cacheMisses).toBe(2);
            expect(stat.translatedUnits).toBe(1);
            expect(stat.translatedChars).toBe('T:Fresh'.length);
        });

        it('should cut markup the model added around a fragment and count it', async () => {
            const unit = wrap(`Дата релиза:${BOLD_CLOSE} 2026-08-25`);
            const client = makeClient(() => ['**Release date:** 2026-08-25']);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(result).toEqual([wrap('Release date:** 2026-08-25')]);
            expect(stat.markupStripped).toBe(1);
        });

        it('should heal added markup cached by an earlier run', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-heal-'));
            const unit = wrap(`Дата релиза:${BOLD_CLOSE} 2026-08-25`);
            const store = new TranslationStore(join(root, 'cache.json'), 'fp');
            store.set(unit, wrap('**Release date:** 2026-08-25'));

            const client = makeClient(translated);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store);
            const translate = makeTranslator(params);

            const stored = wrap('**Release date:** 2026-08-25');
            const result = await translate('file.md', [unit]);

            expect(result).toEqual([wrap('Release date:** 2026-08-25')]);
            expect(stat.markupStripped).toBe(1);
            // The repair stays out of the store: written back, it would be
            // repaired again next run from a different starting point, and
            // the output file would drift between runs of the same input.
            expect(store.get(unit)).toBe(stored);
            expect(client.complete).not.toHaveBeenCalled();
        });

        it('retries guessed code instead of trusting a lost literal placeholder', async () => {
            const unit = wrap(`Run ${CODE_OPEN}yfm build${CODE_CLOSE} in the project root`);
            const client = makeClient((fragments, call) =>
                call === 0
                    ? [`Выполните ${CODE_OPEN}yfm build${CODE_CLOSE} в корне проекта`]
                    : fragments.map((text) =>
                          text
                              .replace('Run ', 'Выполните ')
                              .replace(' in the project root', ' в корне проекта'),
                      ),
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(result).toEqual([
                wrap(`Выполните ${CODE_OPEN}yfm build${CODE_CLOSE} в корне проекта`),
            ]);
            expect(stat.markupStripped).toBe(0);
            expect(stat.markupRetried).toBe(1);
            expect(client.complete).toHaveBeenCalledTimes(2);
        });

        it('should retry a fragment whose markup the model damaged', async () => {
            const unit = wrap(`Enable it with ${CODE_OPEN}a.b.c`);
            // The first answer drops the placeholder without writing its
            // backtick, which would compose into an unpaired line.
            const client = makeClient((_, call) =>
                call === 0
                    ? ['Включите с помощью a.b.c']
                    : [`Включите с помощью ${CODE_OPEN}a.b.c`],
            );
            const {params, stat, warn} = makeParams(client, {maxBatchTokens: 500});
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(result).toEqual([wrap(`Включите с помощью ${CODE_OPEN}a.b.c`)]);
            expect(stat.markupRetried).toBe(1);
            expect(stat.markupDamaged).toBe(0);
            expect(client.complete).toHaveBeenCalledTimes(2);
            expect(warn).toHaveBeenCalledWith('file.md', expect.stringContaining('damaged markup'));
        });

        it('retries only unrepaired fragments individually without document context', async () => {
            const units = [wrap('Первый текст'), wrap('Второй текст'), wrap('Третий текст')];
            const client = makeClient((_, call) => {
                if (call === 0) {
                    return ['- First text', '- Second text', 'Third text'];
                }
                if (call === 1) {
                    return ['- First text', 'Second text'];
                }
                return ['First text'];
            });
            const {params, stat} = makeParams(client, {
                maxBatchTokens: 500,
                systemPrompt: '{{context}}',
            });

            expect(await makeTranslator(params)('ru/file.md', units)).toEqual([
                wrap('First text'),
                wrap('Second text'),
                wrap('Third text'),
            ]);
            const requests = vi.mocked(client.complete).mock.calls;
            expect(requests).toHaveLength(3);
            expect(requests[1][0][0].content).toContain('Document context:');
            expect(requests[2][0][0].content).not.toContain('Document context:');
            expect(requests[2][0].at(-1)?.content).toBe('Первый текст');
            expect(stat.requests).toBe(3);
            expect(stat.markupRetried).toBe(2);
            expect(stat.markupDamaged).toBe(0);
            expect(stat.untranslated).toBe(0);
        });

        it('retries the surrounding prose when a protected identifier repeatedly triggers an echo', async () => {
            const literal =
                '<x ctype="code_open" equiv-text="`" id="x-1"/>VALUE<x ctype="code_close" equiv-text="`" id="x-2"/>';
            const client = makeClient((parts) =>
                parts.length === 2 ? ['Select', 'in the menu.'] : parts,
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});
            const source = wrap('Выберите ' + literal + ' в меню.');
            const output = await makeTranslator(params)('file.md', [source]);
            expect(output).toEqual([wrap('Select ' + literal + ' in the menu.')]);
            expect(stat.untranslated).toBe(0);
        });

        it('localizes a single external service label and restores the original address', async () => {
            const code =
                '<x ctype="code_open" equiv-text="`" id="x-1"/>https://orion.example/path<x ctype="code_close" equiv-text="`" id="x-2"/>';
            const client: LLMClient = {
                name: 'fake',
                complete: vi.fn(async (messages) => {
                    const request = messages[messages.length - 1].content;
                    expect(request).not.toContain('orion.example');
                    if (request.includes('Romanize the following proper name')) {
                        return {text: 'Orion'};
                    }
                    const marker = request.match(/<x ctype="code_literal"[^>]+\/>/);
                    return {text: marker ? 'Орион: ' + marker[0] : 'Орион:'};
                }),
            };
            const {params, stat} = makeParams(client, {userPrompt: '', maxBatchTokens: 500});
            expect(await makeTranslator(params)('file.md', [wrap('Орион: ' + code)])).toEqual([
                wrap('Orion: ' + code),
            ]);
            expect(stat.untranslated).toBe(0);
        });

        it.each([false, true])(
            'recovers echoed link prose with conditional destinations: %s',
            async (conditional) => {
                const link =
                    '<g ctype="link" equiv-text="[{{text}}](./guide.md)" id="g-1" x-begin="[" x-end="](./guide.md)">';
                const when = '<x ctype="liquid_Literal" equiv-text="{% if local %}" id="x-1"/>';
                const end = '<x ctype="liquid_Literal" equiv-text="{% endif %}" id="x-2"/>';
                const suffix = conditional
                    ? ' [Портал]' + when + '(https://example.org/help)' + end
                    : '';
                const source = 'Прочитайте ' + link + 'условия</g> перед началом.' + suffix;
                const target =
                    'Read ' +
                    link +
                    'the terms</g> before starting.' +
                    suffix.replace('Портал', 'Portal');
                const dictionary: Record<string, string> = {
                    Прочитайте: 'Read',
                    условия: 'the terms',
                    'перед началом.': 'before starting.',
                    Портал: 'Portal',
                };
                const client = makeClient((parts) => parts.map((part) => dictionary[part] ?? part));
                const {params, stat} = makeParams(client, {maxBatchTokens: 500});
                expect(await makeTranslator(params)('file.md', [wrap(source)])).toEqual([
                    wrap(target),
                ]);
                expect(stat.untranslated).toBe(0);
            },
        );

        it.each(['missing link', 'echoed source'])(
            'keeps the original link label when retrying %s',
            async (failure) => {
                const link =
                    '<g ctype="link" equiv-text="[{{text}}](./terms.md)" id="g-1" x-begin="[" x-end="](./terms.md)">';
                const source = 'Прочитайте ' + link + 'условия</g> перед началом.';
                const client = makeClient((parts, call) =>
                    parts.map((part) => {
                        if (part.includes('ctype="link"')) {
                            if (call === 0)
                                return failure === 'missing link' ? 'Read the terms first.' : part;
                            return part
                                .replace('Прочитайте ', 'Read the terms ')
                                .replace('условия', 'before you start')
                                .replace(' перед началом.', '.');
                        }
                        return (
                            (
                                {
                                    Прочитайте: 'Read',
                                    'перед началом.': 'before you start.',
                                } as Record<string, string>
                            )[part] ?? part
                        );
                    }),
                );
                // The primary also echoes the short label when given separately.
                const fallback = makeClient((parts) =>
                    parts.map((part) => (part === 'условия' ? 'the terms' : part)),
                );
                const {params} = makeParams(client, {maxBatchTokens: 500}, undefined, fallback);
                const result = await makeTranslator(params)('file.md', [wrap(source)]);
                expect(result).toEqual([wrap('Read ' + link + 'the terms</g> before you start.')]);
            },
        );

        it('restores a label before a conditional link destination', async () => {
            const link =
                '<g ctype="link" equiv-text="[{{text}}](./terms.md)" id="g-1" x-begin="[" x-end="](./terms.md)">';
            const when = '<x ctype="liquid_Literal" equiv-text="{% if local %}" id="x-1"/>';
            const end = '<x ctype="liquid_Literal" equiv-text="{% endif %}" id="x-2"/>';
            const tail = when + '(https://example.org/help)' + end;
            const source = link + 'Условия</g>: [Портал]' + tail;
            const client = makeClient((parts) =>
                parts.map((part) =>
                    part
                        .replace(/Условия/g, 'Terms')
                        .replace('[Портал]', 'Portal')
                        .replace('Портал', 'Portal'),
                ),
            );
            const {params} = makeParams(client, {maxBatchTokens: 500});
            expect(await makeTranslator(params)('file.md', [wrap(source)])).toEqual([
                wrap(link + 'Terms</g>: [Portal]' + tail),
            ]);
        });

        it('recovers a wrapped paragraph when the model omits the soft break', async () => {
            const softBreak = '<x ctype="lb" equiv-text="&amp;#10;" id="x-1"/>';
            const client = makeClient((parts) =>
                parts.length === 2
                    ? ['Open the file', 'and check the result.']
                    : ['Open the file and check the result.'],
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});
            const result = await makeTranslator(params)('file.md', [
                wrap('Откройте файл' + softBreak + 'и проверьте результат.'),
            ]);
            expect(result).toEqual([wrap('Open the file' + softBreak + 'and check the result.')]);
            expect(stat.untranslated).toBe(0);
        });

        it('retries a source-language clause left in an otherwise translated answer without a memory hint', async () => {
            const client = makeClient((_, call) =>
                call === 0
                    ? ['Open the form, затем проверьте результат.']
                    : ['Open the form, then check the result.'],
            );
            const {params} = makeParams(client, {maxBatchTokens: 500});
            const result = await makeTranslator(params)('file.md', [
                wrap('Откройте форму, затем проверьте результат.'),
            ]);
            expect(result).toEqual([wrap('Open the form, then check the result.')]);
        });

        it('keeps the source when the markup retry has a transport error', async () => {
            const unit = wrap('Установка соединения - подробности.');
            const client = makeClient((_, call) =>
                call === 0 ? ['- Connection setup - details.'] : new Error('network blip'),
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});

            expect(await makeTranslator(params)('file.md', [unit])).toEqual([unit]);
            expect(client.complete).toHaveBeenCalledTimes(2);
            expect(stat.markupDamaged).toBe(1);
            expect(stat.untranslated).toBe(1);
        });

        it('isolates a fragment when the markup retry returns the wrong count', async () => {
            const unit = wrap('Установка соединения - подробности.');
            const client = makeClient((_, call) => {
                if (call === 0) {
                    return ['- Connection setup - details.'];
                }
                if (call === 1) {
                    return ['Connection setup', 'Details.'];
                }
                return ['Connection setup - details.'];
            });
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});

            expect(await makeTranslator(params)('file.md', [unit])).toEqual([
                wrap('Connection setup - details.'),
            ]);
            expect(stat.requests).toBe(3);
            expect(stat.markupDamaged).toBe(0);
        });

        it('uses the configured fallback model for a fragment the isolated markup retry rejects', async () => {
            const unit = wrap(`Используйте ${CODE_OPEN}value${CODE_CLOSE}.`);
            const client = makeClient(() => ['Use value.']);
            const fallback = makeClient((fragments) =>
                fragments.map((fragment) => fragment.replace('Используйте', 'Use')),
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, undefined, fallback);

            expect(await makeTranslator(params)('ru/file.md', [unit])).toEqual([
                wrap(`Use ${CODE_OPEN}value${CODE_CLOSE}.`),
            ]);
            expect(client.complete).toHaveBeenCalledTimes(3);
            expect(fallback.complete).toHaveBeenCalledTimes(1);
            expect(stat.requests).toBe(4);
            expect(stat.fallbackRequests).toBe(1);
            expect(stat.markupRetried).toBe(1);
            expect(stat.markupDamaged).toBe(0);
            expect(stat.untranslated).toBe(0);
        });

        it('validates the fallback model answer before writing or caching it', async () => {
            const unit = wrap(`Используйте ${CODE_OPEN}value${CODE_CLOSE}.`);
            const client = makeClient(() => ['Use value.']);
            const fallback = makeClient(() => ['Try the new value.']);
            const store = new TranslationStore(
                join(mkdtempSync(join(tmpdir(), 'yfm-ai-isolated-fallback-')), 'cache.json'),
                'fp',
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store, fallback);

            expect(await makeTranslator(params)('ru/file.md', [unit])).toEqual([unit]);
            expect(fallback.complete).toHaveBeenCalledTimes(1);
            expect(stat.markupDamaged).toBe(1);
            expect(stat.untranslated).toBe(1);
            expect(store.get(unit)).toBeUndefined();
        });

        it('retries an echo first returned by the formatting retry without formatting feedback', async () => {
            const unit = wrap('Включите уведомления.');
            const healthy = wrap('Проверьте настройки.');
            const client = makeClient((fragments, call) =>
                call === 0 ? ['- Enable notifications.', 'Check the settings.'] : fragments,
            );
            const fallback = makeClient(() => ['Enable notifications.']);
            const {params, stat} = makeParams(
                client,
                {maxBatchTokens: 500, systemPrompt: '{{context}}'},
                undefined,
                fallback,
            );

            expect(await makeTranslator(params)('ru/notifications.md', [unit, healthy])).toEqual([
                wrap('Enable notifications.'),
                wrap('Check the settings.'),
            ]);
            const primary = vi.mocked(client.complete).mock.calls;
            expect(primary).toHaveLength(3);
            expect(primary[1][0][0].content).toContain('Formatting correction:');
            expect(primary[2][0][0].content).not.toContain('Formatting correction:');
            expect(primary[2][0][0].content).not.toContain('Document context:');
            const [[fallbackMessages]] = vi.mocked(fallback.complete).mock.calls;
            expect(fallbackMessages.at(-1)?.content).toBe('Включите уведомления.');
            expect(stat.fallbackRequests).toBe(1);
            expect(stat.untranslatedRetried).toBe(1);
            expect(stat.untranslated).toBe(0);
            expect(stat.markupDamaged).toBe(0);
        });

        it('keeps a formatting-retry echo as an untranslated refusal if recovery stays invalid', async () => {
            const unit = wrap('Включите уведомления.');
            const client = makeClient((fragments, call) =>
                call === 0 ? ['- Enable notifications.'] : fragments,
            );
            const fallback = makeClient(() => ['- Enable notifications.']);
            const store = new TranslationStore(
                join(mkdtempSync(join(tmpdir(), 'yfm-ai-format-echo-')), 'cache.json'),
                'fp',
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store, fallback);

            expect(await makeTranslator(params)('ru/notifications.md', [unit])).toEqual([unit]);
            expect(stat.untranslatedRetried).toBe(1);
            expect(stat.untranslatedKept).toBe(1);
            expect(stat.markupDamaged).toBe(0);
            expect(stat.fallbackRequests).toBe(1);
            expect(store.get(unit)).toBeUndefined();
        });

        it.each([
            '**Connection setup** - details.',
            '*Connection setup* - details.',
            '[Connection setup](https://example.com) - details.',
            '- Connection setup - details.',
        ])('should retry invented formatting with feedback: %s', async (answer) => {
            const unit = wrap('Установка соединения - подробности.');
            const client = makeClient((_, call) => [
                call === 0 ? answer : 'Connection setup - details.',
            ]);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});
            expect(await makeTranslator(params)('file.md', [unit])).toEqual([
                wrap('Connection setup - details.'),
            ]);
            expect(stat.markupRetried).toBe(1);
            expect(stat.markupDamaged).toBe(0);
            expect(vi.mocked(client.complete).mock.calls[1][0][0].content).toContain(
                'Formatting correction:',
            );
        });

        it('should not cache a translation that keeps inventing formatting', async () => {
            const unit = wrap('Установка соединения - подробности.');
            const store = new TranslationStore(
                join(mkdtempSync(join(tmpdir(), 'markup-retry-')), 'cache.json'),
                'fp',
            );
            const client = makeClient(() => ['*Connection setup* - details.']);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store);
            expect(await makeTranslator(params)('file.md', [unit])).toEqual([unit]);
            expect(stat.markupDamaged).toBe(1);
            expect(stat.untranslated).toBe(1);
            expect(store.get(unit)).toBeUndefined();
        });

        it('rejects duplicate literal identities even when the formatting shape is unchanged', async () => {
            const source = wrap(
                `Используйте ${CODE_OPEN}A${CODE_CLOSE} вместо ${CODE_OPEN.replace('x-1', 'x-3')}B${CODE_CLOSE.replace('x-2', 'x-4')}.`,
            );
            const client = makeClient((fragments) =>
                fragments.map((fragment) => {
                    const literals = fragment.match(/<x ctype="code_literal"[^>]*\/>/g) || [];
                    expect(literals).toHaveLength(2);
                    if (!literals[0] || !literals[1]) {
                        throw new Error('Expected two protected code literals');
                    }
                    return fragment
                        .replace('Используйте', 'Use')
                        .replace('вместо', 'instead of')
                        .replace(literals[1], literals[0]);
                }),
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});
            expect(await makeTranslator(params)('file.md', [source])).toEqual([source]);
            expect(stat.markupDamaged).toBe(1);
        });

        it('should retranslate cached invented formatting', async () => {
            const unit = wrap('Установка соединения - подробности.');
            const store = new TranslationStore(
                join(mkdtempSync(join(tmpdir(), 'markup-cache-')), 'cache.json'),
                'fp',
            );
            store.set(unit, wrap('*Connection setup* - details.'));
            const client = makeClient(() => ['Connection setup - details.']);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store);
            expect(await makeTranslator(params)('file.md', [unit])).toEqual([
                wrap('Connection setup - details.'),
            ]);
            expect(stat.cached).toBe(0);
            expect(client.complete).toHaveBeenCalledTimes(1);
        });

        it('accepts angle-bracket text translated inside a code comment', async () => {
            const unit = codeWrap('export TOKEN=&lt;старый токен&gt;');
            const answer = codeWrap('export TOKEN=&lt;old token&gt;');
            const store = new TranslationStore(
                join(mkdtempSync(join(tmpdir(), 'code-context-')), 'cache.json'),
                'fp',
            );
            const client = makeClient(() => ['export TOKEN=&lt;old token&gt;']);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store);

            expect(await makeTranslator(params)('file.md', [unit])).toEqual([answer]);
            expect(stat.markupRetried).toBe(0);
            expect(store.get(unit)).toBe(answer);
        });

        it('reuses a code-comment translation from persistent cache', async () => {
            const unit = codeWrap('export TOKEN=&lt;старый токен&gt;');
            const answer = codeWrap('export TOKEN=&lt;old token&gt;');
            const store = new TranslationStore(
                join(mkdtempSync(join(tmpdir(), 'code-cache-')), 'cache.json'),
                'fp',
            );
            store.set(unit, answer);
            const client = makeClient(() => {
                throw new Error('Cached code translation must not be requested again');
            });
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store);

            expect(await makeTranslator(params)('file.md', [unit])).toEqual([answer]);
            expect(stat.cached).toBe(1);
        });

        it('accepts literal angle-bracket text in a wide-table title', async () => {
            const unit = markTableTitle(wrap('Название &lt;старый токен&gt;'));
            const answer = markTableTitle(wrap('Title &lt;old token&gt;'));
            const client = makeClient(() => ['Title &lt;old token&gt;']);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});

            expect(await makeTranslator(params)('file.md', [unit])).toEqual([answer]);
            expect(stat.markupRetried).toBe(0);
        });

        it('rejects the same invented HTML in ordinary prose', async () => {
            const unit = wrap('export TOKEN=&lt;старый токен&gt;');
            const store = new TranslationStore(
                join(mkdtempSync(join(tmpdir(), 'plain-cache-')), 'cache.json'),
                'fp',
            );
            store.set(
                codeWrap('export TOKEN=&lt;старый токен&gt;'),
                codeWrap('export TOKEN=&lt;old token&gt;'),
            );
            const client = makeClient(() => ['export TOKEN=&lt;old token&gt;']);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store);

            expect(await makeTranslator(params)('file.md', [unit])).toEqual([unit]);
            expect(stat.markupRetried).toBe(1);
            expect(store.get(unit)).toBeUndefined();
        });

        it('preserves literal asterisks in a code comment', async () => {
            const unit = codeWrap('# *старое*');
            const answer = codeWrap('# *old*');
            const client = makeClient(() => ['# *old*']);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});

            expect(await makeTranslator(params)('file.md', [unit])).toEqual([answer]);
            expect(stat.markupRetried).toBe(0);
        });

        it('still retries a missing placeholder inside a code comment', async () => {
            const marker = '<x ctype="link" equiv-text="[link]" id="x-1"/>';
            const unit = codeWrap(`# Значение ${marker}`);
            const client = makeClient((_, call) =>
                call === 0 ? ['# Value'] : [`# Value ${marker}`],
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});

            expect(await makeTranslator(params)('file.md', [unit])).toEqual([
                codeWrap(`# Value ${marker}`),
            ]);
            expect(stat.markupRetried).toBe(1);
        });

        it('should retry a fragment the repair could not make composable', async () => {
            // The model dropped the closing tag and opened a bold the
            // skeleton already opens: stripping its marker is right, but
            // what is left has nothing to close, so it goes back.
            const unit = wrap(`Release date:${BOLD_CLOSE} 2026-08-25`);
            const client = makeClient((_, call) =>
                call === 0
                    ? ['**Дата релиза: 2026-08-25']
                    : [`Дата релиза:${BOLD_CLOSE} 2026-08-25`],
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(result).toEqual([wrap(`Дата релиза:${BOLD_CLOSE} 2026-08-25`)]);
            expect(stat.markupRetried).toBe(1);
            expect(stat.markupDamaged).toBe(0);
        });

        it('should keep the source text of a fragment the retry does not fix', async () => {
            const root = mkdtempSync(join(tmpdir(), 'yfm-ai-damaged-'));
            const unit = wrap(`Enable it with ${CODE_OPEN}a.b.c`);
            const store = new TranslationStore(join(root, 'cache.json'), 'fp');
            const client = makeClient(() => ['Включите с помощью a.b.c']);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store);
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(result).toEqual([unit]);
            expect(stat.markupRetried).toBe(1);
            expect(stat.markupDamaged).toBe(1);
            expect(stat.untranslated).toBe(1);
            expect(stat.translatedUnits).toBe(0);
            // Never stored: the next run has to get another chance at it.
            expect(store.get(unit)).toBeUndefined();
        });

        it('should keep link addresses out of the request and take them from the source', async () => {
            const units = [
                wrap(`Исправлено в ${LINK_OPEN}коммите</g>.`),
                wrap(`Issue${LINK_TAIL} исправлен.`),
            ];
            // Whatever address the model writes into a placeholder, it is
            // not the one that reaches the output.
            const client = makeClient(() => [
                `Fixed in <g ctype="link" id="g-1" x-end="](${BROKEN_COMMIT})">commit</g>.`,
                `Issue<x ctype="link_text_part_close" equiv-text="](${BROKEN_COMMIT})" id="x-1"/> fixed.`,
            ]);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});
            const translate = makeTranslator(params);

            const result = await translate('file.md', units);

            expect(result).toEqual([
                wrap(`Fixed in ${LINK_OPEN}commit</g>.`),
                wrap(`Issue${LINK_TAIL} fixed.`),
            ]);
            const messages = vi.mocked(client.complete).mock.calls[0][0];
            expect(messages[messages.length - 1].content).toBe(
                [
                    'Исправлено в <g ctype="link" id="g-1">коммите</g>.',
                    `Issue${LINK_TAIL_MASKED} исправлен.`,
                ].join(`\n${FRAGMENT_SEPARATOR}\n`),
            );
            // Counted as sent: without the addresses.
            expect(stat.bytes).toBe(
                wrap('Исправлено в <g ctype="link" id="g-1">коммите</g>.').length +
                    wrap(`Issue${LINK_TAIL_MASKED} исправлен.`).length,
            );
            expect(stat.markupRetried).toBe(0);
        });

        it('should retry a fragment that lost a part of a link', async () => {
            const unit = wrap(`Issue${LINK_TAIL} исправлен.`);
            // Composed as is, the first answer gives `[Issue fixed.`.
            const client = makeClient((_, call) =>
                call === 0 ? ['Issue fixed.'] : [`Issue${LINK_TAIL_MASKED} fixed.`],
            );
            const {params, stat, warn} = makeParams(client, {maxBatchTokens: 500});
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(result).toEqual([wrap(`Issue${LINK_TAIL} fixed.`)]);
            expect(stat.markupRetried).toBe(1);
            expect(stat.markupDamaged).toBe(0);
            expect(warn).toHaveBeenCalledWith('file.md', expect.stringContaining('damaged markup'));
        });

        it('should keep the source text of a fragment that keeps repeating a link', async () => {
            const unit = wrap(`Исправлено в ${LINK_OPEN}коммите</g>.`);
            const client = makeClient(() => [
                'Fixed in <g ctype="link" id="g-1">commit</g> <g ctype="link" id="g-1">commit</g>.',
            ]);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(result).toEqual([unit]);
            expect(stat.markupRetried).toBe(1);
            expect(stat.markupDamaged).toBe(1);
        });

        it('should not count cache misses when the store is disabled', async () => {
            const client = makeClient(translated);
            const {params, stat} = makeParams(client);
            const translate = makeTranslator(params);

            await translate('file.md', ['One', 'Two']);

            expect(stat.cacheMisses).toBe(0);
            expect(stat.cached).toBe(0);
            expect(stat.unitsTotal).toBe(2);
        });

        it('should dedupe repeated units via cache', async () => {
            const client = makeClient(translated);
            const {params} = makeParams(client);
            const translate = makeTranslator(params);

            const result = await translate('file.md', ['Same', 'Same', 'Other']);

            expect(result).toEqual(['T:Same', 'T:Same', 'T:Other']);
            expect(client.complete).toHaveBeenCalledTimes(1);

            const again = await translate('other.md', ['Same']);

            expect(again).toEqual(['T:Same']);
            expect(client.complete).toHaveBeenCalledTimes(1);
        });

        it('should strip a markdown code fence around the response', async () => {
            const unit = '<source xml:space="preserve">Исходный текст</source>';
            const clean = '<source xml:space="preserve">Plain translation</source>';
            const client = makeClient(() => ['```text\nPlain translation\n```']);
            const {params} = makeParams(client, {maxBatchTokens: 100});
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(result).toEqual([clean]);
        });

        it('should not cache units returned untranslated by the model', async () => {
            const unit = '<source xml:space="preserve">Исходный текст</source>';
            const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-store-'));
            const store = new TranslationStore(join(dir, 'store.json'), 'fp');
            store.load();
            const client = makeClient((fragments) => fragments);
            const {params, warn, stat} = makeParams(client, {maxBatchTokens: 100}, store);
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(result).toEqual([unit]);
            expect(store.get(unit)).toBeUndefined();
            expect(stat.untranslated).toBe(1);
            expect(stat.untranslatedRetried).toBe(1);
            expect(stat.untranslatedKept).toBe(1);
            expect(client.complete).toHaveBeenCalledTimes(2);
            expect(warn).toHaveBeenCalledWith(
                'file.md',
                'Unit returned untranslated by the model.',
            );
        });

        it('should retry a unit the model returned untranslated', async () => {
            const unit = '<source xml:space="preserve">Исходный текст</source>';
            const translated = '<source xml:space="preserve">Source text</source>';
            const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-store-'));
            const store = new TranslationStore(join(dir, 'store.json'), 'fp');
            store.load();
            const client = makeClient((fragments, call) => (call === 0 ? fragments : [translated]));
            const {params, stat} = makeParams(client, {maxBatchTokens: 100}, store);
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(result).toEqual([translated]);
            expect(store.get(unit)).toBe(translated);
            expect(stat.untranslated).toBe(0);
            expect(stat.untranslatedRetried).toBe(1);
            expect(stat.untranslatedKept).toBe(0);
            expect(client.complete).toHaveBeenCalledTimes(2);
        });

        it('asks for one translation when the default batch prompt returned the source', async () => {
            const source = wrap('Откройте настройки.');
            const reference = 'Use the approved product names.';
            const client: LLMClient = {
                name: 'fake',
                complete: vi.fn(async ([, user]) => ({
                    text: user.content.includes(FRAGMENT_SEPARATOR)
                        ? 'Откройте настройки.'
                        : 'Open the settings.',
                })),
            };
            const {params} = makeParams(client, {
                userPrompt: undefined,
                contextFiles: [reference],
            });

            expect(await makeTranslator(params)('ru/guide.md', [source])).toEqual([
                wrap('Open the settings.'),
            ]);
            const calls = vi.mocked(client.complete).mock.calls;
            expect(calls).toHaveLength(2);
            const [system, user] = calls[1][0];
            expect(system.content).toContain(reference);
            expect(user.content).toContain('en');
            expect(user.content).toContain('Откройте настройки.');
            expect(user.content).not.toContain(FRAGMENT_SEPARATOR);
        });

        it('uses the configured fallback model after an isolated echo retry still copies the source', async () => {
            const echo = wrap('Исходный текст.');
            const healthy = wrap('Другой текст.');
            const client = makeClient((fragments) =>
                fragments.map((part) => part.replace('Другой текст.', 'Other text.')),
            );
            const fallback = makeClient(() => ['Source text.']);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, undefined, fallback);

            expect(await makeTranslator(params)('ru/file.md', [echo, healthy])).toEqual([
                wrap('Source text.'),
                wrap('Other text.'),
            ]);
            expect(client.complete).toHaveBeenCalledTimes(2);
            expect(fallback.complete).toHaveBeenCalledTimes(1);
            expect(vi.mocked(fallback.complete).mock.calls[0][0].at(-1)?.content).toBe(
                'Исходный текст.',
            );
            expect(stat.untranslatedRetried).toBe(1);
            expect(stat.fallbackRequests).toBe(1);
            expect(stat.untranslated).toBe(0);
        });

        it('isolates only the source echo left over from a batch prose retry', async () => {
            const first = wrap('Первый текст.');
            const second = wrap('Второй текст.');
            const client = makeClient((fragments, call) => {
                if (call === 0) return fragments;
                if (fragments.length > 1) return [fragments[0], 'Second text.'];
                return ['First text.'];
            });
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});

            expect(await makeTranslator(params)('ru/file.md', [first, second])).toEqual([
                wrap('First text.'),
                wrap('Second text.'),
            ]);
            const calls = vi.mocked(client.complete).mock.calls;
            expect(calls).toHaveLength(3);
            expect(calls[2][0].at(-1)?.content).toBe('Первый текст.');
            expect(stat.untranslatedRetried).toBe(2);
            expect(stat.untranslated).toBe(0);
        });

        it('does not fan out prose retries after both models fail on the batch', async () => {
            const units = [wrap('Первый текст.'), wrap('Второй текст.')];
            const client = makeClient((fragments, call) =>
                call === 0 ? fragments : new LLMRateLimitError('limit exhausted'),
            );
            const fallback = makeClient(
                () => new LLMRequestError(503, 'service unavailable', {retryable: true}),
            );
            const store = new TranslationStore(
                join(mkdtempSync(join(tmpdir(), 'yfm-ai-batch-unavailable-')), 'cache.json'),
                'fp',
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store, fallback);

            expect(await makeTranslator(params)('ru/file.md', units)).toEqual(units);
            expect(client.complete).toHaveBeenCalledTimes(2);
            expect(fallback.complete).toHaveBeenCalledTimes(1);
            expect(stat.untranslatedKept).toBe(2);
            expect(units.map((unit) => store.get(unit))).toEqual([undefined, undefined]);
        });

        it('retries known source prose individually after the contextual markup retry fails', async () => {
            const unit = wrap(`Укажите ${CODE_OPEN}value${CODE_CLOSE}.`);
            const client = makeClient((fragments, call) => {
                if (call === 0) return fragments;
                if (call === 1) return ['Enter value.'];
                if (call === 2) return new Error('network blip');
                return fragments.map((fragment) => fragment.replace('Укажите', 'Enter'));
            });
            const {params, stat} = makeParams(client, {
                maxBatchTokens: 500,
                systemPrompt: '{{context}}',
            });

            expect(await makeTranslator(params)('ru/file.md', [unit])).toEqual([
                wrap(`Enter ${CODE_OPEN}value${CODE_CLOSE}.`),
            ]);
            const calls = vi.mocked(client.complete).mock.calls;
            expect(calls).toHaveLength(4);
            expect(calls[2][0][0].content).toContain('Formatting correction:');
            expect(calls[3][0][0].content).not.toContain('Formatting correction:');
            expect(calls[3][0][0].content).not.toContain('Document context:');
            expect(stat.untranslatedRetried).toBe(1);
            expect(stat.markupDamaged).toBe(0);
        });

        it('uses the reserve model when isolated recovery from a formatting echo has a transport error', async () => {
            const unit = wrap('Включите уведомления.');
            const client = makeClient((fragments, call) => {
                if (call === 0) return ['- Enable notifications.'];
                if (call === 1) return fragments;
                return new Error('network blip');
            });
            const fallback = makeClient(() => ['Enable notifications.']);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, undefined, fallback);

            expect(await makeTranslator(params)('ru/file.md', [unit])).toEqual([
                wrap('Enable notifications.'),
            ]);
            expect(fallback.complete).toHaveBeenCalledTimes(1);
            expect(stat.untranslatedRetried).toBe(1);
            expect(stat.untranslated).toBe(0);
        });

        it('keeps a composable echo if the fallback model produces damaged markup', async () => {
            const unit = wrap('Исходный текст.');
            const client = makeClient((fragments) => fragments);
            const fallback = makeClient(() => ['- Source text.']);
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, undefined, fallback);

            expect(await makeTranslator(params)('ru/file.md', [unit])).toEqual([unit]);
            expect(client.complete).toHaveBeenCalledTimes(2);
            expect(fallback.complete).toHaveBeenCalledTimes(1);
            expect(stat.untranslatedKept).toBe(1);
            expect(stat.markupRetried).toBe(0);
        });

        it('should retry only the echoed fragment in a mixed batch', async () => {
            const unit1 = wrap('Первый текст');
            const unit2 = wrap('Второй текст');
            const client = makeClient((fragments, call) =>
                call === 0 ? ['First text', fragments[1]] : ['Second text'],
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 500});
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit1, unit2]);

            expect(result).toEqual([wrap('First text'), wrap('Second text')]);
            expect(stat.untranslatedRetried).toBe(1);
            expect(client.complete).toHaveBeenCalledTimes(2);

            // Only the echoed second fragment goes into the retry request;
            // the already-translated first fragment must not be re-sent.
            const [retryMessages] = vi.mocked(client.complete).mock.calls[1];
            const retryFragments = splitFragments(retryMessages[retryMessages.length - 1].content);
            expect(retryFragments).toEqual(['Второй текст']);
        });

        it('should keep the source text when the retry request throws', async () => {
            const unit = wrap('Исходный текст');
            const client = makeClient((fragments, call) =>
                call === 0 ? fragments : new Error('network blip'),
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 100});
            const translate = makeTranslator(params);

            await expect(translate('file.md', [unit])).resolves.toEqual([unit]);

            expect(stat.untranslated).toBe(1);
            expect(stat.untranslatedKept).toBe(1);
            expect(stat.untranslatedRetried).toBe(1);
        });

        it('should accept a changed retry answer even when it keeps source-script text', async () => {
            const unit = wrap('Исходный текст');
            const retryAnswer = 'Source text. Пример на исходном языке.';
            const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-store-'));
            const store = new TranslationStore(join(dir, 'store.json'), 'fp');
            store.load();
            const client = makeClient((fragments, call) =>
                call === 0 ? fragments : [retryAnswer],
            );
            const {params, stat} = makeParams(client, {maxBatchTokens: 100}, store);
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            // Deliberate: see the acceptance-rule rationale comment in
            // provider.ts (`retryUntranslated`) - a changed answer is a
            // translation even if it still carries source-script text.
            expect(result).toEqual([wrap(retryAnswer)]);
            expect(store.get(unit)).toBe(wrap(retryAnswer));
            expect(stat.untranslated).toBe(0);
            expect(stat.untranslatedKept).toBe(0);
        });

        it('should not retry an identity response without source-script text', async () => {
            const unit = '<source xml:space="preserve">GitHub API</source>';
            const client = makeClient((fragments) => fragments);
            const {params, stat} = makeParams(client, {maxBatchTokens: 100});
            const translate = makeTranslator(params);

            await translate('file.md', [unit]);

            expect(stat.untranslatedRetried).toBe(0);
            expect(client.complete).toHaveBeenCalledTimes(1);
        });

        it.each([
            `${CODE_OPEN}код-цвета${CODE_CLOSE}`,
            '<x ctype="liquid_Attributes" equiv-text="{wide-content title=&quot;Название таблицы&quot;}" id="x-1"/>',
        ])(
            'does not count protected literals or attributes as untranslated prose: %s',
            async (literal) => {
                const unit = wrap(literal);
                const client = makeClient((fragments) => fragments);
                const {params, stat} = makeParams(client, {maxBatchTokens: 500});
                expect(await makeTranslator(params)('file.md', [unit])).toEqual([unit]);
                expect(stat.untranslatedRetried).toBe(0);
                expect(stat.untranslatedKept).toBe(0);
                expect(client.complete).toHaveBeenCalledTimes(1);
            },
        );

        it('should not retry untranslated units in a dry run', async () => {
            const unit = '<source xml:space="preserve">Исходный текст</source>';
            const client = makeClient((fragments) => fragments);
            const {params, stat} = makeParams(client, {maxBatchTokens: 100, dryRun: true});
            const translate = makeTranslator(params);

            await translate('file.md', [unit]);

            expect(stat.untranslatedRetried).toBe(0);
            expect(stat.requests).toBe(1);
            expect(client.complete).not.toHaveBeenCalled();
        });

        it('should cache identity responses for units without source-script text', async () => {
            const unit = '<source xml:space="preserve">GitHub API</source>';
            const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-store-'));
            const store = new TranslationStore(join(dir, 'store.json'), 'fp');
            store.load();
            const client = makeClient((fragments) => fragments);
            const {params, warn, stat} = makeParams(client, {maxBatchTokens: 100}, store);
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(result).toEqual([unit]);
            expect(store.get(unit)).toBe(unit);
            expect(stat.untranslated).toBe(0);
            expect(warn).not.toHaveBeenCalled();
        });

        it('should retry units cached untranslated by older runs', async () => {
            const unit = '<source xml:space="preserve">Исходный текст</source>';
            const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-store-'));
            const store = new TranslationStore(join(dir, 'store.json'), 'fp');
            store.load();
            store.set(unit, unit);
            const client = makeClient(() => ['Source text']);
            const {params, stat} = makeParams(client, {maxBatchTokens: 100}, store);
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            const retranslated = '<source xml:space="preserve">Source text</source>';
            expect(client.complete).toHaveBeenCalledTimes(1);
            expect(result).toEqual([retranslated]);
            expect(store.get(unit)).toBe(retranslated);
            expect(stat.cached).toBe(0);
        });

        it('should heal wrapper noise in cached entries without new requests', async () => {
            const unit = '<source xml:space="preserve">Исходный текст</source>';
            const clean = '<source xml:space="preserve">Cached translation</source>';
            const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-store-'));
            const store = new TranslationStore(join(dir, 'store.json'), 'fp');
            store.load();
            store.set(unit, '```xml\n' + clean + '\n```');
            const client = makeClient(() => new Error('must not be called'));
            const {params, stat} = makeParams(client, {maxBatchTokens: 100}, store);
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(client.complete).not.toHaveBeenCalled();
            expect(result).toEqual([clean]);
            expect(store.get(unit)).toBe(clean);
            expect(stat.cached).toBe(1);
        });

        it('should heal a <target> wrapper in cached entries', async () => {
            const unit = '<source xml:space="preserve">Исходный текст</source>';
            const clean = '<source xml:space="preserve">Cached translation</source>';
            const dir = mkdtempSync(join(tmpdir(), 'yfm-ai-store-'));
            const store = new TranslationStore(join(dir, 'store.json'), 'fp');
            store.load();
            store.set(unit, '<target>Cached translation</target>');
            const client = makeClient(() => new Error('must not be called'));
            const {params, stat} = makeParams(client, {maxBatchTokens: 100}, store);
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(client.complete).not.toHaveBeenCalled();
            expect(result).toEqual([clean]);
            expect(store.get(unit)).toBe(clean);
            expect(stat.cached).toBe(1);
        });

        it('should retry rate limited requests with the rate limit budget', async () => {
            vi.useFakeTimers();
            try {
                const client = makeClient((fragments, call) =>
                    call === 0 ? new LLMRateLimitError('slow down') : translated(fragments),
                );
                const {params, stat} = makeParams(client, {retry: 0, rateLimitRetry: 1});
                const translate = makeTranslator(params);

                const promise = translate('file.md', ['One']);
                const success = expect(promise).resolves.toEqual(['T:One']);

                await vi.runAllTimersAsync();
                await success;

                expect(client.complete).toHaveBeenCalledTimes(2);
                expect(stat.retries).toBe(1);
                expect(stat.requests).toBe(1);
            } finally {
                vi.useRealTimers();
            }
        });

        it('should switch to the fallback model after the primary retries are exhausted', async () => {
            const client = makeClient(() => new LLMRateLimitError('Too Many Requests'));
            const fallback = makeClient(translated);
            const {params, warn, stat} = makeParams(
                client,
                {retry: 0, rateLimitRetry: 0},
                undefined,
                fallback,
            );
            const translate = makeTranslator(params);

            const result = await translate('file.md', ['One']);

            expect(result).toEqual(['T:One']);
            expect(client.complete).toHaveBeenCalledTimes(1);
            expect(fallback.complete).toHaveBeenCalledTimes(1);
            expect(stat.fallbackRequests).toBe(1);
            expect(warn).toHaveBeenCalledWith('file.md', expect.stringContaining('fallback model'));
        });

        it('should not use the fallback model for auth errors', async () => {
            const client = makeClient(() => new LLMAuthError('denied'));
            const fallback = makeClient(translated);
            const {params, stat} = makeParams(client, {}, undefined, fallback);
            const translate = makeTranslator(params);

            await expect(translate('file.md', ['One'])).rejects.toThrow('denied');
            expect(fallback.complete).not.toHaveBeenCalled();
            expect(stat.fallbackRequests).toBe(0);
        });

        it('should rethrow the fallback model error when both models fail', async () => {
            const client = makeClient(() => new LLMRateLimitError('primary down'));
            const fallback = makeClient(() => new LLMRateLimitError('fallback down'));
            const {params, stat} = makeParams(
                client,
                {retry: 0, rateLimitRetry: 0},
                undefined,
                fallback,
            );
            const translate = makeTranslator(params);

            await expect(translate('file.md', ['One'])).rejects.toThrow('fallback down');
            expect(stat.fallbackRequests).toBe(0);
        });

        it('bisects a malformed batch without guessing which fragment was dropped', async () => {
            const client = makeClient((fragments, call) => {
                // First (batched) response merges everything into one fragment.
                if (call === 0) {
                    return ['merged'];
                }
                return translated(fragments);
            });
            const {params, warn} = makeParams(client, {maxBatchTokens: 500});
            const translate = makeTranslator(params);

            const result = await translate('file.md', [
                'One',
                'Two',
                'Three',
                'Four',
                'Five',
                'Six',
            ]);

            expect(result).toEqual(['T:One', 'T:Two', 'T:Three', 'T:Four', 'T:Five', 'T:Six']);
            expect(client.complete).toHaveBeenCalledTimes(3);
            expect(warn).toHaveBeenCalledWith(
                'file.md',
                expect.stringContaining('smaller batches'),
            );
        });

        it('keeps successful siblings when one fragment still has the wrong response count', async () => {
            const first = wrap('Первый текст.');
            const second = wrap('Второй текст.');
            const store = new TranslationStore(
                join(mkdtempSync(join(tmpdir(), 'yfm-ai-fragment-count-')), 'cache.json'),
                'fp',
            );
            const client = makeClient((fragments) => {
                if (fragments.length === 2) {
                    return ['Merged'];
                }
                if (fragments[0] === 'Первый текст.') {
                    return ['First text.', 'Extra text.'];
                }
                return ['Second text.'];
            });
            const {params, stat} = makeParams(client, {maxBatchTokens: 500}, store);

            expect(await makeTranslator(params)('file.md', [first, second])).toEqual([
                first,
                wrap('Second text.'),
            ]);
            expect(client.complete).toHaveBeenCalledTimes(4);
            expect(stat.requests).toBe(4);
            expect(stat.translatedUnits).toBe(1);
            expect(stat.untranslated).toBe(1);
            expect(stat.markupDamaged).toBe(0);
            expect(store.get(first)).toBeUndefined();
            expect(store.get(second)).toBe(wrap('Second text.'));
        });

        it('drops automatic document context when retrying an unseeded echo', async () => {
            const unit = wrap('Задайте условие показа вопроса:');
            const client = makeClient((fragments, call) =>
                call === 0 ? fragments : ['Set the question display condition:'],
            );
            const {params} = makeParams(client, {maxBatchTokens: 500, systemPrompt: '{{context}}'});
            expect(await makeTranslator(params)('ru/page.md', [unit])).toEqual([
                wrap('Set the question display condition:'),
            ]);
            expect(vi.mocked(client.complete).mock.calls[0][0][0].content).toContain(
                'Document context:',
            );
            expect(vi.mocked(client.complete).mock.calls[1][0][0].content).not.toContain(
                'Document context:',
            );
        });

        it('keeps repair positions when a bisected retry half fails', async () => {
            const units = ['Первый текст', 'Второй текст', 'Третий текст', 'Четвертый текст'].map(
                wrap,
            );
            const client = makeClient((_, call) => {
                if (call === 0) {
                    return ['- First text', '- Second text', '- Third text', '- Fourth text'];
                }
                if (call === 1) {
                    return ['merged'];
                }
                if (call === 2) {
                    return new LLMAuthError('denied');
                }
                return ['Third text', 'Fourth text'];
            });
            const {params, stat} = makeParams(client, {maxBatchTokens: 1000});
            expect(await makeTranslator(params)('file.md', units)).toEqual([
                units[0],
                units[1],
                wrap('Third text'),
                wrap('Fourth text'),
            ]);
            expect(stat.markupDamaged).toBe(2);
            expect(client.complete).toHaveBeenCalledTimes(4);
        });

        it('should reject and evict cached defers when the batch fails', async () => {
            const client = makeClient(() => new LLMAuthError('denied'));
            const {params, cache} = makeParams(client);
            const translate = makeTranslator(params);

            await expect(translate('file.md', ['One', 'Two'])).rejects.toThrow('denied');
            expect(cache.size).toBe(0);
        });

        it('should skip oversized units and keep source text', async () => {
            const client = makeClient(translated);
            const {params, warn} = makeParams(client, {maxBatchTokens: 5});
            const translate = makeTranslator(params);

            const oversized = 'x'.repeat(100);
            const result = await translate('file.md', [oversized]);

            expect(result).toEqual([oversized]);
            expect(client.complete).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledWith('file.md', expect.stringContaining('too big'));
        });

        it('should pass document context into prompts', async () => {
            const client = makeClient(translated);
            const {params} = makeParams(client, {systemPrompt: 'CONTEXT: {{context}}'});
            const translate = makeTranslator(params);

            await translate('docs/ru/index.md', ['One'], {title: 'Quickstart'});

            const [messages] = vi.mocked(client.complete).mock.calls[0];
            expect(messages[0].content).toContain(
                'CONTEXT: Document context: document "Quickstart" (file docs/ru/index.md).',
            );
        });

        it('should fall back to file path context without title', async () => {
            const client = makeClient(translated);
            const {params} = makeParams(client, {systemPrompt: 'CONTEXT: {{context}}'});
            const translate = makeTranslator(params);

            await translate('docs/ru/index.md', ['One']);

            const [messages] = vi.mocked(client.complete).mock.calls[0];
            expect(messages[0].content).toContain(
                'CONTEXT: Document context: file docs/ru/index.md.',
            );
        });

        it('should reuse translations from the persistent store', async () => {
            const file = join(mkdtempSync(join(tmpdir(), 'yfm-ai-store-')), 'store.json');
            const fingerprint = cacheFingerprint({model: 'fake'});

            const warmup = new TranslationStore(file, fingerprint);
            warmup.load();
            warmup.set('One', 'T:One');
            warmup.flush();

            const client = makeClient(translated);
            const store = new TranslationStore(file, fingerprint);
            store.load();
            const {params, stat} = makeParams(client, {}, store);
            const translate = makeTranslator(params);

            const result = await translate('file.md', ['One']);

            expect(result).toEqual(['T:One']);
            expect(client.complete).not.toHaveBeenCalled();
            expect(stat.cached).toBe(1);
        });

        it('should save fresh translations into the persistent store', async () => {
            const file = join(mkdtempSync(join(tmpdir(), 'yfm-ai-store-')), 'store.json');
            const fingerprint = cacheFingerprint({model: 'fake'});

            const client = makeClient(translated);
            const store = new TranslationStore(file, fingerprint);
            store.load();
            const {params} = makeParams(client, {}, store);
            const translate = makeTranslator(params);

            await translate('file.md', ['One', 'Two']);
            store.flush();

            const reopened = new TranslationStore(file, fingerprint);
            reopened.load();

            expect(reopened.get('One')).toBe('T:One');
            expect(reopened.get('Two')).toBe('T:Two');
        });

        it('should not poison the store on dry run', async () => {
            const file = join(mkdtempSync(join(tmpdir(), 'yfm-ai-store-')), 'store.json');
            const fingerprint = cacheFingerprint({model: 'fake'});

            const client = makeClient(translated);
            const store = new TranslationStore(file, fingerprint);
            store.load();
            const {params} = makeParams(client, {dryRun: true}, store);
            const translate = makeTranslator(params);

            await translate('file.md', ['One']);
            store.flush();

            expect(store.get('One')).toBeUndefined();
        });

        it('should strip the xliff wrapper before prompting and restore it after', async () => {
            const unit =
                '<source xml:space="preserve">Привет, <g ctype="bold" x-begin="**" x-end="**" id="g-1">мир</g></source>';
            const client = makeClient(translated);
            const {params} = makeParams(client, {maxBatchTokens: 500});
            const translate = makeTranslator(params);

            const result = await translate('file.md', [unit]);

            expect(result).toEqual([
                '<source xml:space="preserve">T:Привет, <g ctype="bold" x-begin="**" x-end="**" id="g-1">мир</g></source>',
            ]);

            const [messages] = vi.mocked(client.complete).mock.calls[0];
            expect(messages[1].content).not.toContain('<source');
            expect(messages[1].content).toContain('Привет, <g ctype="bold"');
        });

        it('should tolerate a stray trailing delimiter in the response', async () => {
            const client = makeClient((fragments) => [...translated(fragments), '']);
            const {params} = makeParams(client);
            const translate = makeTranslator(params);

            const result = await translate('file.md', ['One']);

            expect(result).toEqual(['T:One']);
            expect(client.complete).toHaveBeenCalledTimes(1);
        });

        it('should drop a stray leading delimiter in the response', async () => {
            const client = makeClient((fragments) => ['', ...translated(fragments)]);
            const {params} = makeParams(client);
            const translate = makeTranslator(params);

            const result = await translate('file.md', ['One']);

            expect(result).toEqual(['T:One']);
        });

        it('should keep the source text when the model returns an empty translation', async () => {
            const client = makeClient(() => ['', '']);
            const {params} = makeParams(client);
            const translate = makeTranslator(params);

            const result = await translate('file.md', ['Fake file']);

            expect(result).toEqual(['Fake file']);
        });

        it('should log a request line when a batch is sent', async () => {
            const client = makeClient(translated);
            const {params, request} = makeParams(client);
            const translate = makeTranslator(params);

            await translate('file.md', ['One', 'Two']);

            expect(request).toHaveBeenCalledWith('file.md', expect.stringContaining('2 units'));
        });

        it('should not log request lines on dry run', async () => {
            const client = makeClient(translated);
            const {params, request} = makeParams(client, {dryRun: true});
            const translate = makeTranslator(params);

            await translate('file.md', ['One']);

            expect(request).not.toHaveBeenCalled();
        });

        it('should estimate usage without client calls on dry run', async () => {
            const client = makeClient(translated);
            const {params, stat} = makeParams(client, {dryRun: true});
            const translate = makeTranslator(params);

            const result = await translate('file.md', ['One', 'Two']);

            expect(result).toEqual(['One', 'Two']);
            expect(client.complete).not.toHaveBeenCalled();
            expect(stat.requests).toBe(1);
            expect(stat.inputTokens).toBeGreaterThan(0);
        });
    });
});

describe('inline boundary preservation in model responses', () => {
    it('preserves paired bold placeholders inside a paragraph without retrying', async () => {
        const extracted = extract('Описание. **Метка:** продолжение.', {
            compact: true,
            source: {language: 'ru', locale: 'RU'},
            target: {language: 'zh', locale: 'CN'},
        });
        expect(extracted.units.join('')).toContain('ctype="bold_open"');
        const client = makeClient((parts) =>
            parts.map((part) =>
                part
                    .replace('Описание.', '说明。')
                    .replace('Метка:', '标签：')
                    .replace('продолжение.', '后续内容。')
                    .replace(/(ctype="bold_close"[^>]*\/>)\s+/g, '$1'),
            ),
        );
        const {params, stat} = makeParams(client, {maxBatchTokens: 1000});
        params.targetLanguage = 'zh';
        const translated = await makeTranslator(params)('ru/paired.md', extracted.units);
        expect(String(compose(extracted.skeleton, translated, {useSource: true}))).toBe(
            '说明。 **标签：** 后续内容。',
        );
        expect(client.complete).toHaveBeenCalledTimes(1);
        expect(stat.markupRetried).toBe(0);
        expect(stat.untranslated).toBe(0);
    });
    it('keeps opaque-inline word order without a markup retry', async () => {
        const extracted = extract('Используйте :no-translate[FORMAT-A] здесь.', {
            compact: true,
            source: {language: 'ru', locale: 'RU'},
            target: {language: 'en', locale: 'US'},
        });
        const client = makeClient((parts) =>
            parts.map((p) => p.replace('Используйте ', '').replace('здесь.', 'is used here.')),
        );
        const {params, stat} = makeParams(client, {maxBatchTokens: 1000});
        const translated = await makeTranslator(params)('ru/opaque.md', extracted.units);
        expect(String(compose(extracted.skeleton, translated, {useSource: true}))).toBe(
            ':no-translate[FORMAT-A] is used here.',
        );
        expect(client.complete).toHaveBeenCalledTimes(1);
        expect(stat.markupRetried).toBe(0);
        expect(stat.markupDamaged).toBe(0);
    });
    it('preserves rendered bold at a punctuation boundary and reuses the repaired response', async () => {
        const extracted = extract('**Для токена:** возвращает список.', {
            compact: true,
            source: {language: 'ru', locale: 'RU'},
            target: {language: 'zh', locale: 'CN'},
        });
        const client = makeClient((parts) =>
            parts.map((p) =>
                p
                    .replace('Для токена:', '对于令牌：')
                    .replace('возвращает список.', '返回列表。')
                    .replace(/<\/g>\s+/g, '</g>'),
            ),
        );
        const {params, stat} = makeParams(client, {maxBatchTokens: 1000});
        params.targetLanguage = 'zh';
        const translate = makeTranslator(params),
            translated = await translate('ru/bold.md', extracted.units);
        const rendered = String(compose(extracted.skeleton, translated, {useSource: true}));
        expect(rendered).toBe('**对于令牌：** 返回列表。');
        expect(client.complete).toHaveBeenCalledTimes(1);
        expect(stat.markupDamaged).toBe(0);
        expect(await translate('ru/bold.md', extracted.units)).toEqual(translated);
        expect(client.complete).toHaveBeenCalledTimes(1);
    });
});
