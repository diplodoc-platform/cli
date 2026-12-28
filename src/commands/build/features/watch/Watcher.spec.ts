import type {Run} from '~/commands/build';

import {beforeEach, describe, expect, it, vi} from 'vitest';

import {isInsideDir, Watcher} from './Watcher';

const watchMock = vi.fn();

vi.mock('chokidar', () => ({
    default: {
        watch: watchMock,
    },
}));

describe('Watcher', () => {
    const run = {
        originalInput: '/root/input',
        output: '/root/input/output',
    } as unknown as Run;

    const fakeWatcher = {
        on: vi.fn(),
    };

    beforeEach(() => {
        vi.clearAllMocks();
        watchMock.mockReturnValue(fakeWatcher);
    });

    function ignored() {
        const watcher = new Watcher(run);
        expect(watcher).toBeDefined();

        expect(watchMock).toHaveBeenCalledTimes(1);
        const [, options] = watchMock.mock.calls[0];
        expect(options.ignoreInitial).toBe(true);
        expect(typeof options.ignored).toBe('function');

        return options.ignored as (path: string) => boolean;
    }

    it('should ignore the output directory when watching the input', () => {
        const isIgnored = ignored();

        // The output directory itself and everything inside it, including
        // the staging input and the atomic-write temp files.
        expect(isIgnored('/root/input/output')).toBe(true);
        expect(isIgnored('/root/input/output/index.html')).toBe(true);
        expect(isIgnored('/root/input/output/toc.js')).toBe(true);
        expect(isIgnored('/root/input/output/index.html.tmp.1784887446444.pm41uw2jfw')).toBe(
            true,
        );
        expect(isIgnored('/root/input/output/.tmp_input/index.md')).toBe(true);
    });

    it('should still watch source files and similar-named directories', () => {
        const isIgnored = ignored();

        expect(isIgnored('/root/input/index.md')).toBe(false);
        expect(isIgnored('/root/input/toc.yaml')).toBe(false);
        // A sibling directory that merely shares the output prefix.
        expect(isIgnored('/root/input/output2/index.md')).toBe(false);
    });

    it('should tell whether a path is inside a directory', () => {
        expect(isInsideDir('/root/input/output', '/root/input/output/index.html')).toBe(true);
        expect(isInsideDir('/root/input/output', '/root/input/index.md')).toBe(false);
        expect(isInsideDir('/root/input/output', '/root/input/output2/index.md')).toBe(false);
    });
});
