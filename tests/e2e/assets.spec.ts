import {describe, expect, it} from 'vitest';
import {parse} from 'node-html-parser';
import fs from 'node:fs';
import {join} from 'node:path';

import manifest from '@diplodoc/cli/manifest';

import {TestAdapter, compareDirectories, getTestPaths} from '../fixtures';

describe('Assets', () => {
    it('Assets', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/assets');

        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: true,
            md2html: false,
            args: '-j2',
        });
        await compareDirectories(outputPath);
    });

    it('Assets HTML', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/assets');

        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: false,
            md2html: true,
            args: '-j2',
        });

        expect(fs.existsSync(join(outputPath, '_images/mountain.jpg'))).toBe(true);
        expect(fs.existsSync(join(outputPath, '_images/versions.png'))).toBe(true);

        const html = fs.readFileSync(join(outputPath, 'index.html'), 'utf8');
        expect(html).toContain('data-client-renderer="new-cli"');
        const headings = parse(html).querySelectorAll('article [data-article-content] h1');
        expect(headings).toHaveLength(1);
        expect(headings[0].textContent).toBe('Header');

        expect(manifest.search).toEqual(manifest.app);
        const bundle = join(outputPath, '_bundle');
        expect(fs.existsSync(join(bundle, 'shared-client-manifest.json'))).toBe(false);
        for (const file of Object.values(manifest.app).flat()) {
            expect(file).toMatch(/^new-client\//);
            expect(fs.statSync(join(bundle, file)).size).toBeGreaterThan(0);
        }

        for (const extension of ['js', 'css']) {
            const assets = [...html.matchAll(/"(?:\.\/)?_bundle\/new-client\/([^"?#]+)"/g)]
                .map(([, file]) => file)
                .filter((file) => file.endsWith(`.${extension}`));
            expect(assets.length).toBeGreaterThan(0);
            for (const asset of assets) {
                expect(
                    fs.statSync(join(outputPath, '_bundle/new-client', asset)).size,
                ).toBeGreaterThan(0);
            }
        }
    });
});
