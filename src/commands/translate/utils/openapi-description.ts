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

/** Localize display notation before the provider protects literal code. Match complete code spans
 * so that identifiers, numeric examples, and code blocks retain their original contents. */
export function localizeDateNotation(
    skeleton: unknown,
    units: string[],
    literals: ReadonlySet<number>,
) {
    for (const description of openApiDescriptions(skeleton)) {
        for (const [, ref] of description.matchAll(/%%%(\d+)%%%/g)) {
            const id = Number(ref);
            if (!units[id]?.includes('ЧЧ') && !units[id]?.includes('ГГГГ')) {
                continue;
            }
            const span = literals.has(id)
                ? /^(<source\b[^>]*>)([^<>]*)(<\/source>)$/
                : /(<x\b[^>]*\bctype="code_open"[^>]*\/>)([^<>]*)(<x\b[^>]*\bctype="code_close"[^>]*\/>)/g;
            units[id] = units[id].replace(span, (all, open, value, close) =>
                notation.has(value) ? open + notation.get(value) + close : all,
            );
        }
    }
}
