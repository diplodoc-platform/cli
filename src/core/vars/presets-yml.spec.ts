import {join} from 'node:path';
import {describe, expect, it} from 'vitest';
import {when} from 'vitest-when';
import {setupRun} from '~/commands/build/__tests__';
import {normalizePath} from '~/core/utils';
import {VarsService} from './VarsService';

describe('vars presets.yml', () => {
    it('loads variables from a presets.yml file', async () => {
        const run = setupRun({vars: {}});
        const service = new VarsService(run);

        when(run.glob)
            .calledWith(['**/presets.yaml', '**/presets.yml'], expect.anything())
            .thenResolve(['./presets.yml'] as NormalizedPath[]);
        when(run.read)
            .calledWith(normalizePath(join(run.input, './presets.yml')) as AbsolutePath)
            .thenResolve('default:\n  ymlfield: ymlvalue\n');

        await service.init();

        const vars = service.for('./test.md' as RelativePath);

        expect(vars.ymlfield).toEqual('ymlvalue');
        expect(service.relations.hasNode('presets.yml#default.ymlfield')).toBeTruthy();
    });

    it('prefers presets.yaml over presets.yml in the same folder', async () => {
        const run = setupRun({vars: {}});
        const service = new VarsService(run);

        when(run.glob)
            .calledWith(['**/presets.yaml', '**/presets.yml'], expect.anything())
            .thenResolve(['./presets.yaml', './presets.yml'] as NormalizedPath[]);
        when(run.read)
            .calledWith(normalizePath(join(run.input, './presets.yaml')) as AbsolutePath)
            .thenResolve('default:\n  shared: yaml\n');
        when(run.read)
            .calledWith(normalizePath(join(run.input, './presets.yml')) as AbsolutePath)
            .thenResolve('default:\n  shared: yml\n');

        await service.init();

        const vars = service.for('./test.md' as RelativePath);

        expect(vars.shared).toEqual('yaml');
    });
});
