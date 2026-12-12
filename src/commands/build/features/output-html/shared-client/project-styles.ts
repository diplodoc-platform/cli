import type {Run} from '~/commands/build';

import {isAbsolute, join, relative, sep} from 'node:path';

import {UnsupportedPageError} from './unsupported-page';

export function readProjectStyles(value: unknown): readonly string[] {
    if (value === undefined) {
        return [];
    }

    if (!Array.isArray(value) || !value.every(isLocalCssPath)) {
        throw new UnsupportedPageError('project styles must be local relative .css paths');
    }

    return [...new Set(value)];
}

function isLocalCssPath(value: unknown): value is string {
    if (typeof value !== 'string' || !value.endsWith('.css') || /[\\:#?]/u.test(value)) {
        return false;
    }

    const parts = value.split('/');
    return parts[0] !== '_bundle' && parts.every((part) => part && part !== '.' && part !== '..');
}

export function projectStylesheetHref(path: string): string {
    return path.split('/').map(encodeURIComponent).join('/');
}

export async function assertProjectStyleFiles(
    styles: readonly string[],
    directory: AbsolutePath,
    fs: Pick<Run['fs'], 'realpath' | 'stat'>,
    owner: 'input' | 'output',
): Promise<void> {
    if (!styles.length) {
        return;
    }

    const root = await fs.realpath(directory);
    for (const style of styles) {
        try {
            const path = await fs.realpath(join(root, style));
            const inRoot = relative(root, path);
            if (!inRoot || inRoot === '..' || inRoot.startsWith(`..${sep}`) || isAbsolute(inRoot)) {
                throw new Error('path outside project');
            }
            if (!(await fs.stat(path)).isFile()) {
                throw new Error('expected a regular file');
            }
        } catch (cause) {
            throw new UnsupportedPageError(
                `project stylesheet unavailable in ${owner} (${style})`,
                {cause},
            );
        }
    }
}
