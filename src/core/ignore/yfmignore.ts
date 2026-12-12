import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

/**
 * Support for a `.yfmignore` file in the project root.
 *
 * A `.yfmignore` file lists the files and directories the CLI should skip
 * while parsing, validating, building and indexing. Its syntax follows the
 * conventions of `.gitignore`:
 *
 * - one pattern per line; blank lines are ignored;
 * - lines starting with `#` are comments;
 * - `*` matches any characters except `/`, `**` matches any number of path
 *   segments, `?` matches a single character and `[abc]` / `[a-z]` match a
 *   single character from a set;
 * - a pattern ending with `/` (for example `tmp/`) ignores a whole directory;
 * - a pattern without `/` (for example `*.tmp.md`) matches a file or a
 *   directory name at any depth;
 * - a pattern starting with `!` re-includes a previously ignored path; the
 *   last matching pattern wins.
 *
 * Patterns are resolved relative to the project root. When there is no
 * `.yfmignore` file, nothing is ignored and the behaviour does not change.
 */

export const YFMIGNORE_FILENAME = '.yfmignore';

export type YfmignorePattern = {
    /** Pattern as written in the file, without the leading `!` and `/`. */
    pattern: string;
    /** `true` when the line starts with `!`: re-include ignored paths. */
    negate: boolean;
};

export type YfmignoreMatcher = {
    isIgnored: (path: string) => boolean;
};

function normalizePath(path: string): string {
    return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function escapeRegExpChar(char: string): string {
    return char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function segmentToRegExp(segment: string): string {
    let result = '';
    for (let index = 0; index < segment.length; index += 1) {
        const char = segment[index];
        if (char === '*') {
            result += '[^/]*';
        } else if (char === '?') {
            result += '[^/]';
        } else if (char === '[') {
            const close = segment.indexOf(']', index + 1);
            if (close === -1) {
                result += '\\[';
            } else {
                let content = segment.slice(index + 1, close);
                if (content.startsWith('!')) {
                    content = `^${content.slice(1)}`;
                }
                result += `[${content.replace(/\\/g, '\\\\')}]`;
                index = close;
            }
        } else {
            result += escapeRegExpChar(char);
        }
    }
    return result;
}

function segmentMatches(patternSegment: string, pathSegment: string): boolean {
    return new RegExp(`^${segmentToRegExp(patternSegment)}$`).test(pathSegment);
}

function matchSegments(patternSegments: string[], pathSegments: string[]): boolean {
    if (patternSegments.length === 0) {
        return pathSegments.length === 0;
    }
    if (patternSegments[0] === '**') {
        for (let skip = 0; skip <= pathSegments.length; skip += 1) {
            if (matchSegments(patternSegments.slice(1), pathSegments.slice(skip))) {
                return true;
            }
        }
        return false;
    }
    if (pathSegments.length === 0) {
        return false;
    }
    if (!segmentMatches(patternSegments[0], pathSegments[0])) {
        return false;
    }
    return matchSegments(patternSegments.slice(1), pathSegments.slice(1));
}

function patternMatches(pattern: string, path: string): boolean {
    const pathSegments = normalizePath(path).split('/').filter(Boolean);
    const patternSegments = pattern.split('/').filter(Boolean);
    if (pathSegments.length === 0) {
        return false;
    }
    // A pattern without `/` matches a file or directory name at any depth.
    if (patternSegments.length === 1) {
        return pathSegments.some((segment) => segmentMatches(patternSegments[0], segment));
    }
    // Otherwise the pattern is anchored at the project root. Matching a
    // leading part of the path ignores the whole directory below it.
    for (let end = 1; end <= pathSegments.length; end += 1) {
        if (matchSegments(patternSegments, pathSegments.slice(0, end))) {
            return true;
        }
    }
    return false;
}

/** Parse the contents of a `.yfmignore` file into patterns. */
export function parseYfmignore(content: string): YfmignorePattern[] {
    const patterns: YfmignorePattern[] = [];
    for (const rawLine of content.split(/\r\n|\r|\n/)) {
        let line = rawLine.trim();
        if (!line || line.startsWith('#')) {
            continue;
        }
        let negate = false;
        if (line.startsWith('!')) {
            negate = true;
            line = line.slice(1).trim();
        }
        // An escaped leading `!` or `#` is a literal character.
        if (line.startsWith('\\!') || line.startsWith('\\#')) {
            line = line.slice(1);
        }
        line = normalizePath(line).replace(/\/+$/, '');
        if (!line) {
            continue;
        }
        patterns.push({pattern: line, negate});
    }
    return patterns;
}

/** Build a matcher over parsed patterns. The last matching pattern wins. */
export function createYfmignoreMatcher(
    patterns: readonly YfmignorePattern[],
): YfmignoreMatcher {
    return {
        isIgnored(path: string): boolean {
            return isIgnoredByPatterns(path, patterns);
        },
    };
}

/** Check a single project-root-relative path against parsed patterns. */
export function isIgnoredByPatterns(
    path: string,
    patterns: readonly YfmignorePattern[],
): boolean {
    let ignored = false;
    for (const {pattern, negate} of patterns) {
        if (patternMatches(pattern, path)) {
            ignored = !negate;
        }
    }
    return ignored;
}

/** Drop the ignored entries from a list of project-root-relative paths. */
export function filterIgnoredFiles(
    files: readonly string[],
    patterns: readonly YfmignorePattern[],
): string[] {
    return files.filter((file) => !isIgnoredByPatterns(file, patterns));
}

/**
 * Read `<root>/.yfmignore` when it exists. A missing (or unreadable) file
 * returns an empty list, so the behaviour does not change for projects
 * without a `.yfmignore` file.
 */
export function loadYfmignore(root: string | undefined): YfmignorePattern[] {
    if (!root) {
        return [];
    }
    const file = join(root, YFMIGNORE_FILENAME);
    if (!existsSync(file)) {
        return [];
    }
    try {
        return parseYfmignore(readFileSync(file, 'utf8'));
    } catch {
        return [];
    }
}

/**
 * Convert parsed patterns to globs for the `glob` package, as used by
 * `config.ignore`. Negated patterns keep their leading `!` and are passed
 * through to the `glob` ignore list; the matcher above is the reference
 * implementation for negation semantics.
 */
export function toIgnoreGlobs(patterns: readonly YfmignorePattern[]): string[] {
    return patterns.map(({pattern, negate}) => {
        const prefix = negate ? '!' : '';
        if (pattern === '**') {
            return `${prefix}**`;
        }
        if (pattern.includes('/')) {
            if (pattern.endsWith('/**') || pattern.endsWith('*')) {
                return prefix + pattern;
            }
            return `${prefix}${pattern}/**`;
        }
        if (pattern.includes('.')) {
            return `${prefix}**/${pattern}`;
        }
        return `${prefix}**/${pattern}/**`;
    });
}
