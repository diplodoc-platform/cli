import {mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';

import {type PreparedCliEntry, adaptCliArticle, articleStyles} from './adapter';
import {assertProjectStyleFiles, readProjectStyles} from './project-styles';

const path = '_assets/Тема docs.css';
const entry: PreparedCliEntry = {
    type: 'md',
    path: 'index.md',
    content: {toString: () => '<p>Prepared article</p>'},
    info: {meta: {style: ['_bundle/generated.css']}},
    meta: {style: ['_bundle/generated.css', path]},
};

describe('local CLI project styles', () => {
    it('reuses prepared CSS in order and encodes local stylesheet URL segments', () => {
        const projectStyles = readProjectStyles([path, path]);

        expect(projectStyles).toEqual([path]);
        expect(() => adaptCliArticle(entry, {}, {projectStyles})).not.toThrow();
        expect(articleStyles(entry, projectStyles)).toEqual([
            '_bundle/generated.css',
            '_assets/%D0%A2%D0%B5%D0%BC%D0%B0%20docs.css',
        ]);
        expect(articleStyles({...entry, meta: {style: []}}, projectStyles)).toEqual([]);
    });

    it.each([
        '/absolute.css',
        'https://docs.example/theme.css',
        '../outside.css',
        '_assets/theme.js',
        '_bundle/generated.css',
        '_assets/theme.css?theme=light',
    ])('rejects project stylesheet path %s outside the local asset contract', (stylesheet) => {
        expect(() => readProjectStyles([stylesheet])).toThrow('local relative .css paths');
    });

    it('keeps the rejection of other page styles and JavaScript with a valid project style', () => {
        for (const resources of [
            {style: ['page.css']},
            {resources: {style: [path]}},
            {script: ['page.js']},
        ]) {
            const unsafeEntry = {...entry, meta: {...entry.meta, ...resources}};
            expect(() => adaptCliArticle(unsafeEntry, {}, {projectStyles: [path]})).toThrow(
                'custom',
            );
        }
    });

    it('requires a published regular file within the project and rejects a symlink outside it', async () => {
        const workspace = await mkdtemp(join(tmpdir(), 'cli-project-style-'));
        const output = join(workspace, 'output');
        const fs = {realpath, stat};

        try {
            await mkdir(join(output, '_assets'), {recursive: true});
            await writeFile(join(output, path), ':root { color: black; }');
            await mkdir(join(output, 'directory.css'));
            await writeFile(join(workspace, 'external.css'), ':root { color: black; }');
            await symlink(join(workspace, 'external.css'), join(output, 'external.css'));

            await expect(
                assertProjectStyleFiles([path], output, fs, 'output'),
            ).resolves.toBeUndefined();
            for (const unavailableStyle of ['missing.css', 'directory.css', 'external.css']) {
                await expect(
                    assertProjectStyleFiles([unavailableStyle], output, fs, 'output'),
                ).rejects.toThrow('project stylesheet unavailable in output');
            }
        } finally {
            await rm(workspace, {recursive: true, force: true});
        }
    });
});
