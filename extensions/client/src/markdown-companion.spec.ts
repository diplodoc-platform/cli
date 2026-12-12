import {mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, it} from 'vitest';

import {readPublishedMarkdownHref} from './markdown-companion';

it('links only to a published Markdown file inside the CLI output', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'cli-markdown-companion-'));
    const output = join(workspace, 'output');
    const markdown = 'ru/раздел #1.md';
    const fs = {realpath, stat};

    try {
        await mkdir(join(output, 'ru'), {recursive: true});
        await writeFile(join(output, markdown), '# Published companion');
        await writeFile(join(workspace, 'outside.md'), '# Unpublished source');
        await symlink(join(workspace, 'outside.md'), join(output, 'symlink.md'));
        await mkdir(join(output, 'directory.md'));
        await writeFile(join(output, 'leading.yaml'), 'title: Published page');

        await expect(readPublishedMarkdownHref(output, fs, markdown)).resolves.toBe(
            'ru/%D1%80%D0%B0%D0%B7%D0%B4%D0%B5%D0%BB%20%231.md',
        );
        for (const path of [
            'missing.md',
            'directory.md',
            'symlink.md',
            '../outside.md',
            'leading.yaml',
        ]) {
            await expect(readPublishedMarkdownHref(output, fs, path)).resolves.toBeUndefined();
        }
    } finally {
        await rm(workspace, {recursive: true, force: true});
    }
});
