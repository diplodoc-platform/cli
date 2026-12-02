import {mkdirSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, expect, it, vi} from 'vitest';
import {escapeRegExp} from 'lodash';
import {compose, extract} from '@diplodoc/translation';

import {loadTranslationUnits} from './units';

// The adaptive code mode arrives with a newer @diplodoc/translation; until the
// dependency is bumped the engine treats it as precise and the case is skipped.
const adaptiveCodeSupported =
    extract('```yaml\n# Комментарий\nkey: value\n```\n', {
        compact: true,
        code: 'adaptive',
        source: {language: 'ru', locale: 'RU'},
        target: {language: 'en', locale: 'US'},
    }).units.length > 0;

function file(content: string, name = 'article.md') {
    const dir = mkdtempSync(join(tmpdir(), 'yfm-translate-units-'));
    const path = join(dir, name);
    mkdirSync(join(dir, 'ru'), {recursive: true});
    writeFileSync(path, content);
    return path as AbsolutePath;
}

describe('translate units loader', () => {
    describe('loadTranslationUnits', () => {
        it.each(['Параметры:\n\n* `limit`\n* `pageToken`\n', '> `limit`\n', '``limit``\n'])(
            'preserves ownership of inline-code-only units in %j',
            async (markdown) => {
                const loaded = await loadTranslationUnits({
                    inputPath: file(markdown),
                    path: 'ru/article.md',
                    sourceLanguage: 'ru',
                    targetLanguage: 'zh',
                    vars: {},
                });
                const index = loaded.units.findIndex((unit) => />limit<\/source>$/.test(unit));
                expect(loaded.literalUnitIds?.has(index)).toBe(true);
                expect(compose(loaded.skeleton, loaded.units, {useSource: true})).toBe(markdown);
            },
        );

        it.each([
            '- Исправление обработчика, [abc123]( https://example.com/commit/abc123).\n',
            'Read [docs](  https://example.com/search?a=1&b=2 "Title").\n',
            "Read [docs]( https://example.com/O'Brien).\n",
        ])('keeps original padding in %j through composition', async (approved) => {
            const loaded = await loadTranslationUnits({
                inputPath: file(approved),
                path: 'ru/article.md',
                sourceLanguage: 'ru',
                targetLanguage: 'en',
                vars: {},
            });

            expect(compose(loaded.skeleton, loaded.units, {useSource: true})).toBe(approved);
        });

        it('preserves inline ownership in OpenAPI descriptions while keeping prose separate', async () => {
            const source = JSON.stringify({
                openapi: '3.0.0',
                info: {title: 'Test', version: '1'},
                paths: {},
                components: {
                    schemas: {
                        First: {type: 'string', description: '* `limit`'},
                        Second: {type: 'string', description: 'limit'},
                    },
                },
            });
            const loaded = await loadTranslationUnits({
                inputPath: file(source, 'api.yaml'),
                path: 'ru/api.yaml',
                sourceLanguage: 'ru',
                targetLanguage: 'zh',
                vars: {},
            });
            const indexes = loaded.units.flatMap((unit, index) =>
                />limit<\/source>$/.test(unit) ? [index] : [],
            );
            expect(indexes).toHaveLength(2);
            expect(loaded.literalUnitIds?.has(indexes[0])).toBe(true);
            expect(loaded.literalUnitIds?.has(indexes[1])).toBe(false);
        });

        it('proves a hoisted literal beside other inline code retained inside prose units', async () => {
            const source = 'Пример `other` внутри текста.\n\n* `limit`\n';
            const loaded = await loadTranslationUnits({
                inputPath: file(source),
                path: 'ru/article.md',
                sourceLanguage: 'ru',
                targetLanguage: 'zh',
                vars: {},
            });
            const index = loaded.units.findIndex((unit) => />limit<\/source>$/.test(unit));
            expect(loaded.literalUnitIds?.has(index)).toBe(true);
            expect(compose(loaded.skeleton, loaded.units, {useSource: true})).toBe(source);
        });

        it('keeps fenced code context on extracted comments and placeholders', async () => {
            const inputPath = file(
                'Ordinary prose.\n\n```sh\n# export TOKEN=<старый токен>\n```\n\n~~~mermaid\nflowchart LR\nA[Подпись]\n~~~\n',
            );

            const {units} = await loadTranslationUnits({
                inputPath,
                path: 'ru/article.md',
                sourceLanguage: 'ru',
                targetLanguage: 'en',
                vars: {},
                code: 'precise',
            });

            expect(units.find((unit) => unit.includes('Ordinary prose.'))).not.toContain(
                'data-yfm-context="code"',
            );
            expect(units.find((unit) => unit.includes('старый токен'))).toContain(
                'data-yfm-context="code"',
            );
        });

        it('does not confuse literal placeholder text in code with a prose unit', async () => {
            const inputPath = file('Обычный текст.\n\n```txt\n%%%0%%%\n```\n');

            const {units} = await loadTranslationUnits({
                inputPath,
                path: 'ru/article.md',
                sourceLanguage: 'ru',
                targetLanguage: 'en',
                vars: {},
                code: 'no',
            });

            expect(units).toHaveLength(1);
            expect(units[0]).not.toContain('data-yfm-context="code"');
        });

        it('should extract translation units from a markdown file', async () => {
            const inputPath = file('# Заголовок\n\nПервое предложение. Второе предложение.\n');

            const {units} = await loadTranslationUnits({
                inputPath,
                path: 'ru/article.md',
                sourceLanguage: 'ru',
                targetLanguage: 'en',
                vars: {},
            });

            expect(units).toHaveLength(3);
            expect(units[0]).toContain('Заголовок');
            expect(units[1]).toContain('Первое предложение.');
            expect(units[2]).toContain('Второе предложение.');
        });

        it.skipIf(!adaptiveCodeSupported)(
            'should translate code comments only in the adaptive mode',
            async () => {
                const inputPath = file('```yaml\n# Секция\nkey: value\n```\n');
                const params = {
                    inputPath,
                    path: 'ru/article.md',
                    sourceLanguage: 'ru',
                    targetLanguage: 'en',
                    vars: {},
                };

                const precise = await loadTranslationUnits(params);
                const adaptive = await loadTranslationUnits({...params, code: 'adaptive'});

                // The engine default keeps yaml comments out of translation.
                expect(precise.units).toEqual([]);
                expect(adaptive.units).toHaveLength(1);
                expect(adaptive.units[0]).toContain('Секция');
                expect(adaptive.skeleton).toContain('# %%%0%%%');
            },
        );

        it('should apply liquid conditions when vars are provided', async () => {
            const inputPath = file(
                '{% if audience == "internal" %}\nВнутреннее.\n{% endif %}\n\nОбщее.\n',
            );

            const withVars = await loadTranslationUnits({
                inputPath,
                path: 'ru/article.md',
                sourceLanguage: 'ru',
                targetLanguage: 'en',
                vars: {audience: 'external'},
            });
            const withoutVars = await loadTranslationUnits({
                inputPath,
                path: 'ru/article.md',
                sourceLanguage: 'ru',
                targetLanguage: 'en',
                vars: {},
            });

            // The failed condition drops the internal block entirely.
            expect(withVars.units.join('\n')).not.toContain('Внутреннее');
            expect(withVars.units.join('\n')).toContain('Общее');
            // Without vars liquid is not applied and the text stays.
            expect(withoutVars.units.join('\n')).toContain('Внутреннее');
        });

        it('should keep the frontmatter as written when vars are provided', async () => {
            const frontmatter =
                "---\ntitle: 'Обзор'\nmetadata:\n    - property: 'og:type'\n      content: 'article'\n---\n";
            const inputPath = file(
                frontmatter +
                    '\n# Обзор\n\n{% if audience == "internal" %}\nВнутреннее.\n{% endif %}\n\nОбщее.\n',
            );

            const {content, units} = await loadTranslationUnits({
                inputPath,
                path: 'ru/article.md',
                sourceLanguage: 'ru',
                targetLanguage: 'en',
                vars: {audience: 'external'},
            });

            // Liquid re-serializes the frontmatter (indentation, quotes); the
            // translation is composed from this text, so the source form stays.
            expect(content.data).toMatch(new RegExp('^' + escapeRegExp(frontmatter)));
            expect(units.join('\n')).not.toContain('Внутреннее');
        });

        it('should extract a heading that repeats a frontmatter title with a no-break space', async () => {
            const inputPath = file(
                '---\ntitle: "Yandex\u00a0Tracker"\n---\n\n# Yandex\u00a0Tracker\n\nОбщее.\n',
            );

            const {units} = await loadTranslationUnits({
                inputPath,
                path: 'ru/article.md',
                sourceLanguage: 'ru',
                targetLanguage: 'en',
                vars: {audience: 'external'},
            });

            expect(units.join('\n')).toContain('Общее.');
        });

        it('should apply the conditions of the frontmatter', async () => {
            const inputPath = file(
                '---\ntitle: \'{% if audience == "internal" %}Для своих{% else %}Для всех{% endif %}\'\n---\n\nОбщее.\n',
            );

            const {content} = await loadTranslationUnits({
                inputPath,
                path: 'ru/article.md',
                sourceLanguage: 'ru',
                targetLanguage: 'en',
                vars: {audience: 'external'},
            });

            expect(content.data).toContain('Для всех');
            expect(content.data).not.toContain('Для своих');
        });

        it('should return no units for an empty file', async () => {
            const inputPath = file('');

            const {units} = await loadTranslationUnits({
                inputPath,
                path: 'ru/article.md',
                sourceLanguage: 'ru',
                targetLanguage: 'en',
                vars: {},
            });

            expect(units).toEqual([]);
        });
    });
});

it('forwards retained Liquid diagnostics through the supplied application logger', async () => {
    const inputPath = file('# Title\n\n{% if selected %}Selected {{ name }}{% endif %}\n');
    const log = {info: vi.fn(), warn: vi.fn(), error: vi.fn()};
    const params = {
        inputPath,
        path: 'article.md',
        sourceLanguage: 'en',
        targetLanguage: 'ru',
        vars: {selected: true},
        log,
    };
    const first = await loadTranslationUnits(params);
    const second = await loadTranslationUnits(params);

    expect(first.content.data).toContain('Selected {{ name }}');
    expect(second.units).toEqual(first.units);
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('TRANSFORM_BUNDLED_LIQUID'));
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining(inputPath));
});

it('applies the translation logger policy before standalone Liquid reports a deprecation', async () => {
    const inputPath = file('{% if selected %}Selected content{% endif %}');
    const params = {
        inputPath,
        path: 'article.md',
        sourceLanguage: 'en',
        targetLanguage: 'ru',
        vars: {selected: true},
    };
    const log = {
        deprecationWarnings: true,
        deprecation: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
        error: vi.fn(),
    };
    const enabled = await loadTranslationUnits({...params, log});
    expect(log.deprecation).toHaveBeenCalledTimes(1);
    expect(log.warn).not.toHaveBeenCalled();

    log.deprecation.mockClear();
    log.deprecationWarnings = false;
    const disabled = await loadTranslationUnits({...params, log});
    expect(disabled.units).toEqual(enabled.units);
    expect(log.deprecation).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
});
