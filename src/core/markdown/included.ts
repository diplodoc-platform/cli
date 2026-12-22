import {dirname, join} from 'node:path';

import {normalizePath} from '~/core/utils';

const INCLUDE_REGEXP = /^\s*{%\s*included\s*\((.+?)\)\s*%}\s*$/;
const INCLUDE_END_REGEXP = /^\s*{% endincluded %}\s*$/;

/**
 * Resolves a colon-chain key (e.g., "_includes/outer.md:inner.md")
 * to a normalized path relative to the parent file.
 *
 * Each segment is resolved relative to the previous one:
 *   - First segment resolves relative to parentPath
 *   - Subsequent segments resolve relative to the previous result
 *
 * This mirrors how the transform's `included` preprocessor
 * resolves colon-chain keys via `getFullIncludePath`.
 */
function resolveColonChainKey(key: string, parentPath: NormalizedPath): NormalizedPath {
    const parts = key.split(':');
    let current = parentPath;

    for (const part of parts) {
        current = normalizePath(join(dirname(current), part));
    }

    return current;
}

/**
 * Extracts {% included (key) %}...{% endincluded %} blocks from markdown content.
 *
 * Returns:
 * - `content`: the markdown with all {% included %} blocks removed
 * - `files`: a dict mapping normalized include paths to their embedded content
 *
 * The keys are colon-chain paths (e.g., "_includes/a.md:inner.md")
 * that get resolved relative to `parentPath` to produce normalized paths
 * matching what the CLI's includes plugin computes.
 */
export function extractIncludedBlocks(
    content: string,
    parentPath: NormalizedPath,
): {content: string; files: Record<NormalizedPath, string>; errors: string[]} {
    const files: Record<NormalizedPath, string> = {};
    const errors: string[] = [];
    const lines = content.split('\n');
    const page = stripIncludedBlocks(lines, (key, start, end) => {
        if (end === lines.length) {
            errors.push(
                `${parentPath}: line ${start + 1}: {% included (${key}) %} block is never closed — missing {% endincluded %}`,
            );
        }

        files[resolveColonChainKey(key, parentPath)] = lines.slice(start + 1, end).join('\n');
    });

    return {content: page, files, errors};
}

/** Visits embedded sources by their marker lines. An unclosed block ends at lines.length. */
export function stripIncludedBlocks(
    lines: string[],
    onBlock: (key: string, start: number, end: number) => void,
): string {
    const cleanLines: string[] = [];
    for (let line = 0; line < lines.length; line++) {
        const match = INCLUDE_REGEXP.exec(lines[line]);
        if (!match) {
            cleanLines.push(lines[line]);
            continue;
        }

        const start = line;
        line++;
        while (line < lines.length && !INCLUDE_END_REGEXP.test(lines[line])) {
            line++;
        }
        onBlock(match[1], start, line);
    }

    return cleanLines.join('\n');
}
