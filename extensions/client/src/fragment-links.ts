import {type DefaultTreeAdapterMap, parseFragment} from 'parse5';

export function qualifyFragmentLinks(html: string, outputPath: string): string {
    if (!/\bhref\s*=\s*["']?[#&]/iu.test(html)) {
        return html;
    }

    const documentPath = outputPath.split('/').map(encodeURIComponent).join('/');

    const replacements: {start: number; end: number; value: string}[] = [];
    function visit(node: DefaultTreeAdapterMap['node']) {
        if (
            'tagName' in node &&
            node.tagName === 'a' &&
            node.namespaceURI === 'http://www.w3.org/1999/xhtml'
        ) {
            const href = node.attrs.find((attribute) => attribute.name === 'href')?.value;
            const location = node.sourceCodeLocation?.attrs?.href;
            if (href?.startsWith('#') && location) {
                const value = (documentPath + href)
                    .replaceAll('&', '&amp;')
                    .replaceAll('"', '&quot;');
                replacements.push({
                    start: location.startOffset,
                    end: location.endOffset,
                    value: `href="${value}" data-cli-fragment`,
                });
            }
        }
        if ('childNodes' in node) {
            node.childNodes.forEach(visit);
        }
    }

    visit(parseFragment(html, {sourceCodeLocationInfo: true}));
    let cursor = 0;
    const fragments: string[] = [];
    for (const {start, end, value} of replacements) {
        fragments.push(html.slice(cursor, start), value);
        cursor = end;
    }
    return fragments.join('') + html.slice(cursor);
}
