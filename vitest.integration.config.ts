import {defineConfig} from 'vitest/config';
import {availableParallelism} from 'node:os';
import path from 'node:path';

const resolveTestPaths = (paths: string | undefined) => {
    if (!paths) {
        return [];
    }

    return paths.split(',').map((dir) => path.resolve(process.cwd(), dir));
};

const resolvedTestPaths = resolveTestPaths(process.env.DIPLODOC_TEST_PATHS);

export default defineConfig({
    test: {
        globals: false,
        environment: 'node',
        include: [
            'tests/e2e/**/*.{test,spec}.ts',
            ...resolvedTestPaths.map((testPath) => `${testPath}/**/*.{test,spec}.ts`),
        ],
        exclude: ['node_modules'],
        root: __dirname,
        // Each suite starts CLI subprocesses, some of which also launch build workers.
        minWorkers: 1,
        maxWorkers: Math.min(4, availableParallelism()),
        testTimeout: 60000,
    },
});
