import {describe, expect, it} from 'vitest';
import fs from 'node:fs';
import {join} from 'node:path';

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
        expect(html).toContain('<h1>Header</h1>');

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
