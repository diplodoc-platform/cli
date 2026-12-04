import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

import {describe, expect, it} from 'vitest';

import {TestAdapter, getTestPaths} from '../utils';

describe('Redirects in md-to-md builds', () => {
    it('should copy a top-level redirects.yaml to the md output', async () => {
        const {input, output} = getTestPaths('mocks/redirects-md');

        await TestAdapter.build.run(input, output, ['-f', 'md']);

        const redirectsPath = join(output, 'redirects.yaml');

        expect(existsSync(redirectsPath)).toBe(true);
        expect(readFileSync(redirectsPath, 'utf8')).toContain('c.md');
        expect(readFileSync(redirectsPath, 'utf8')).toContain('d.md');
    });
});








