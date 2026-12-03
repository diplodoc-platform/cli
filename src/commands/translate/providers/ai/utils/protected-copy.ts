import type {Token} from '~/core/markdown/parser';

import {
    directiveParser,
    registerContainerDirective,
    registerInlineDirective,
    registerLeafBlockDirective,
} from '@diplodoc/directive';
import yfmTable from '@diplodoc/transform/plugins/table';
import MarkdownIt from 'markdown-it';

const directive = 'no-translate';
const inline = 'protected_copy_inline';
const block = 'protected_copy_block';
const markdown = new MarkdownIt({html: true})
    .use(yfmTable, {deprecationWarnings: false})
    .use(directiveParser());

function capture(token: Token, content?: string): true {
    token.content = content ?? '';
    return true;
}

registerInlineDirective(markdown, directive, (state, {content}) =>
    capture(state.push(inline, '', 0), content?.raw),
);
registerLeafBlockDirective(markdown, directive, (state, {inlineContent}) =>
    capture(state.push(block, '', 0), inlineContent?.raw),
);
registerContainerDirective(markdown, directive, (state, {content}) =>
    capture(state.push(block, '', 0), content.raw),
);

function inlineLines(token: Token): Token[][] {
    const children =
        token.type === 'html_block'
            ? markdown.parseInline(token.content, {})[0]?.children
            : token.children;
    const lines: Token[][] = [[]];
    for (const child of children ?? []) {
        if (child.type === 'softbreak' || child.type === 'hardbreak') {
            lines.push([]);
        } else {
            lines[lines.length - 1].push(child);
        }
    }
    return lines;
}

/** Count unwrapped literals in visible prose, excluding destinations and comments. */
function countLiteral(line: Token[], literal: string): number {
    const explicit = line.filter((token) => token.type === inline && token.content === literal);
    const prose = line.map((token) => (token.type === 'text' ? token.content : '\0')).join('');
    const escaped = literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const exact = new RegExp(
        String.raw`(?<![\p{L}\p{N}_/@]|[\p{L}\p{N}][.:-])${escaped}(?![\p{L}\p{N}_]|[.:-][\p{L}\p{N}])`,
        'gu',
    );
    return explicit.length + Array.from(prose.matchAll(exact)).length;
}

/** Accept an old unwrapped literal only on the corresponding line of the same block. */
export function keepsProtectedCopy(source: string, target: string): boolean {
    if (!source.includes(directive)) {
        return true;
    }

    const from = markdown.parse(source, {});
    const to = markdown.parse(target, {});
    const sameStructure =
        from.length === to.length &&
        from.every((token, i) => token.type === to[i].type && token.tag === to[i].tag);

    return from.every((token, i) => {
        if (token.type === block && token.content) {
            return sameStructure && token.content === to[i].content;
        }

        const lines = inlineLines(token);
        return lines.every((line, j) => {
            const protectedText = new Set(
                line
                    .filter((child) => child.type === inline && child.content)
                    .map((child) => child.content),
            );
            if (!protectedText.size) {
                return true;
            }
            if (!sameStructure) {
                return false;
            }
            const translated = inlineLines(to[i]);
            return (
                lines.length === translated.length &&
                [...protectedText].every(
                    (literal) =>
                        countLiteral(translated[j], literal) >= countLiteral(line, literal),
                )
            );
        });
    });
}
