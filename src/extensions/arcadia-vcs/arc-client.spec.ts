import type {LogConfig} from './types';
import type * as ExecaModule from 'execa';

import {resolve} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {when} from 'vitest-when';
import {ExecaError, execa} from 'execa';
import {dedent} from 'ts-dedent';

import {normalizePath} from '@diplodoc/cli/lib/utils';

import {ArcClient} from './arc-client';

type Result = ExecaModule.Result;

const baseDir = __dirname;

// Mock at module level
vi.mock('execa', async (importOriginal) => ({
    ...(await importOriginal<typeof ExecaModule>()),
    execa: vi.fn(),
}));

vi.mock('node:timers/promises', () => ({setTimeout: vi.fn().mockResolvedValue(undefined)}));

// Helper functions for data preparation
function createClientWithSampleData(sample: string, config: LogConfig = {vcs: {}}) {
    vi.mocked(execa).mockImplementation(((_command: string, args: string[], options?: object) => {
        if (args[0] === 'root') {
            return Promise.resolve({stdout: baseDir});
        }
        if (options && 'cancelSignal' in options) {
            return stream(sample);
        }
        return Promise.resolve({stdout: sample});
    }) as typeof execa);
    return new ArcClient(config, baseDir);
}

function stream(output: string, result: object = {failed: false}, readLine = vi.fn()) {
    return Object.assign(Promise.resolve(result), {
        async *[Symbol.asyncIterator]() {
            for (const line of output.split('\n')) {
                readLine(line);
                yield line;
            }
        },
    });
}

function fakeLogError(stderr: string) {
    return Object.assign(new ExecaError(), {exitCode: 1, failed: true, stderr});
}

function mockMTimeLogs(log: (args: string[], options: ExecaModule.Options) => unknown) {
    const root = resolve(baseDir, '../../..');
    vi.mocked(execa).mockImplementation(((
        _command: string,
        args: string[],
        options: ExecaModule.Options,
    ) =>
        args[0] === 'root' ? Promise.resolve({stdout: root}) : log(args, options)) as typeof execa);
}

const knownPaths = (...paths: string[]) => new Set(paths.map(normalizePath));

// Common test data
const BASIC_COMMIT_SAMPLE = dedent`
    commit abcdef1234567890
    author: login1
    date: 2025-01-01T00:00:00Z
    revision: 1

        Message line

    A   file1.md
    D   file2.yaml

`;

const MULTIPLE_COMMITS_SAMPLE = dedent`
    commit commit3
    author: author3
    date: 2025-01-03T00:00:00Z
    revision: 3

        Third commit

    M   file1.md

    commit commit2
    author: author2
    date: 2025-01-02T00:00:00Z
    revision: 2

        Second commit

    A   file1.md

    commit commit1
    author: author1
    date: 2025-01-01T00:00:00Z
    revision: 1

        First commit

    A   file0.md

`;

const RENAME_SAMPLE = dedent`
    commit rename_commit
    author: renamer
    date: 2025-01-02T00:00:00Z
    revision: 2

        Rename file

    R   old_file.md   new_file.md

    commit create_commit
    author: creator
    date: 2025-01-01T00:00:00Z
    revision: 1

        Create file

    A   old_file.md

`;

const DELETE_SAMPLE = dedent`
    commit delete_commit
    author: deleter
    date: 2025-01-02T00:00:00Z
    revision: 2

        Delete file

    D   file_to_delete.md

    commit create_commit
    author: creator
    date: 2025-01-01T00:00:00Z
    revision: 1

        Create files

    A   file_to_delete.md
    A   file0.md

`;

const INITIAL_COMMIT_SAMPLE = dedent`
    commit commit3
    author: author3
    date: 2025-01-03T00:00:00Z
    revision: 3

        Third commit

    A   file1.md

    commit commit2
    author: author2
    date: 2025-01-02T00:00:00Z
    revision: 2

        Second commit

    A   file2.md

    commit commit1
    author: author1
    date: 2025-01-01T00:00:00Z
    revision: 1

        First commit

    A   file0.md

`;

const DELETE_WITH_INITIAL_COMMIT_SAMPLE = dedent`
    commit delete_commit
    author: deleter
    date: 2025-01-03T00:00:00Z
    revision: 3

        Delete file

    D   file_to_delete.md

    commit modify_commit
    author: modifier
    date: 2025-01-02T00:00:00Z
    revision: 2

        Modify file

    A   file_to_delete.md
    A   file0.md

    commit create_commit
    author: creator
    date: 2025-01-01T00:00:00Z
    revision: 1

        Create file

    A   file1.md

`;

function arc(args: string[], options: object = expect.anything()) {
    const mocked = vi.mocked(execa);
    // @ts-ignore
    return when(mocked).calledWith('arc', args, options);
}

describe('ArcClient', () => {
    afterEach(() => {
        vi.resetModules();
        vi.resetAllMocks();
        vi.restoreAllMocks();
        vi.mocked(setTimeout).mockResolvedValue(undefined);
    });

    it('should keep successful output when arc writes to stderr', async () => {
        vi.mocked(execa).mockResolvedValue({
            stdout: baseDir,
            stderr: 'the target uri is not valid: dns:///',
            exitCode: 0,
        } as Result);

        const client = new ArcClient({vcs: {}}, baseDir);

        expect(await client.getBase()).toBe('.');
    });

    it('should propagate a failed arc command', async () => {
        const error = Object.assign(new Error('DEADLINE_EXCEEDED'), {exitCode: 1});
        vi.mocked(execa).mockRejectedValueOnce(error);

        const client = new ArcClient({vcs: {}}, baseDir);

        await expect(client.getBase()).rejects.toBe(error);
    });

    it('should retry a timed out log once and discard its partial output', async () => {
        const error = fakeLogError('Error in grpc call code = DEADLINE_EXCEEDED');
        const log = vi
            .fn()
            .mockReturnValueOnce(stream(MULTIPLE_COMMITS_SAMPLE, error))
            .mockReturnValue(stream(BASIC_COMMIT_SAMPLE));
        mockMTimeLogs(log);
        const client = new ArcClient({vcs: {}}, resolve(baseDir, '../../..'));

        expect(await client.getMTimes()).toEqual({
            mtimes: {'file1.md': 1735689600},
            timedOut: false,
        });
        expect(log).toHaveBeenCalledTimes(2);
        expect(setTimeout).toHaveBeenCalledWith(2000);
    });

    it('should keep confirmed paths across scopes when a full history search times out', async () => {
        const completed = 'src/completed.md';
        const deleted = 'src/deleted.md';
        const partial = 'tests/partial.md';
        const interrupted = 'tests/interrupted.md';
        const timeout = Object.assign(new ExecaError(), {failed: true, timedOut: true});
        const log = vi.fn((args: string[]) => {
            if (args.at(-1) === 'src') {
                return stream(
                    `commit complete\ndate: 2025-01-01T00:00:00Z\n\nM ${completed}\nD ${deleted}`,
                );
            }
            return stream(
                `commit complete\ndate: 2025-01-03T00:00:00Z\n\nM ${partial}\ncommit interrupted\ndate: 2025-01-02T00:00:00Z\n\nM ${interrupted}`,
                timeout,
            );
        });
        mockMTimeLogs(log);
        const client = new ArcClient({vcs: {scopes: ['tests', 'src']}}, baseDir);

        await expect(client.getMTimes()).resolves.toEqual({
            mtimes: {[completed]: 1735689600, [partial]: 1735862400},
            knownPaths: knownPaths(completed, deleted, partial),
            timedOut: true,
        });
        expect(log.mock.calls.map(([args]) => args.at(-1))).toEqual(['src', 'tests']);
    });

    it('should not retry other log errors', async () => {
        const error = fakeLogError('PERMISSION_DENIED');
        const log = vi.fn().mockReturnValue(stream('', error));
        mockMTimeLogs(log);
        const client = new ArcClient({vcs: {}}, resolve(baseDir, '../../..'));

        await expect(client.getMTimes()).rejects.toBe(error);
        expect(log).toHaveBeenCalledTimes(1);
        expect(setTimeout).not.toHaveBeenCalled();
    });

    it('should stop only after the complete commit that resolves the requested paths', async () => {
        const log = dedent`
            commit copy_info_only
            date: 2025-01-04T00:00:00Z

                Change recorded copy source without changing content

            commit latest_edit
            date: 2025-01-03T00:00:00Z

            D page.md
            A page.md
            R old.yaml new.yaml

            commit older
            date: 2025-01-02T00:00:00Z

            M unrelated.md
        `;
        const readLine = vi.fn();
        const child = vi.fn().mockReturnValue(stream(log, {failed: false}, readLine));
        mockMTimeLogs(child);
        const client = new ArcClient({vcs: {}}, resolve(baseDir, '../../..'));

        await expect(
            client.getMTimes(knownPaths('page.md', 'old.yaml', 'new.yaml')),
        ).resolves.toEqual({
            mtimes: {'page.md': 1735862400, 'new.yaml': 1735862400},
            timedOut: false,
        });
        const [[args, options]] = child.mock.calls;
        expect(args).toEqual(['log', '--name-status', '.']);
        expect(options.cancelSignal.aborted).toBe(true);
        expect(readLine).toHaveBeenLastCalledWith('commit older');
    });

    it('should honor scope precedence and skip unrelated directories', async () => {
        const page = 'src/extensions/arcadia-vcs/page.md';
        const fallback = 'src/extensions/arcadia-vcs/fallback.md';
        const child = vi.fn((args: string[]) => {
            if (args.at(-1) === 'src') {
                return stream(`commit old\ndate: 2025-01-01T00:00:00Z\n\nM ${page}`);
            }
            return stream(`commit new\ndate: 2025-01-03T00:00:00Z\n\nM ${page}\nM ${fallback}`);
        });
        mockMTimeLogs(child);
        const client = new ArcClient({vcs: {scopes: ['src', 'tests']}}, baseDir);

        await expect(client.getMTimes(knownPaths(page, fallback))).resolves.toEqual({
            mtimes: {[page]: 1735689600, [fallback]: 1735862400},
            timedOut: false,
        });
        expect(child.mock.calls.map(([args]) => args.at(-1))).toEqual([
            'src',
            'src/extensions/arcadia-vcs',
        ]);
    });

    it('should keep committed dates and distinguish an unfinished command from absence', async () => {
        const log = dedent`
            commit completed
            date: 2025-01-03T00:00:00Z

            M src/extensions/arcadia-vcs/page.md
            D src/extensions/arcadia-vcs/deleted.md

            commit interrupted
            date: 2025-01-02T00:00:00Z

            M src/extensions/arcadia-vcs/incomplete.md
        `;
        const child = vi.fn().mockReturnValue(
            stream(
                log,
                Object.assign(new ExecaError(), {
                    failed: true,
                    timedOut: true,
                }),
            ),
        );
        mockMTimeLogs(child);
        const client = new ArcClient({vcs: {}}, baseDir);

        await expect(
            client.getMTimes(
                knownPaths(
                    'src/extensions/arcadia-vcs/page.md',
                    'src/extensions/arcadia-vcs/incomplete.md',
                    'src/extensions/arcadia-vcs/deleted.md',
                    'outside/known-absent.md',
                ),
            ),
        ).resolves.toEqual({
            mtimes: {'src/extensions/arcadia-vcs/page.md': 1735862400},
            knownPaths: knownPaths(
                'src/extensions/arcadia-vcs/page.md',
                'src/extensions/arcadia-vcs/deleted.md',
                'outside/known-absent.md',
            ),
            timedOut: true,
        });
        expect(child).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['default', undefined, 30_000],
        ['configured', {timeoutSeconds: 90}, 90_000],
    ] as const)(
        'should share the %s time limit across directory logs',
        async (_, mtimes, budget) => {
            let now = 0;
            vi.spyOn(performance, 'now').mockImplementation(() => now);
            const child = vi.fn((args: string[]) => {
                if (args.at(-1) === 'src') {
                    now = 20_000;
                }
                return stream('');
            });
            mockMTimeLogs(child);
            const client = new ArcClient({vcs: {scopes: ['src']}, mtimes}, baseDir);

            await client.getMTimes(knownPaths('src/extensions/arcadia-vcs/page.md'));

            const calls = vi.mocked(execa).mock.calls as unknown as [
                string,
                string[],
                ExecaModule.Options,
            ][];
            const options = calls.map(([, , options]) => options);
            expect(options.map((item) => item?.timeout)).toEqual([budget, budget, budget - 20_000]);
        },
    );

    it.each([0, -1, 1.5, '30', null, 2_147_484])(
        'should reject invalid mtime timeout %s before reading history',
        async (timeoutSeconds) => {
            const client = new ArcClient(
                {vcs: {}, mtimes: {timeoutSeconds: timeoutSeconds as number}},
                baseDir,
            );

            await expect(client.getMTimes()).rejects.toThrow('mtimes.timeoutSeconds');
            expect(execa).not.toHaveBeenCalled();
        },
    );

    it('should parse authors from arc CLI', async () => {
        const client = createClientWithSampleData(BASIC_COMMIT_SAMPLE);

        const authors = await client.getAuthors();
        expect(authors).toEqual({
            'file1.md': {
                login: 'login1',
                commit: 'abcdef1234567890',
            },
        });
    });

    it('should parse contributors', async () => {
        const client = createClientWithSampleData(BASIC_COMMIT_SAMPLE);

        const contributors = await client.getContributors();
        expect(contributors).toEqual({
            'file1.md': [
                {
                    login: 'login1',
                    commit: 'abcdef1234567890',
                },
            ],
        });
    });

    it('should parse mtimes as unix timestamps', async () => {
        const client = createClientWithSampleData(BASIC_COMMIT_SAMPLE);

        const {mtimes} = await client.getMTimes();
        expect(mtimes).toEqual({
            'file1.md': Math.floor(new Date('2025-01-01T00:00:00Z').getTime() / 1000),
        });
    });

    it('should handle multiple commits for authors', async () => {
        const client = createClientWithSampleData(MULTIPLE_COMMITS_SAMPLE);

        const authors = await client.getAuthors();

        // Check full structure: both files with correct authors
        expect(authors).toEqual({
            'file1.md': {
                login: 'author2',
                commit: 'commit2',
            },
            'file0.md': {
                login: 'author1',
                commit: 'commit1',
            },
        });
    });

    it('should handle multiple commits for contributors', async () => {
        const client = createClientWithSampleData(MULTIPLE_COMMITS_SAMPLE);

        const contributors = await client.getContributors();

        // Check full structure: both files with correct contributors
        expect(contributors).toEqual({
            'file1.md': [
                {login: 'author2', commit: 'commit2'},
                {login: 'author3', commit: 'commit3'},
            ],
            'file0.md': [{login: 'author1', commit: 'commit1'}],
        });
    });

    it('should handle file rename correctly for authors', async () => {
        const client = createClientWithSampleData(RENAME_SAMPLE);

        const authors = await client.getAuthors();

        // Check full structure: old file removed, new file has correct author
        expect(authors).toEqual({
            'new_file.md': {
                login: 'renamer',
                commit: 'rename_commit',
            },
        });
    });

    it('should handle file rename correctly for contributors', async () => {
        const client = createClientWithSampleData(RENAME_SAMPLE);

        const contributors = await client.getContributors();

        // Check full structure: old file removed, new file has both contributors
        expect(contributors).toEqual({
            'new_file.md': [
                {login: 'creator', commit: 'create_commit'},
                {login: 'renamer', commit: 'rename_commit'},
            ],
        });
    });

    it('should handle file deletion correctly', async () => {
        const client = createClientWithSampleData(DELETE_SAMPLE);

        const authors = await client.getAuthors();
        const contributors = await client.getContributors();

        // Check full structure: deleted file absent, existing file present
        expect(authors).toEqual({
            'file0.md': {
                login: 'creator',
                commit: 'create_commit',
            },
        });
        expect(contributors).toEqual({
            'file0.md': [
                {
                    login: 'creator',
                    commit: 'create_commit',
                },
            ],
        });
    });

    it('should respect initialCommit for authors', async () => {
        const client = createClientWithSampleData(MULTIPLE_COMMITS_SAMPLE, {
            vcs: {initialCommit: 'commit2'},
        });

        const authors = await client.getAuthors();
        // Author should be the one who created the file within limited history (commit2)
        expect(authors['file1.md']).toEqual({
            login: 'author2',
            commit: 'commit2',
        });
    });

    it('should respect initialCommit for contributors', async () => {
        const client = createClientWithSampleData(MULTIPLE_COMMITS_SAMPLE, {
            vcs: {initialCommit: 'commit2'},
        });

        const contributors = await client.getContributors();

        // Check full structure: only contributors from remaining commits
        expect(contributors).toEqual({
            'file1.md': [
                {login: 'author2', commit: 'commit2'},
                {login: 'author3', commit: 'commit3'},
            ],
        });
    });

    it('should respect initialCommit for mtimes', async () => {
        const client = createClientWithSampleData(MULTIPLE_COMMITS_SAMPLE, {
            vcs: {initialCommit: 'commit2'},
        });

        const {mtimes} = await client.getMTimes();

        // Modification time should be from commit3 (last commit in limited history)
        const expectedTime = Math.floor(new Date('2025-01-03T00:00:00Z').getTime() / 1000);
        expect(mtimes[normalizePath('file1.md')]).toBe(expectedTime);
    });

    it('should handle initialCommit with partial commit hash', async () => {
        const client = createClientWithSampleData(BASIC_COMMIT_SAMPLE, {
            vcs: {initialCommit: 'abcdef'},
        });

        const authors = await client.getAuthors();
        expect(authors['file1.md']).toEqual({
            login: 'login1',
            commit: 'abcdef1234567890',
        });
    });

    it('should handle initialCommit not found', async () => {
        const client = createClientWithSampleData(MULTIPLE_COMMITS_SAMPLE, {
            vcs: {initialCommit: 'nonexistent'},
        });

        const authors = await client.getAuthors();
        // If initialCommit not found, should process all commits
        expect(authors).toEqual({
            'file1.md': {
                login: 'author2',
                commit: 'commit2',
            },
            'file0.md': {
                login: 'author1',
                commit: 'commit1',
            },
        });
    });

    it('should handle initialCommit at the beginning of log', async () => {
        const client = createClientWithSampleData(INITIAL_COMMIT_SAMPLE, {
            vcs: {initialCommit: 'commit3'},
        });

        const authors = await client.getAuthors();
        // Should remain only commit3
        expect(authors['file1.md']).toEqual({
            login: 'author3',
            commit: 'commit3',
        }); // File modifier in commit3
        expect(authors['file0.md']).toBeUndefined(); // File from commit1 excluded
    });

    it('should handle file deletion with initialCommit', async () => {
        const client = createClientWithSampleData(DELETE_WITH_INITIAL_COMMIT_SAMPLE, {
            vcs: {initialCommit: 'modify_commit'},
        });

        const authors = await client.getAuthors();
        // File should not exist because it's created in modify_commit (commit2),
        // but then deleted in delete_commit (commit3), which is processed first
        expect(authors['file_to_delete.md']).toBeUndefined();

        // file0.md should exist because it's created in modify_commit (commit2)
        // and not deleted in subsequent commits
        expect(authors['file0.md']).toEqual({
            login: 'modifier',
            commit: 'modify_commit',
        });
    });

    it('should handle empty log with initialCommit', async () => {
        const client = createClientWithSampleData('', {vcs: {initialCommit: 'commit1'}});

        const authors = await client.getAuthors();
        const contributors = await client.getContributors();
        const {mtimes} = await client.getMTimes();

        expect(authors).toEqual({});
        expect(contributors).toEqual({});
        expect(mtimes).toEqual({});
    });

    it('should ignore authors by pattern', async () => {
        const client = createClientWithSampleData(MULTIPLE_COMMITS_SAMPLE, {
            vcs: {},
            authors: {ignore: ['author2']},
        });

        const authors = await client.getAuthors();

        // author2 should be ignored, only author1 and author3 should remain
        expect(authors).toEqual({
            'file0.md': {
                login: 'author1',
                commit: 'commit1',
            },
        });
    });

    it('should ignore contributors by pattern', async () => {
        const client = createClientWithSampleData(MULTIPLE_COMMITS_SAMPLE, {
            vcs: {},
            contributors: {ignore: ['author3']},
        });

        const contributors = await client.getContributors();

        // author3 should be ignored from file1.md contributors
        expect(contributors).toEqual({
            'file1.md': [{login: 'author2', commit: 'commit2'}],
            'file0.md': [{login: 'author1', commit: 'commit1'}],
        });
    });

    it('should ignore multiple patterns', async () => {
        const client = createClientWithSampleData(MULTIPLE_COMMITS_SAMPLE, {
            vcs: {},
            authors: {ignore: ['author*']},
            contributors: {ignore: ['author1', 'author3']},
        });

        const authors = await client.getAuthors();
        const contributors = await client.getContributors();

        // All authors should be ignored due to wildcard pattern
        expect(authors).toEqual({});

        // Only author2 should remain in contributors
        expect(contributors).toEqual({
            'file1.md': [{login: 'author2', commit: 'commit2'}],
        });
    });

    it('should pass initialCommit range to arc log', async () => {
        const mocked = vi.mocked(execa);

        arc(['root']).thenResolve({stdout: baseDir} as Result);
        arc(['log', '-n1', '--oneline'], expect.anything()).thenResolve({
            stdout: 'commit3 some message',
        } as Result);
        arc(['log', '--name-status', 'commit3..commit2', '.'], expect.anything()).thenResolve({
            stdout: MULTIPLE_COMMITS_SAMPLE,
        } as Result);

        const client = new ArcClient({vcs: {initialCommit: 'commit2', scopes: []}}, baseDir);
        await client.getAuthors();

        const calls = mocked.mock.calls;
        const logCall = calls.find(
            ([cmd, argv]) =>
                cmd === 'arc' &&
                Array.isArray(argv) &&
                argv[0] === 'log' &&
                argv.includes('--name-status'),
        );
        expect(logCall).toBeTruthy();
        const [, argv] = logCall as [string, string[]];
        expect(argv).toEqual(expect.arrayContaining(['commit3..commit2']));
    });

    it('should include scopes when calling arc log', async () => {
        const mocked = vi.mocked(execa);

        arc(['root']).thenResolve({stdout: baseDir} as Result);
        arc(['log', '-n1', '--oneline'], expect.anything()).thenResolve({
            stdout: 'commit3 msg',
        } as Result);
        arc(['log', '--name-status', 'commit3..commit2', '.'], expect.anything()).thenResolve({
            stdout: MULTIPLE_COMMITS_SAMPLE,
        } as Result);
        arc(['log', '--name-status', 'commit3..commit2', 'docs'], expect.anything()).thenResolve({
            stdout: MULTIPLE_COMMITS_SAMPLE,
        } as Result);

        const client = new ArcClient({vcs: {initialCommit: 'commit2', scopes: ['docs']}}, baseDir);
        await client.getAuthors();

        const calls = mocked.mock.calls.filter(
            ([cmd, argv]) =>
                cmd === 'arc' &&
                Array.isArray(argv) &&
                argv[0] === 'log' &&
                argv.includes('--name-status'),
        ) as Array<[string, string[]]>;
        expect(calls.length).toBe(2);

        const argsList = calls.map(([, argv]) => argv);
        const hasBaseScope = argsList.some(
            (argv) =>
                argv.includes('.') ||
                argv.some((a) => typeof a === 'string' && a.includes('arcadia-vcs')),
        );
        const hasDocsScope = argsList.some((argv) => argv.includes('docs'));
        expect(hasBaseScope).toBe(true);
        expect(hasDocsScope).toBe(true);
    });

    it('should include author for files in different scopes from same commit', async () => {
        const scope1Log = dedent`
            commit commit1
            author: author1
            date: 2025-01-01T00:00:00Z
            revision: 1

                Commit in scope 1

            A   scope1/file.md
        `;

        const scope2Log = dedent`
            commit commit1
            author: author1
            date: 2025-01-01T00:00:00Z
            revision: 1

                Commit in scope 2

            A   scope2/file.md
        `;

        arc(['root'], expect.anything()).thenResolve({stdout: baseDir} as Result);
        arc(['log', '--name-status', '.'], expect.anything()).thenResolve({
            stdout: scope1Log,
        } as Result);
        arc(['log', '--name-status', 'docs'], expect.anything()).thenResolve({
            stdout: scope2Log,
        } as Result);

        const client = new ArcClient({vcs: {scopes: ['docs']}}, baseDir);
        const authors = await client.getAuthors();

        expect(authors['scope1/file.md']).toEqual({
            login: 'author1',
            commit: 'commit1',
        });
        expect(authors['scope2/file.md']).toEqual({
            login: 'author1',
            commit: 'commit1',
        });
    });

    it('should include contributors for files in different scopes from same commit', async () => {
        const scope1Log = dedent`
            commit commit1
            author: author1
            date: 2025-01-01T00:00:00Z
            revision: 1

                Commit in scope 1

            M   scope1/file.md
        `;

        const scope2Log = dedent`
            commit commit2
            author: author2
            date: 2025-01-02T00:00:00Z
            revision: 2

                Commit in scope 2

            M   scope2/file.md

            commit commit1
            author: author1
            date: 2025-01-01T00:00:00Z
            revision: 1

                Same commit in scope 2

            M   scope2/file.md
        `;

        arc(['root'], expect.anything()).thenResolve({stdout: baseDir} as Result);
        arc(['log', '--name-status', '.'], expect.anything()).thenResolve({
            stdout: scope1Log,
        } as Result);
        arc(['log', '--name-status', 'docs'], expect.anything()).thenResolve({
            stdout: scope2Log,
        } as Result);

        const client = new ArcClient({vcs: {scopes: ['docs']}}, baseDir);
        const contributors = await client.getContributors();

        expect(contributors['scope1/file.md']).toEqual([
            {
                login: 'author1',
                commit: 'commit1',
            },
        ]);
        expect(contributors['scope2/file.md']).toEqual([
            {
                login: 'author1',
                commit: 'commit1',
            },
            {
                login: 'author2',
                commit: 'commit2',
            },
        ]);
    });

    it('should not duplicate contributors if same commit in multiple scopes', async () => {
        const sharedLog = dedent`
            commit commit1
            author: author1
            date: 2025-01-01T00:00:00Z
            revision: 1

                Commit touching shared file

            M   shared/file.md
        `;

        arc(['root'], expect.anything()).thenResolve({stdout: baseDir} as Result);
        arc(['log', '--name-status', '.'], expect.anything()).thenResolve({
            stdout: sharedLog,
        } as Result);
        arc(['log', '--name-status', 'docs'], expect.anything()).thenResolve({
            stdout: sharedLog,
        } as Result);

        const client = new ArcClient({vcs: {scopes: ['docs']}}, baseDir);
        const contributors = await client.getContributors();

        expect(contributors['shared/file.md']).toEqual([
            {
                login: 'author1',
                commit: 'commit1',
            },
        ]);
    });
});
