import type {JSONObject} from '@diplodoc/translation';

/** Extracted OpenAPI description templates. Example payloads may have a property named description too,
 * but only schema-selected leaves have generated unit references. */
export function openApiDescriptions(skeleton: unknown): string[] {
    if (
        !skeleton ||
        typeof skeleton !== 'object' ||
        !('openapi' in skeleton) ||
        typeof skeleton.openapi !== 'string'
    ) {
        return [];
    }
    const descriptions: string[] = [];
    const seen = new WeakSet<object>();
    function visit(node: JSONObject) {
        if (seen.has(node)) {
            return;
        }
        seen.add(node);
        for (const [key, value] of Object.entries(node)) {
            if (key === 'description' && typeof value === 'string') {
                descriptions.push(value);
            } else if (value && typeof value === 'object') {
                visit(value as JSONObject);
            }
        }
    }
    visit(skeleton as JSONObject);
    return descriptions;
}

const notation = new Map([
    ['ЧЧ:ММ', 'HH:MM'],
    ['ЧЧ:ММ:СС', 'HH:MM:SS'],
    ['ГГГГ-ММ-ДД', 'YYYY-MM-DD'],
    ['ДД-ММ-ГГГГ', 'DD-MM-YYYY'],
    ['ДД-ММ-ГГГГ ЧЧ:ММ:СС', 'DD-MM-YYYY HH:MM:SS'],
    ['ГГГГ-ММ-ДД ЧЧ:ММ:СС', 'YYYY-MM-DD HH:MM:SS'],
]);

const wholeUnit = /^(<source\b[^>]*>)([^<>]*)(<\/source>)$/;
const codeSpan =
    /(<x\b[^>]*\bctype="code_open"[^>]*\/>)([^<>]*)(<x\b[^>]*\bctype="code_close"[^>]*\/>)/g;
const leadingCode = /^(<source\b[^>]*>)([^<>]*)(<x\b[^>]*\bctype="code_close"[^>]*\/>)/;
const trailingCode = /(<x\b[^>]*\bctype="code_open"[^>]*\/>)([^<>]*)(<\/source>)$/;

function replaceMask(match: string, open: string, value: string, close: string): string {
    const mask = notation.get(value);
    return mask ? open + mask + close : match;
}

/** Localize display notation before the provider protects literal code. Match complete code spans
 * so that identifiers, numeric examples, and code blocks retain their original contents. */
export function localizeDateNotation(
    skeleton: unknown,
    units: string[],
    literals: ReadonlySet<number>,
) {
    for (const description of openApiDescriptions(skeleton)) {
        for (const ref of description.matchAll(/%%%(\d+)%%%/g)) {
            const id = Number(ref[1]);
            if (!units[id]?.includes('ЧЧ') && !units[id]?.includes('ГГГГ')) {
                continue;
            }
            let unit = units[id].replace(literals.has(id) ? wholeUnit : codeSpan, replaceMask);
            // A lone code marker covers the whole mask only if the other backtick
            // is immediately next to this unit in the description template.
            if (description[ref.index - 1] === '`') {
                unit = unit.replace(leadingCode, replaceMask);
            }
            if (description[ref.index + ref[0].length] === '`') {
                unit = unit.replace(trailingCode, replaceMask);
            }
            units[id] = unit;
        }
    }
}
