import type {BuildRun} from '@diplodoc/cli';

import {isAbsolute, join, relative, sep} from 'node:path';

export function readProjectStyles(value: unknown): readonly string[] {
    if (value === undefined) {
        return [];
    }

    if (!Array.isArray(value) || !value.every(isLocalCssPath)) {
        throw new Error('new-client-cli: project styles must be local relative .css paths');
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
    directory: string,
    fs: Pick<BuildRun['fs'], 'realpath' | 'stat'>,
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
            throw new Error(
                `new-client-cli: project stylesheet unavailable in ${owner} (${style})`,
                {
                    cause,
                },
            );
        }
    }
}
