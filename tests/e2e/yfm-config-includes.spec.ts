import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {load} from 'js-yaml';
import {describe, expect, it} from 'vitest';

import {TestAdapter, getTestPaths} from '../fixtures';

describe('project config includes', () => {
    it('publishes the expanded config in .yfm and the build manifest', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/yfm-config-includes/expanded');
        await TestAdapter.testBuildPass(inputPath, outputPath, {md2html: false});

        const expected = load(readFileSync(join(inputPath, '../expected.yaml'), 'utf8'));
        const config = readFileSync(join(outputPath, '.yfm'), 'utf8');
        const manifest = JSON.parse(
            readFileSync(join(outputPath, 'yfm-build-manifest.json'), 'utf8'),
        );
        expect(load(config)).toEqual(expected);
        expect(manifest.yfmConfig).toEqual(expected);
    });

    it('preserves the original file when !include is only a comment or a quoted value', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/yfm-config-includes/literal');
        await TestAdapter.testBuildPass(inputPath, outputPath, {md2html: false});

        expect(readFileSync(join(outputPath, '.yfm'))).toEqual(
            readFileSync(join(inputPath, '.yfm')),
        );
    });
});
