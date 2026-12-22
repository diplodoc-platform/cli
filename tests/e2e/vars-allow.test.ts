import {resolve} from 'node:path';
import {existsSync, readFileSync} from 'node:fs';
import {describe, expect, test} from 'vitest';

import {TestAdapter, getTestPaths} from '../fixtures';

describe('Build allow patterns', () => {
    test('should only load TOCs and presets from the allowed directory', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/nested-docs');
        const output = outputPath + '-allow';

        await TestAdapter.testBuildPass(inputPath, output, {
            args: '--allow subdoc/',
        });

        for (const [dir, ext] of [
            [output, 'md'],
            [`${output}-html`, 'html'],
        ]) {
            expect(existsSync(resolve(dir, `index.${ext}`))).toBe(false);

            const content = readFileSync(resolve(dir, `subdoc/index.${ext}`), 'utf8');
            expect(content).toContain('Sub var: subValue');
            expect(content).toContain('Top level var: {{topLevelVar}}');
        }
    });

    test('should match both direct and nested TOCs with a wildcard', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/toc-yaml-includes/shared');
        const output = outputPath + '-allow';

        await TestAdapter.testBuildPass(inputPath, output, {
            md2html: false,
            args: '--allow ru/*',
        });

        expect(existsSync(resolve(output, 'ru/index.md'))).toBe(true);
        expect(existsSync(resolve(output, 'ru/guide/index.md'))).toBe(true);
    });

    test('should exclude ignored presets even in an allowed directory', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/nested-docs');
        const output = outputPath + '-allow-ignore';

        await TestAdapter.testBuildPass(inputPath, output, {
            md2html: false,
            args: '--allow subdoc/ presets.yaml --ignore subdoc/presets.yaml',
        });

        const content = readFileSync(resolve(output, 'subdoc/index.md'), 'utf8');
        expect(content).toContain('Top level var: topLevelValue');
        expect(content).toContain('Sub var: {{subVar}}');
    });
});
