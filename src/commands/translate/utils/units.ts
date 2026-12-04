import type {ExtractOptions, JSONObject} from '@diplodoc/translation';
import type {LogConsumer} from '@diplodoc/transform/log';
import type {CodeMode} from './config';

import {isEqual} from 'lodash';
import {extractFrontMatter} from '@diplodoc/liquid';
import {liquidDocument as liquid} from '@diplodoc/transform/lib/liquid';

import {FileLoader, resolveSchemas} from './fs';
import {extract} from './translate';
import {markTableTitle} from './table-title';
import {codeUnitIds, markCodeUnit, snapshotInlineLiterals} from './unit-context';
import {localizeDateNotation} from './openapi-description';

export type TranslationLog = LogConsumer & {readonly deprecationWarnings?: boolean};

export type LoadTranslationUnitsParams = {
    inputRoot?: AbsolutePath;
    /** Read an existing translation verbatim when preparing memory. */
    approvedTarget?: boolean;
    /** Absolute path of the file to read. */
    inputPath: AbsolutePath;
    /** Input-relative path, used for schema resolution. */
    path: string;
    sourceLanguage: string;
    targetLanguage: string;
    vars: Record<string, unknown>;
    log?: TranslationLog;
    /** Code processing mode of the run, see `--code`. Engine default when unset. */
    code?: CodeMode;
};

/**
 * Liquid conditions of a document under `vars`, its frontmatter kept as
 * written. Liquid re-serializes the frontmatter through YAML (indentation,
 * quotes, a no-break space as `\_`), and a translation is composed from this
 * text: every translated file would get a reformatted frontmatter, and the
 * escaped space breaks the extraction of a heading repeating the title. The
 * re-serialized frontmatter stays only when a condition in it changed a value.
 */
export function applyConditions(
    text: string,
    vars: Hash,
    path: string,
    log?: TranslationLog,
): string {
    const result = liquid(text, vars, path, {
        log,
        deprecationWarnings: log?.deprecationWarnings,
        conditions: 'strict',
        substitutions: false,
        cycles: false,
    }) as string;

    try {
        const [frontmatter, , raw] = extractFrontMatter(text);
        if (!raw) {
            return result;
        }

        const [evaluated, body] = extractFrontMatter(result);

        return isEqual(evaluated, frontmatter) ? raw + body : result;
    } catch {
        // A frontmatter YAML cannot parse stays as liquid left it.
        return result;
    }
}

export type LoadedTranslationUnits = {
    content: FileLoader<string | object>;
    units: string[];
    skeleton?: string | JSONObject;
    schemas?: ExtractOptions['schemas'];
    ajvOptions?: ExtractOptions['ajvOptions'];
    /** Parts of the file the engine left untranslated, one line each. */
    warnings: string[];
    tableTitles?: number[][];
    /** Source-owned whole inline-code units, indexed in the final units array. */
    literalUnitIds?: ReadonlySet<number>;
};

/**
 * Loads a file and extracts translation units exactly the way the AI
 * translate run does: same liquid handling, same extract options.
 *
 * Any consumer that needs cache-key parity with translation (seeding,
 * cache inspection) must go through this helper - a single divergence
 * in preprocessing changes unit texts and silently misses the cache.
 */
export async function loadTranslationUnits(
    params: LoadTranslationUnitsParams,
): Promise<LoadedTranslationUnits> {
    const {inputPath, path, sourceLanguage, targetLanguage, vars, code, log} = params;

    const content = new FileLoader(inputPath);
    await content.load(params.inputRoot);

    if (Object.keys(vars).length && content.isString) {
        content.set(applyConditions(content.data as string, vars, inputPath, log));
    }

    if (!content.data) {
        return {content, units: [], warnings: []};
    }

    const {schemas, ajvOptions} = await resolveSchemas({content: content.data, path});
    const inlineLiterals = snapshotInlineLiterals(content.data);
    const {units, skeleton, warnings, tableTitles} = extract(
        content.data,
        {
            compact: true,
            originalFile: path,
            code,
            // Unit texts are cache and seed keys: with document-wide placeholder
            // ids a unit's text depends on the markup above it, so a section
            // added at the top of a file invalidates every unit below.
            unitLocalIds: true,
            source: {language: sourceLanguage, locale: 'RU'},
            target: {language: targetLanguage, locale: 'US'},
            schemas,
            ajvOptions,
        },
        log,
    );

    const titleIds = new Set(tableTitles.flat());
    const codeIds =
        typeof content.data === 'string' && typeof skeleton === 'string'
            ? codeUnitIds(content.data, skeleton)
            : new Set<number>();
    const contextualUnits = units.map((unit, index) => {
        if (titleIds.has(index)) return markTableTitle(unit);
        return codeIds.has(index) ? markCodeUnit(unit) : unit;
    });
    const paddedUnits =
        typeof content.data === 'string'
            ? preserveLinkPadding(content.data, contextualUnits)
            : contextualUnits;
    const literalUnitIds = inlineLiterals(skeleton, units);
    if (
        !params.approvedTarget &&
        sourceLanguage.split('-')[0] === 'ru' &&
        targetLanguage.split('-')[0] === 'en'
    ) {
        localizeDateNotation(skeleton, paddedUnits, literalUnitIds);
    }
    return {
        content,
        units: paddedUnits,
        skeleton,
        schemas,
        ajvOptions,
        warnings,
        tableTitles,
        literalUnitIds,
    };
}

/** The extractor normalizes link padding; keep it in the original placeholder attributes. */
function preserveLinkPadding(markdown: string, units: string[]): string[] {
    const padding = new Map<string, string | undefined>();
    for (const [, spaces, url] of markdown.matchAll(/\]\(([ \t]*)<?([^\s)<>]+)>?/g)) {
        const key = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
        if (!padding.has(key)) {
            padding.set(key, spaces);
        } else if (padding.get(key) !== spaces) {
            // The same URL with different formatting cannot be identified by URL alone.
            padding.set(key, undefined);
        }
    }
    return units.map((unit) =>
        unit.replace(/<g\b[^>]*\bctype="link"[^>]*>/g, (tag) =>
            tag.replace(/\]\([ \t]*(<?)([^\s)<>]+)/g, (match, angle, url) => {
                const original = padding.get(url);
                return original ? '](' + original + angle + url : match;
            }),
        ),
    );
}
