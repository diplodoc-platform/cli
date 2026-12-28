import type {Run} from '~/commands/build';

import {isAbsolute, join, relative, sep} from 'node:path';

import {UnsupportedPageError} from './unsupported-page';

export function readProjectStyles(value: unknown): readonly string[] {
    if (value === undefined) {
        return [];
    }

    if (!Array.isArray(value) || !value.every(isCssPath)) {
        throw new UnsupportedPageError(
            'project styles must be relative or root-relative .css paths',
        );
    }

    // Origin-relative URLs belong to the host. Keep their href verbatim in the page metadata.
    return [...new Set(value)].filter((style) => !style.startsWith('/'));
}

function isCssPath(value: unknown): value is string {
    if (typeof value !== 'string' || !value.endsWith('.css') || /[\\:#?]/u.test(value)) {
        return false;
    }

    const fromRoot = value.startsWith('/');
    if (fromRoot && /[\t\n\r]|%(?:2e|2f|5c)/iu.test(value)) {
        return false;
    }

    const parts = (fromRoot ? value.slice(1) : value).split('/');
    return parts[0] !== '_bundle' && parts.every((part) => part && part !== '.' && part !== '..');
}

export function projectStylesheetHref(path: string): string {
    return path.split('/').map(encodeURIComponent).join('/');
}

type StyleFileSystem = Pick<Run['fs'], 'realpath' | 'stat' | 'readdir'>;

async function resolveStyle(
    root: AbsolutePath,
    style: string,
    fs: StyleFileSystem,
    optional: boolean,
) {
    let path = root;

    for (const part of style.split('/')) {
        try {
            path = await fs.realpath(join(path, part));
        } catch (cause) {
            // A dangling symlink also raises ENOENT but still has a directory entry.
            if (
                optional &&
                cause instanceof Error &&
                'code' in cause &&
                cause.code === 'ENOENT' &&
                !(await fs.readdir(path)).includes(part)
            ) {
                return undefined;
            }

            throw cause;
        }

        const inRoot = relative(root, path);
        if (!inRoot || inRoot === '..' || inRoot.startsWith(`..${sep}`) || isAbsolute(inRoot)) {
            throw new Error('path outside project');
        }
    }

    return path;
}

export async function assertProjectStyleFiles(
    styles: readonly string[],
    directory: AbsolutePath,
    fs: StyleFileSystem,
    owner: 'input' | 'output',
    required: readonly string[] = styles,
): Promise<readonly string[]> {
    if (!styles.length) {
        return [];
    }

    const root = await fs.realpath(directory);
    const files: string[] = [];

    for (const style of styles) {
        try {
            // Some sites supply CSS at serving time. Files shipped with the sources must be copied.
            const optional = owner === 'input' || !required.includes(style);
            const path = await resolveStyle(root, style, fs, optional);
            if (!path) {
                continue;
            }

            if (!(await fs.stat(path)).isFile()) {
                throw new Error('expected a regular file');
            }

            files.push(style);
        } catch (cause) {
            throw new UnsupportedPageError(
                `project stylesheet unavailable in ${owner} (${style})`,
                {cause},
            );
        }
    }

    return files;
}
