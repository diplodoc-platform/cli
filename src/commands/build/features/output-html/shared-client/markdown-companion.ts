import type {Run} from '~/commands/build';

import {isAbsolute, join, relative, sep} from 'node:path';

export async function readPublishedMarkdownHref(
    output: AbsolutePath,
    fs: Pick<Run['fs'], 'realpath' | 'stat'>,
    path: string,
): Promise<string | undefined> {
    const segments = path.split('/');
    if (
        !path.endsWith('.md') ||
        segments.some((segment) => !segment || segment === '.' || segment === '..') ||
        path.includes('\\')
    ) {
        return undefined;
    }

    try {
        const root = await fs.realpath(output);
        const artifact = await fs.realpath(join(root, path));
        const inRoot = relative(root, artifact);
        if (
            !inRoot ||
            inRoot === '..' ||
            inRoot.startsWith(`..${sep}`) ||
            isAbsolute(inRoot) ||
            !(await fs.stat(artifact)).isFile()
        ) {
            return undefined;
        }

        return segments.map(encodeURIComponent).join('/');
    } catch (error) {
        if (
            error &&
            typeof error === 'object' &&
            'code' in error &&
            (error.code === 'ENOENT' || error.code === 'ENOTDIR')
        ) {
            return undefined;
        }

        throw error;
    }
}
