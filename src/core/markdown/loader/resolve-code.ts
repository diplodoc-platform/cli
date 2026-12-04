import type {MarkdownIt, Token} from '~/core/markdown/parser';
import type {Scalar} from 'yaml';
import type {Location, Plugin} from '../types';

// @ts-ignore
import deflist from 'markdown-it-deflist';
import {directiveParser, registerContainerDirective} from '@diplodoc/directive';
import footnotes from '@diplodoc/transform/plugins/footnotes';
import imsize from '@diplodoc/transform/plugins/imsize';
import yfmTable from '@diplodoc/transform/plugins/table';
import term from '@diplodoc/transform/plugins/term';
import {visibility} from '@diplodoc/transform/plugins/visibility';
import {sortedIndex, sortedLastIndex} from 'lodash';
import {parseDocument, parse as parseYaml, visit} from 'yaml';

import {createNoTranslatePlugin, cut, notes, tabs} from '../block-containers';
import {MarkdownItConstructor, observeInlineBackticks} from '../parser';

export type AssetCodeSyntax = {
    allowHtml?: boolean;
    multilineTermDefinitions?: boolean;
    mathPlugin?: Plugin;
};

// Directive names are case-insensitive and normalize an underscore to a hyphen.
const PAGE_CONSTRUCTOR_MARKER = /:::[ \t]*page[-_]constructor/i;

type InlineSource = {
    source: string;
    start: number;
    end: number;
    toDocumentOffset: (offset: number) => number;
};

function computeLineStarts(lines: string[]): number[] {
    const lineStarts: number[] = [0];
    for (let i = 1; i < lines.length; i++) {
        const lineEndingLength = 1; //lines[i - 1].endsWith('\r') ? 2 : 1;
        lineStarts[i] = lineStarts[i - 1] + lines[i - 1].length + lineEndingLength;
    }
    return lineStarts;
}

const lineToCharPosition = (line: number, lineStarts: number[], content: string): number =>
    line >= lineStarts.length ? content.length : lineStarts[line];

function captureBlockSource(
    md: MarkdownIt,
    content: string,
    codes: Location[],
    includeIndentedCode: boolean,
    inlineSources: WeakMap<Token, InlineSource> | undefined,
) {
    const carriageReturns: number[] = [];
    for (const {index} of content.matchAll(/\r\n/g)) {
        carriageReturns.push(index - carriageReturns.length);
    }
    const originalOffset = (offset: number) => offset + sortedLastIndex(carriageReturns, offset);
    type BlockState = InstanceType<typeof md.block.State>;
    const origins = new WeakMap<BlockState, number>();
    const tokenize = md.block.tokenize.bind(md.block);
    let activeState: BlockState | undefined;

    md.block.tokenize = (state, start, end) => {
        const previous = activeState;
        activeState = state;
        try {
            tokenize(state, start, end);
        } finally {
            activeState = previous;
        }
    };

    md.block.State = class extends md.block.State {
        constructor(...args: ConstructorParameters<typeof md.block.State>) {
            super(...args);
            if (!activeState) {
                origins.set(this, 0);
                return;
            }

            // Glossary terms parse a trimmed fragment ending on the last line the
            // definition consumed. Verify the fragment before using its parent offsets.
            const parentOrigin = origins.get(activeState);
            const parentSource = activeState.src;
            let end = activeState.eMarks[activeState.line];
            while (end > 0 && /\s/.test(parentSource[end - 1])) {
                end--;
            }
            const start = end - this.src.length;
            if (
                parentOrigin !== undefined &&
                start >= 0 &&
                parentSource.startsWith(this.src, start)
            ) {
                origins.set(this, parentOrigin + start);
            }
        }

        override push(type: string, tag: string, nesting: -1 | 0 | 1) {
            const token = super.push(type, tag, nesting);
            if (type !== 'inline' || !inlineSources) {
                return token;
            }

            // Capture line bounds when the rule provides its map. Tables restore
            // their cell bounds afterward, and glossary terms rebase child maps.
            Object.defineProperty(token, 'map', {
                configurable: true,
                enumerable: true,
                get: () => null,
                set: (map: Token['map']) => {
                    Object.defineProperty(token, 'map', {
                        value: map,
                        writable: true,
                        configurable: true,
                        enumerable: true,
                    });
                    const origin = origins.get(this);
                    if (origin !== undefined && map && map[0] < map[1]) {
                        const start = this.bMarks[map[0]];
                        const end = this.eMarks[map[1] - 1];
                        inlineSources.set(token, {
                            source: this.src,
                            start,
                            end,
                            toDocumentOffset: (offset) => originalOffset(origin + start + offset),
                        });
                    }
                },
            });
            return token;
        }

        override getLines(begin: number, end: number, indent: number, keepLastLF: boolean) {
            const token = this.tokens.at(-1);
            const origin = origins.get(this);
            if (
                origin !== undefined &&
                token?.map === null &&
                (token.type === 'fence' || (includeIndentedCode && token.type === 'code_block'))
            ) {
                // Code rules read their body before setting token.map. Table
                // cells temporarily limit the line bounds during that read.
                if (token.type === 'fence') {
                    const opener = begin - 1;
                    codes.push([
                        originalOffset(origin + this.bMarks[opener] + this.tShift[opener]),
                        originalOffset(origin + this.eMarks[opener] - 1),
                    ]);
                }
                if (begin < end && this.bMarks[begin] < this.eMarks[end - 1]) {
                    codes.push([
                        originalOffset(origin + this.bMarks[begin]),
                        originalOffset(origin + this.eMarks[end - 1] - 1),
                    ]);
                }
            }
            return super.getLines(begin, end, indent, keepLastLF);
        }
    };

    return (state: BlockState) => {
        const origin = origins.get(state);
        return origin === undefined
            ? undefined
            : (offset: number) => originalOffset(origin + offset);
    };
}

function inlineCodeTokens(tokens: Token[]): Token[] {
    return tokens.flatMap((token) => {
        if (token.type === 'code_inline') {
            return [token];
        }
        return token.children && token.type !== 'image' ? inlineCodeTokens(token.children) : [];
    });
}

function captureInlineCode(
    md: MarkdownIt,
    content: string,
    sources: WeakMap<Token, InlineSource>,
    codes: Location[],
): WeakSet<Token> {
    const observed = new WeakMap<Token, {source: string; location: Location}>();
    const handled = new WeakSet<Token>();
    const lines = content.split('\n');
    const lineStarts = computeLineStarts(lines);

    observeInlineBackticks(md, (state, start, end, token) => {
        if (token?.type === 'code_inline') {
            observed.set(token, {source: state.src, location: [start, end - 1]});
        }
    });

    md.core.ruler.after('inline', 'asset_inline_code', ({tokens}) => {
        for (const token of tokens) {
            const bounds = sources.get(token);
            if (!bounds || !token.children || handled.has(token) || !token.content.includes('`')) {
                continue;
            }

            const children = inlineCodeTokens(token.children);
            const source = bounds.source.slice(bounds.start, bounds.end);
            const startInSource = source.indexOf(token.content);
            const position =
                startInSource >= 0 && source.indexOf(token.content, startInSource + 1) === -1
                    ? (offset: number) => startInSource + offset
                    : mapIndentedSource(source, token.content);
            const mapped: Location[] = [];
            for (const child of children) {
                const code = observed.get(child);
                if (!code || code.source !== token.content) {
                    break;
                }
                const start = position(code.location[0]);
                const end = position(code.location[1]);
                if (start === undefined || end === undefined) {
                    break;
                }
                mapped.push([bounds.toDocumentOffset(start), bounds.toDocumentOffset(end)]);
            }
            if (mapped.length === children.length) {
                handled.add(token);
                for (const [start, end] of mapped) {
                    if (!isInsideImageAttributes(content, start, end + 1, lines, lineStarts)) {
                        codes.push([start, end]);
                    }
                }
            }
        }
    });

    return handled;
}

// Check specific attribute in image part
function checkAttribute(
    imagePart: string,
    matchStart: number,
    codeText: string | null,
    start: number | undefined,
    end: number | undefined,
    regex: RegExp,
    getAttrStart: (matchStart: number, imagePart: string) => number,
): boolean {
    const match = imagePart.match(regex);
    if (match) {
        if (codeText !== null) {
            // Check if code text is in attributes
            if (match[1].includes(codeText)) {
                return true;
            }
        } else if (start !== undefined && end !== undefined) {
            // Check if code range falls within attributes
            const attrStart = getAttrStart(matchStart, imagePart);
            const attrEnd = attrStart + match[0].length;
            if (start >= attrStart && end <= attrEnd) {
                return true;
            }
        }
    }
    return false;
}

// Check attributes in image part
function checkImageAttributes(
    imagePart: string,
    matchStart: number,
    codeText: string | null,
    start?: number,
    end?: number,
): {braceMatch: boolean; quoteMatch: boolean} {
    // Check attributes in curly braces {...}
    const braceMatch = checkAttribute(
        imagePart,
        matchStart,
        codeText,
        start,
        end,
        /\s*{([^}]*)}/,
        (matchStart, imagePart) => matchStart + imagePart.indexOf('{'),
    );

    // Check title attribute in quotes "..."
    const quoteMatch = checkAttribute(
        imagePart,
        matchStart,
        codeText,
        start,
        end,
        /\s*"([^"]*)"/,
        (matchStart, imagePart) => matchStart + imagePart.indexOf('"'),
    );

    return {braceMatch, quoteMatch};
}

// Add code to array and update position
function addCodeAndUpdatePosition(
    startIndex: number,
    endIndex: number,
    content: string,
    codes: Array<[number, number]>,
    parentStartPos: number,
    lines: string[],
    lineStarts: number[],
): number {
    // Check if this code is inside image attributes
    const insideAttrs = isInsideImageAttributes(content, startIndex, endIndex, lines, lineStarts);
    if (!insideAttrs) {
        codes.push([startIndex, endIndex]);
    }

    // Update parentStartPos to avoid finding the same match again
    return insideAttrs ? parentStartPos : Math.max(parentStartPos, endIndex);
}

// Process inline code tokens
function processInlineCode(
    token: Token,
    content: string,
    parentStartPos: number,
    codes: Array<[number, number]>,
    lineStarts: number[],
    lines: string[],
): number {
    if (!token.markup || !token.content) {
        return parentStartPos;
    }

    // Use token's position information if available
    if (token.map && token.map.length === 2) {
        const [startLine, _endLine] = token.map;
        const start = lineToCharPosition(startLine, lineStarts, content);

        // Find the exact position of the inline code within the line
        const lineContent = lines[startLine] || '';
        const searchPattern = token.markup + token.content + token.markup;
        const patternIndex = lineContent.indexOf(searchPattern);

        if (patternIndex !== -1) {
            const startIndex = start + patternIndex;
            const endIndex = startIndex + searchPattern.length;

            return addCodeAndUpdatePosition(
                startIndex,
                endIndex,
                content,
                codes,
                parentStartPos,
                lines,
                lineStarts,
            );
        }
    } else {
        const searchPattern = token.markup + token.content + token.markup;
        const startIndex = content.indexOf(searchPattern, parentStartPos);

        if (startIndex !== -1) {
            const endIndex = startIndex + searchPattern.length;

            return addCodeAndUpdatePosition(
                startIndex,
                endIndex,
                content,
                codes,
                parentStartPos,
                lines,
                lineStarts,
            );
        }
    }

    return parentStartPos;
}

// Function to check if code is inside image attributes
function isInsideImageAttributes(
    content: string,
    start: number,
    end: number,
    lines: string[],
    lineStarts: number[],
): boolean {
    // Limit regex search to a smaller window around the code for better performance
    const windowSize = 200; // Reduced window size for better performance
    const checkStart = Math.max(0, start - windowSize);
    const checkEnd = Math.min(content.length, end + windowSize);
    const contentWindow = content.substring(checkStart, checkEnd);

    // Only search for images in the limited window
    const imageRegex = /!\[[^\]]*\]\([^)]*\)(?:\s*"[^"]*")?(?:\s*{[^}]*})?/g;

    let match;
    while ((match = imageRegex.exec(contentWindow)) !== null) {
        // Adjust positions to global content positions
        const matchStart = match.index + checkStart;
        const matchEnd = matchStart + match[0].length;

        // Check if code range falls within this image
        if (start >= matchStart && end <= matchEnd) {
            // Check if code is in attributes
            const imagePart = match[0];
            // Adjust positions relative to the image part
            const relativeStart = start - matchStart;
            const relativeEnd = end - matchStart;
            const {braceMatch, quoteMatch} = checkImageAttributes(
                imagePart,
                matchStart,
                null,
                relativeStart,
                relativeEnd,
            );
            if (braceMatch || quoteMatch) {
                return true;
            }
        }
    }

    // Additional check: if code is in attributes of any image in the document,
    // then it should not be marked as code block
    const codeContent = content.substring(start, end);
    const codeText = codeContent.replace(/`/g, ''); // Remove backticks
    // TODO:goldserg not optimized block (increase time at 6 times)
    // Find all images in the document
    const allImagesRegex = /!\[[^\]]*\]\([^)]*\)(?:\s*"[^"]*")?(?:\s*{[^}]*})?/gs;
    let imageMatch;
    while ((imageMatch = allImagesRegex.exec(contentWindow)) !== null) {
        // Check if code is in image attributes
        const imagePart = imageMatch[0];
        const {braceMatch, quoteMatch} = checkImageAttributes(
            imagePart,
            imageMatch.index,
            codeText,
        );
        if (braceMatch || quoteMatch) {
            return true;
        }
    }

    // Additional check for YFM tables: if code is in one table cell,
    // and image in another cell of the same row, then code should not be marked as code block
    // Check if code is in YFM table context
    const lineIndex = sortedLastIndex(lineStarts, start) - 1;

    // Check if line is in YFM table context
    if (lineIndex > 0 && lineIndex < lines.length - 1) {
        const prevLine = lines[lineIndex - 1];
        const currentLine = lines[lineIndex];
        const nextLine = lines[lineIndex + 1];

        // In YFM table, if code is in one cell and image in another,
        // then code should not be marked as code block
        // We need to check if code is in the same line as image
        if (
            prevLine.trim().startsWith('#|') &&
            nextLine.trim().startsWith('|#') &&
            currentLine.includes('![') &&
            currentLine.includes('](')
        ) {
            return true;
        }
    }

    return false;
}

// Process inline tokens that may contain inline code
function processInlineToken(
    token: Token,
    lineStarts: number[],
    content: string,
    parentStartPos: number,
): number {
    if (!token.children || token.children.length === 0) {
        return parentStartPos;
    }

    let inlineStartPos = parentStartPos;
    if (token.map && token.map.length === 2) {
        const [startLine] = token.map;
        inlineStartPos = lineToCharPosition(startLine, lineStarts, content);
    }

    return inlineStartPos;
}

function mapIndentedSource(source: string, value: string) {
    const sourceLines = source.split('\n');
    const valueLines = value.split('\n');
    const sourceStarts = computeLineStarts(sourceLines);
    const valueStarts = computeLineStarts(valueLines);
    const offsets = valueLines.map((valueLine, line) => {
        const sourceLine = sourceLines[line]?.trimEnd();
        const suffix = valueLine.trimEnd();
        if (sourceLine !== undefined && sourceLine.endsWith(suffix)) {
            return sourceStarts[line] + sourceLine.length - suffix.length - valueStarts[line];
        }
        return undefined;
    });

    return (offset: number): number | undefined => {
        const line = sortedLastIndex(valueStarts, offset) - 1;
        const sourceOffset = offsets[line];
        return sourceOffset === undefined ? undefined : offset + sourceOffset;
    };
}

function* scalarSourceCharacters(source: string, style: Scalar.Type | undefined) {
    let quote = '';
    if (style === 'QUOTE_DOUBLE') {
        quote = '"';
    } else if (style === 'QUOTE_SINGLE') {
        quote = "'";
    }
    if (quote && !(source.startsWith(quote) && source.endsWith(quote))) {
        return;
    }
    const hexadecimalWidth: Record<string, number> = {x: 2, u: 4, U: 8};
    const escapes = new Map<string, string>();
    const whitespace = /\s/;
    const end = source.length - quote.length;

    for (let position = quote.length; position < end; ) {
        const start = position;
        let text = source[position++];
        if (quote === "'" && text === quote && source[position] === quote) {
            position++;
        } else if (quote === '"' && text === '\\') {
            const next = source[position];
            if (next === '\r' || next === '\n') {
                continue;
            }
            position += 1 + (hexadecimalWidth[next] ?? 0);
            const escape = source.slice(start, position);
            let decoded = escapes.get(escape);
            if (decoded === undefined) {
                try {
                    decoded = parseYaml('"' + escape + '"') as string;
                } catch {
                    return;
                }
                escapes.set(escape, decoded);
            }
            text = decoded;
        }
        for (let index = 0; index < text.length; index++) {
            if (!whitespace.test(text[index])) {
                yield {value: text[index], start, end: position - 1};
            }
        }
    }
}

function mapYamlScalar(
    source: string,
    value: string,
    ranges: Location[],
    style: Scalar.Type | undefined,
): Location[] {
    // YAML can fold whitespace or spell characters with escapes. Verify the
    // decoded characters before using their original source ranges.
    const sourceCharacters = scalarSourceCharacters(source, style);
    const sourceOffsets: Location[] = [];
    const valueOffsets: number[] = [];
    for (const character of value.matchAll(/\S/g)) {
        const {value: original} = sourceCharacters.next();
        if (!original || original.value !== character[0]) {
            return [];
        }
        sourceOffsets.push([original.start, original.end]);
        valueOffsets.push(character.index);
    }
    if (!sourceCharacters.next().done) {
        return [];
    }

    const mapped: Location[] = [];
    for (const [start, end] of ranges) {
        const first = sortedIndex(valueOffsets, start);
        const last = sortedLastIndex(valueOffsets, end) - 1;
        if (first <= last) {
            mapped.push([sourceOffsets[first][0], sourceOffsets[last][1]]);
        }
    }
    return mapped;
}

function pageConstructorCodeRanges(
    yaml: string,
    source: string,
    includeInlineCode: boolean,
    syntax: AssetCodeSyntax,
): Location[] {
    if (!hasScalarCode(yaml, includeInlineCode) && !yaml.includes('\\')) {
        return [];
    }
    const mapBody = mapIndentedSource(source, yaml);

    // Page Constructor renders each YAML value separately. Inspect decoded
    // scalars so YAML line folding and escape sequences use the rendered grammar.
    const document = parseDocument(yaml);
    if (document.errors.length) {
        return [];
    }
    const result: Location[] = [];
    visit(document, {
        Scalar(key, node) {
            if (
                key === 'key' ||
                !node.range ||
                typeof node.value !== 'string' ||
                !hasScalarCode(node.value, includeInlineCode)
            ) {
                return;
            }
            const ranges = collectAssetCodeRanges(node.value, includeInlineCode, syntax);
            if (!ranges.length) {
                return;
            }

            let valueStart = node.range[0];
            if (node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED') {
                const firstLineEnd = yaml.indexOf('\n', valueStart);
                if (firstLineEnd < 0) {
                    return;
                }
                valueStart = firstLineEnd + 1;
            }
            const mapped = mapYamlScalar(
                yaml.slice(valueStart, node.range[1]),
                node.value,
                ranges,
                node.type,
            );
            for (const [start, end] of mapped) {
                const sourceStart = mapBody(valueStart + start);
                const sourceEnd = mapBody(valueStart + end);
                if (sourceStart !== undefined && sourceEnd !== undefined) {
                    result.push([sourceStart, sourceEnd]);
                }
            }
        },
    });
    return result;
}

function hasFenceMarker(content: string): boolean {
    return content.includes('```') || content.includes('~~~');
}

function hasScalarCode(value: string, includeInlineCode: boolean): boolean {
    return (
        hasFenceMarker(value) ||
        (includeInlineCode && (value.includes('`') || /^(?: {4}| {0,3}\t)/m.test(value))) ||
        (value.includes('\\') && PAGE_CONSTRUCTOR_MARKER.test(value))
    );
}

function collectAssetCodeRanges(
    content: string,
    includeInlineCode: boolean,
    syntax: AssetCodeSyntax,
): Location[] {
    const hasDirectives = content.includes(':::');
    const hasPageConstructor = hasDirectives && PAGE_CONSTRUCTOR_MARKER.test(content);
    if (
        !includeInlineCode &&
        !hasFenceMarker(content) &&
        !(hasPageConstructor && content.includes('\\'))
    ) {
        return [];
    }
    const md = new MarkdownItConstructor({html: syntax.allowHtml ?? true});
    const codes: Location[] = [];
    const inlineSources =
        includeInlineCode && content.includes('`') ? new WeakMap<Token, InlineSource>() : undefined;
    const getSourceOffset = captureBlockSource(
        md,
        content,
        codes,
        includeInlineCode,
        inlineSources,
    );
    md.use(deflist);
    // A table immediately inside a directive needs its real block boundaries.
    if (hasDirectives) {
        md.use(cut).use(notes).use(tabs);
    }
    md.use(imsize, {deprecationWarnings: false});
    md.use(yfmTable, {deprecationWarnings: false});
    if (content.includes('[*')) {
        md.use(term as Plugin, {multilineTermDefinitions: syntax.multilineTermDefinitions});
    }
    if (content.includes('[^')) {
        md.use(footnotes);
    }
    if (syntax.mathPlugin && content.includes('$$')) {
        md.use(syntax.mathPlugin, {});
    }
    if (hasDirectives) {
        if (hasPageConstructor) {
            md.use(directiveParser());
            registerContainerDirective(md, {
                name: 'page-constructor',
                type: 'code_block',
                match({content: body}, state) {
                    const sourceOffset = getSourceOffset(state);
                    if (sourceOffset && body.startLine < body.endLine) {
                        // The directive is still in its own parser state here. A glossary
                        // term can trim leading lines and later rebase the token's map.
                        const start = state.bMarks[body.startLine];
                        const source = state.src.slice(start, state.bMarks[body.endLine]);
                        for (const [first, last] of pageConstructorCodeRanges(
                            body.raw,
                            source,
                            includeInlineCode,
                            syntax,
                        )) {
                            codes.push([sourceOffset(start + first), sourceOffset(start + last)]);
                        }
                    }
                    return true;
                },
                container: {tag: 'div', token: 'yfm_page-constructor'},
            });
        }
        md.use(createNoTranslatePlugin()).use(visibility({audience: 'preserve'}));
    }
    const handledInline = inlineSources && captureInlineCode(md, content, inlineSources, codes);
    md.core.ruler.enableOnly([
        'normalize',
        'block',
        'inline',
        ...(handledInline ? ['asset_inline_code'] : []),
    ]);
    if (!includeInlineCode) {
        md.disable('inline');
    }

    const tokens = md.parse(content, {});
    if (!includeInlineCode) {
        return codes;
    }

    const lines = content.split('\n');
    const lineStarts = computeLineStarts(lines);

    function extractCodeBlocks(
        tokens: Token[],
        parentStartPos = 0,
        parentType: string | null = null,
    ) {
        for (const token of tokens) {
            let currentParentStartPos = parentStartPos;

            if (token.type === 'inline') {
                if (handledInline?.has(token)) {
                    continue;
                }
                currentParentStartPos = processInlineToken(
                    token,
                    lineStarts,
                    content,
                    currentParentStartPos,
                );
            } else if (token.type === 'code_inline') {
                // Skip code_inline tokens that are children of image tokens
                if (parentType !== 'image') {
                    currentParentStartPos = processInlineCode(
                        token,
                        content,
                        currentParentStartPos,
                        codes,
                        lineStarts,
                        lines,
                    );
                }
            }

            if (token.children && token.children.length > 0) {
                extractCodeBlocks(token.children, currentParentStartPos, token.type);
            }
        }
    }

    extractCodeBlocks(tokens);

    return codes;
}

export function findAssetCodeRanges(
    content: string,
    mergeContentParts: boolean,
    syntax: AssetCodeSyntax,
): Location[] {
    return collectAssetCodeRanges(content, mergeContentParts && content.includes('!['), syntax);
}
