import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compose} from '@diplodoc/translation';
import {describe, expect, it} from 'vitest';

import {alignTranslationUnits} from '../providers/ai/utils/seed';

import {localizeDateNotation} from './openapi-description';
import {loadTranslationUnits} from './units';

async function load(description: string, from = 'ru', to = 'en', approvedTarget = false) {
    const file = join(mkdtempSync(join(tmpdir(), 'openapi-memory-')), 'api.yaml');
    writeFileSync(
        file,
        JSON.stringify({
            openapi: '3.0.3',
            info: {title: 'Demo', version: '1', description},
            paths: {},
            components: {schemas: {Mask: {type: 'string', example: 'ЧЧ:ММ'}}},
        }),
    );
    const result = await loadTranslationUnits({
        inputPath: file as AbsolutePath,
        path: from + '/api.yaml',
        sourceLanguage: from,
        approvedTarget,
        targetLanguage: to,
        vars: {},
    });
    if (!result.skeleton) {
        throw new Error('Missing OpenAPI skeleton');
    }
    return {...result, skeleton: result.skeleton};
}

describe('OpenAPI description memory', () => {
    it('reuses the complete approved name at the start of a sentence', async () => {
        const ru = await load('Каталог помогает магазинам.');
        const approved = ':no-translate[Catalog API] helps stores.';
        const en = await load(approved, 'en', 'ru');
        const {pairs} = alignTranslationUnits(ru, en, {source: 'ru', target: 'en'});
        const target = new Map(pairs.map(([s, t]) => [s, t]));
        const output = compose(
            ru.skeleton,
            ru.units.map((u) => target.get(u) ?? u),
            {useSource: true},
        ) as {info: {description: string}};
        expect(output.info.description).toBe(approved);
        expect(pairs.find(([source]) => source.includes('Каталог'))?.[2]).toBe(true);
    });

    it('keeps a protected term once when both locales supply it', async () => {
        const name = ':no-translate[Widgets & Tools]';
        const ru = await load(name + ' помогает магазинам.');
        const approved = name + ' helps stores.';
        const en = await load(approved, 'en', 'ru', true);
        const {pairs} = alignTranslationUnits(ru, en, {source: 'ru', target: 'en'});
        const target = new Map(pairs.map(([s, t]) => [s, t]));
        const output = compose(
            ru.skeleton,
            ru.units.map((u) => target.get(u) ?? u),
            {useSource: true},
        ) as {info: {description: string}};
        expect(output.info.description).toBe(approved);
    });

    it('never pairs a date example with an extra sentence from the previous translation', async () => {
        const ru = await load(
            'Запись использует RFC 3339 с часовым поясом GMT. Образец: `2024-01-01`.',
        );
        const en = await load(
            'Log entries use :no-translate[RFC 3339] relative to :no-translate[GMT]. Sample: `2024-01-01`.',
            'en',
            'ru',
        );
        const {pairs} = alignTranslationUnits(ru, en, {source: 'ru', target: 'en'});
        expect(
            pairs.filter(([s, t]) => s.includes('Образец') && t.includes('Log entries use')),
        ).toEqual([]);
    });

    it.each([
        ['`ЧЧ:ММ` - формат времени', '`HH:MM` - формат времени'],
        ['Формат времени: `ЧЧ:ММ`', 'Формат времени: `HH:MM`'],
        ['`ЧЧ:ММ` или `ЧЧ:ММ:СС`', '`HH:MM` или `HH:MM:SS`'],
        ['ЧЧ:ММ или `поле`', 'ЧЧ:ММ или `поле`'],
        ['`поле` или ЧЧ:ММ', '`поле` или ЧЧ:ММ'],
        ['ЧЧ:ММ', 'ЧЧ:ММ'],
    ])('round-trips notation at description boundaries: %s', async (input, expected) => {
        const {skeleton, units} = await load(input);
        const output = compose(skeleton, units, {useSource: true}) as {info: {description: string}};
        expect(output.info.description).toBe(expected);
    });

    it('localizes a whole mask when one backtick is in the template', () => {
        const open = '<x ctype="code_open" equiv-text="`" id="x-1"/>';
        const close = '<x ctype="code_close" equiv-text="`" id="x-2"/>';
        const description = '`%%%0%%%\n\n%%%1%%%`\n\n`prefix_%%%2%%%\n\n%%%3%%%_suffix`';
        const skeleton = {openapi: '3.0.3', info: {description}};
        const leading = `<source>ЧЧ:ММ${close} - формат времени</source>`;
        const trailing = `<source>Формат времени: ${open}ЧЧ:ММ</source>`;
        const units = [leading, trailing, leading, trailing];
        localizeDateNotation(skeleton, units, new Set());
        const output = compose(skeleton, units, {useSource: true}) as typeof skeleton;
        expect(output.info.description.split('\n\n')).toEqual([
            '`HH:MM` - формат времени',
            'Формат времени: `HH:MM`',
            '`prefix_ЧЧ:ММ` - формат времени',
            'Формат времени: `ЧЧ:ММ_suffix`',
        ]);
    });

    it('localizes whole notation masks without changing identifiers, examples, or fenced code', async () => {
        const text =
            'Формат: `ЧЧ:ММ:СС`, `ДД-ММ-ГГГГ`, `ГГГГ-ММ-ДД`. Поле `getЧЧ:ММ`.\n\n```text\nЧЧ:ММ\n```';
        const ru = await load(text);
        const output = compose(ru.skeleton, ru.units, {useSource: true}) as {
            info: {description: string};
            components: {schemas: {Mask: {example: string}}};
        };
        expect(output.info.description).toBe(
            text
                .replace('ЧЧ:ММ:СС', 'HH:MM:SS')
                .replace('ДД-ММ-ГГГГ', 'DD-MM-YYYY')
                .replace('ГГГГ-ММ-ДД', 'YYYY-MM-DD'),
        );
        expect(output.components.schemas.Mask.example).toBe('ЧЧ:ММ');
        const approved = await load(text, 'ru', 'en', true);
        expect(
            (compose(approved.skeleton, approved.units, {useSource: true}) as typeof output).info
                .description,
        ).toBe(text);
        const zh = await load(text, 'ru', 'zh');
        expect(
            (compose(zh.skeleton, zh.units, {useSource: true}) as typeof output).info.description,
        ).toBe(text);
    });
});
