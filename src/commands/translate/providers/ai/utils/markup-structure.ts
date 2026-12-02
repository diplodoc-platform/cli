import {compose, extract} from '@diplodoc/translation';

const TAG = /<\/?(?:g|x)\b[^>]*>/g;
const attr = (tag: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1];

/** Restore symmetric markup crossing a unit boundary before parsing it. */
function boundaries(source: string): [string, string] {
    const before: string[] = [];
    const open: string[] = [];
    for (const [tag] of source.matchAll(/<x\b[^>]*\/>/g)) {
        const marker = attr(tag, 'equiv-text');
        const type = attr(tag, 'ctype') || '';
        if (!marker || !/^(?:\*{1,3}|_{1,3}|`+|~~|\^)$/.test(marker)) {
            continue;
        }
        if (type.endsWith('_open')) {
            open.push(marker);
        } else if (type.endsWith('_close')) {
            const index = open.lastIndexOf(marker);
            if (index < 0) {
                before.push(marker);
            } else {
                open.splice(index, 1);
            }
        }
    }
    const linkPrefix =
        source.includes('ctype="link_text_part_close"') &&
        !source.includes('ctype="link_text_part_open"')
            ? '['
            : '';
    return [before.reverse().join('') + linkPrefix, open.reverse().join('')];
}

/** Structural inventory from the same YFM extractor used by translation. */
export function markupSignature(markdown: string): string[] {
    const {skeleton, units, warnings} = extract(markdown, {
        // Internal comparison of generated alternatives must not report source deprecations again.
        deprecationWarnings: false,
        compact: false,
        source: {language: 'en', locale: 'US'},
        target: {language: 'ru', locale: 'RU'},
    });
    if (warnings?.length) {
        throw new Error('Cannot safely parse fragment markup');
    }
    // Empty lines separate blocks. Do not erase them along with the spaces
    // between sentences: that would accept a newly invented paragraph.
    const blockBreaks = skeleton.trim().match(/\r?\n[\t ]*(?:\r?\n[\t ]*)+/g)?.length || 0;
    const result = [
        'skeleton:' + skeleton.replace(/%%%\d+%%%/g, '').replace(/\s+/g, ''),
        'block-breaks:' + blockBreaks,
    ];
    for (const unit of units) {
        const parents: string[] = [];
        for (const [tag] of unit.matchAll(TAG)) {
            if (tag.startsWith('</g')) {
                parents.pop();
                continue;
            }
            const key = tag.replace(/\s+id="[^"]*"/g, '');
            result.push([...parents, key].join('/'));
            if (tag.startsWith('<g')) {
                parents.push(key);
            }
        }
    }
    return result.sort((left, right) => left.localeCompare(right));
}

/** Keep protected inline nodes inside prose while inspecting extraction structure.
 * The extractor otherwise hoists a leading opaque inline into its skeleton.
 * Match whole XML tags so the same literal inside a URL/attribute stays untouched.
 */
const XML_TAG = /<\/?[gx]\b(?:"[^"]*"|'[^']*'|[^'">])*?>/g;
function plainOpaqueUnit(text: string): boolean {
    const tags = [...text.matchAll(XML_TAG)].map((match) => match[0]);
    return (
        tags.length > 0 &&
        tags.every((tag) => tag.startsWith('<x') && attr(tag, 'ctype') === 'no_translate_inline') &&
        !/[\\`*_~^#{}[\]<>]/.test(text.replace(XML_TAG, ''))
    );
}
function inlineContext(text: string, carrier: string): string {
    return text.replace(XML_TAG, (tag) =>
        tag.startsWith('<x') && attr(tag, 'ctype') === 'no_translate_inline'
            ? carrier + ' ' + tag + ' ' + carrier
            : tag,
    );
}

/** Returns an actionable retry reason when a translation changes YFM structure. */
export function markupStructureIssue(source: string, translation: string): string | undefined {
    if (source === translation) {
        return undefined;
    }
    try {
        const [before, after] = boundaries(source);
        // Link titles can reference units outside this fragment. A stable
        // stand-in lets compose render the link without those other units.
        // Escape raw HTML for the XML reader so it reaches the YFM parser
        // instead of being silently discarded as an unknown XML element.
        const render = (text: string) =>
            String(
                compose(
                    before + '%%%0%%%' + after,
                    [
                        `<source xml:space="preserve">${text.replace(/%%%([0-9]+)%%%/g, 'unit-reference-$1').replace(/<(?!\/?[gx]\b)[^>]+>/g, (tag) => tag.replace(/</g, '&lt;').replace(/>/g, '&gt;'))}</source>`,
                    ],
                    {useSource: true},
                ),
            );
        // Validate the original XML before introducing comparison-only context.
        const renderedSource = render(source);
        const renderedTranslation = render(translation);
        let carrier = 'inlinecontext';
        while (source.includes(carrier) || translation.includes(carrier)) {
            carrier += 'x';
        }
        const normalize = plainOpaqueUnit(source) && plainOpaqueUnit(translation);
        const expected = markupSignature(
            normalize ? render(inlineContext(source, carrier)) : renderedSource,
        );
        const actual = markupSignature(
            normalize ? render(inlineContext(translation, carrier)) : renderedTranslation,
        );
        if (JSON.stringify(expected) !== JSON.stringify(actual)) {
            return 'The translation changed Markdown/YFM structure. Preserve the original formatting, links, code, directives and placeholders; do not add formatting to plain text.';
        }
    } catch {
        return 'The translation could not be checked as Markdown/YFM. Preserve every source placeholder and return only the translated text with no new markup.';
    }
    return undefined;
}
