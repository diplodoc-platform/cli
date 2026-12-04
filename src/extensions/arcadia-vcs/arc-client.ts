import type {LogConfig} from './types';

import {lstat} from 'node:fs/promises';
import {isAbsolute, relative, resolve} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {ExecaError, execa} from 'execa';
import {minimatch} from 'minimatch';

import {memoize, normalizePath} from '@diplodoc/cli/lib/utils';

import {MTimeLog, isUsefulPath, parsePathChange} from './mtime-log';

const RETRY_DELAY_MS = 2000;
const DEFAULT_MTIME_TIMEOUT_SECONDS = 30;
// Node timers accept delays up to a signed 32-bit integer in milliseconds.
const MAX_MTIME_TIMEOUT_SECONDS = Math.floor(0x7fff_ffff / 1000);

export interface AuthorInfo {
    login: string;
    commit: string;
}

export type MTimeHistory = {
    mtimes: Record<NormalizedPath, number>;
} & ({timedOut: false} | {timedOut: true; knownPaths: Set<NormalizedPath>});

export class ArcClient {
    private config: LogConfig;

    private root: AbsolutePath;

    private repoRoot?: string;

    constructor(config: LogConfig, root: AbsolutePath) {
        this.config = config;
        this.root = root;
    }

    @memoize()
    async getBase() {
        return this.base(await this.getRoot());
    }

    async getContributors() {
        const base = await this.getBase();
        const scopes = [base, ...(this.config.vcs.scopes || [])].map(normalizePath);

        const result: Record<string, AuthorInfo[]> = {};

        for (const scope of scopes) {
            const commits = await this.parse(await this.log(scope));
            const ignore = this.config.contributors?.ignore || [];

            for (const commit of commits) {
                const skip = shouldBeIgnored(ignore, commit);

                followPaths(
                    commit.paths,
                    result,
                    (prev) => {
                        if (skip) {
                            return prev;
                        }
                        const existing = prev || [];
                        if (existing.some((e) => e.login === commit.login)) {
                            return existing;
                        }
                        return existing.concat({login: commit.login, commit: commit.sha});
                    },
                    {
                        include: new Set(['A', 'D', 'M', 'R']),
                    },
                );
            }
        }

        return result;
    }

    async getAuthors(): Promise<Record<string, {login: string; commit: string}>> {
        const base = await this.getBase();
        const scopes = [base, ...(this.config.vcs.scopes || [])].map(normalizePath);

        const authors: Record<string, {login: string; commit: string}> = {};

        for (const scope of scopes) {
            const commits = await this.parse(await this.log(scope));

            const ignore = this.config.authors?.ignore || [];

            for (const commit of commits) {
                const skip = shouldBeIgnored(ignore, {login: commit.login});

                followPaths(
                    commit.paths,
                    authors,
                    () => (skip ? undefined : {login: commit.login, commit: commit.sha}),
                    {include: new Set(['A', 'D', 'R'])},
                );
            }
        }

        return authors;
    }

    async getMTimes(paths?: ReadonlySet<NormalizedPath>): Promise<MTimeHistory> {
        const timeoutMs = mtimeTimeoutMs(this.config.mtimes?.timeoutSeconds);
        const targets = paths && new Set([...paths].filter(isUsefulPath));
        if (targets?.size === 0) {
            return {mtimes: {}, timedOut: false};
        }

        const deadline = performance.now() + timeoutMs;
        const {initialCommit} = this.config.vcs;
        try {
            const cwd = await this.getRoot(remainingTime(deadline));
            const base = this.base(cwd);
            const range = initialCommit ? await this.mtimeRange(cwd, initialCommit, deadline) : [];
            const scopes = [base, ...(this.config.vcs.scopes || []).map(normalizePath)].reverse();
            const scopeTargets = targets && (await groupPathsByScope(cwd, base, scopes, targets));

            // Historically, later scopes overwrite earlier ones regardless of commit dates.
            // Process them in reverse so an effective change makes a pathname final.
            const mtimes: MTimeHistory['mtimes'] = {};
            const decided = new Set<NormalizedPath>();
            for (const [index, scope] of scopes.entries()) {
                const candidates = scopeTargets?.get(scopeKey(scope)) ?? targets;
                const pending =
                    candidates && new Set([...candidates].filter((path) => !decided.has(path)));
                if (pending?.size === 0) {
                    continue;
                }

                const {effects, timedOut} = await this.mtimeLog(
                    cwd,
                    [...range, scope],
                    deadline,
                    pending,
                );
                for (const [path, value] of effects) {
                    if (!decided.has(path)) {
                        decided.add(path);
                        if (value !== null) {
                            mtimes[path] = value;
                        }
                    }
                }

                if (timedOut) {
                    return {
                        mtimes,
                        knownPaths:
                            paths && targets
                                ? findKnownPaths(
                                      scopes.slice(index),
                                      paths,
                                      targets,
                                      decided,
                                      scopeTargets,
                                  )
                                : decided,
                        timedOut,
                    };
                }
            }
            return {mtimes, timedOut: false};
        } catch (error) {
            if (isMTimeTimeout(error)) {
                return {
                    mtimes: {},
                    knownPaths: new Set(paths && [...paths].filter((path) => !targets?.has(path))),
                    timedOut: true,
                };
            }
            throw error;
        }
    }

    private async mtimeRange(cwd: string, initialCommit: string, deadline: number) {
        const run = () => arc(cwd, ['log', '-n1', '--oneline'], remainingTime(deadline));
        let record: string;
        try {
            record = await run();
        } catch (error) {
            if (!isArcDeadline(error) || deadline - performance.now() <= RETRY_DELAY_MS) {
                throw error;
            }
            await setTimeout(RETRY_DELAY_MS);
            record = await run();
        }
        const [commit] = record.split(' ');
        return [`${commit}..${initialCommit}`];
    }

    private async mtimeLog(
        cwd: string,
        filters: string[],
        deadline: number,
        paths?: ReadonlySet<NormalizedPath>,
    ) {
        const read = async () => {
            const log = new MTimeLog(this.config.vcs.initialCommit, paths);
            const timeout = Math.ceil(deadline - performance.now());
            if (timeout <= 0) {
                return {effects: log.effects, timedOut: true, retry: false};
            }

            const stop = new AbortController();
            const subprocess = execa('arc', ['log', '--name-status', ...filters], {
                cwd,
                buffer: {stdout: false},
                cancelSignal: stop.signal,
                forceKillAfterDelay: 500,
                timeout,
                reject: false,
            });
            for await (const line of subprocess) {
                if (log.read(line)) {
                    stop.abort();
                    break;
                }
            }
            const result = await subprocess;
            if (!result.failed || (stop.signal.aborted && result.isCanceled)) {
                log.finishCommit();
                return {effects: log.effects, timedOut: false, retry: false};
            }
            if (isMTimeTimeout(result)) {
                // The final record may be truncated. Retain only commits finished by a subsequent header.
                return {effects: log.effects, timedOut: true, retry: isArcDeadline(result)};
            }
            throw result;
        };

        const first = await read();
        if (first.retry && deadline - performance.now() > RETRY_DELAY_MS) {
            await setTimeout(RETRY_DELAY_MS);
            const retry = await read();
            if (retry.timedOut) {
                for (const [path, value] of first.effects) {
                    if (!retry.effects.has(path)) {
                        retry.effects.set(path, value);
                    }
                }
            }
            return retry;
        }
        return first;
    }

    private async parse(content: string) {
        const lines = content.split(/\r?\n/);

        type Commit = {sha: string; login: string; unixtime: number; paths: string[]};
        const commits: Commit[] = [];

        const initialCommit = this.config.vcs.initialCommit;
        let currentCommit: Commit | null = null;
        let state: 'header' | 'message' | 'paths' = 'header';

        for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
            const line = lines[lineIndex];

            if (line.startsWith('commit ')) {
                if (currentCommit) {
                    commits.push(currentCommit);
                }
                currentCommit = {
                    sha: line.slice(7).trim(),
                    login: '',
                    unixtime: 0,
                    paths: [],
                };
                state = 'header';
                continue;
            }

            if (!currentCommit) {
                continue;
            }

            if (state === 'header') {
                if (line.startsWith('author:')) {
                    currentCommit.login = line.slice('author:'.length).trim();
                } else if (line.startsWith('date:')) {
                    const iso = line.slice('date:'.length).trim();
                    const timestamp = Date.parse(iso);
                    currentCommit.unixtime = Math.floor(timestamp / 1000) || 0;
                } else if (line.trim() === '') {
                    state = 'message';
                }
                continue;
            }

            if (state === 'message') {
                // Switch to paths block on first status line like "<LETTER> <spaces> path"
                if (/^[ADMRT]\s+/.test(line)) {
                    state = 'paths';
                    // Don't continue, allow processing this line as a path
                } else {
                    continue;
                }
            }

            if (state === 'paths') {
                if (/^(commit\s)/.test(line)) {
                    // Next commit started
                    lineIndex--; // Reprocess this line as commit start on next iteration
                    state = 'header';
                    continue;
                }

                if (!line.trim()) {
                    continue;
                }

                // Lines like: "M   path" or "R   from   to" with multiple spaces or tabs
                if (/^[ADMRT](\s+)/.test(line)) {
                    currentCommit.paths.push(line);
                }
            }
        }

        if (currentCommit) {
            commits.push(currentCommit);
        }

        // Optionally trim by initialCommit: process commits from newest to oldest and stop at initialCommit (inclusive)
        if (initialCommit) {
            const commitIndex = commits.findIndex((commit) => commit.sha.startsWith(initialCommit));
            if (commitIndex !== -1) {
                // Keep only commits from start to initialCommit (inclusive)
                // Log already goes from newest to oldest, so take from 0 to idx+1
                commits.splice(commitIndex + 1);
            }
        }

        // Convert to order from oldest to newest so the latest state is current
        commits.reverse();
        return commits;
    }

    private async lastCommit() {
        const record = await this.run('log', '-n1', '--oneline');
        const [commit] = record.split(' ');
        return commit;
    }

    private async log(scope: RelativePath): Promise<string> {
        const filter: string[] = [scope];
        if (this.config.vcs.initialCommit) {
            filter.unshift(`${await this.lastCommit()}..${this.config.vcs.initialCommit}`);
        }
        return this.run('log', '--name-status', ...filter);
    }

    private async run(...args: string[]) {
        const cwd = await this.getRoot();

        try {
            return await arc(cwd, args);
        } catch (error) {
            if (args[0] !== 'log' || !isArcDeadline(error)) {
                throw error;
            }

            await setTimeout(RETRY_DELAY_MS);
            return arc(cwd, args);
        }
    }

    private async getRoot(timeout?: number) {
        this.repoRoot ??= await arc(this.root, ['root'], timeout);
        return this.repoRoot;
    }

    private base(cwd: string) {
        return normalizePath(relative(cwd, this.root)) || ('.' as NormalizedPath);
    }
}

//

async function arc(cwd: string, args: string[], timeout?: number) {
    // Arc may write diagnostics to stderr even on success (for example, dns:///).
    // Let execa reject failed commands based on their exit code.
    const {stdout} = await execa('arc', args, {
        cwd,
        buffer: true,
        maxBuffer: 1024 * 1024 * 64,
        ...(timeout === undefined ? {} : {timeout, forceKillAfterDelay: 500}),
    });

    return stdout || '';
}

class MTimeTimeout extends Error {}

function mtimeTimeoutMs(timeoutSeconds = DEFAULT_MTIME_TIMEOUT_SECONDS) {
    if (
        !Number.isInteger(timeoutSeconds) ||
        timeoutSeconds < 1 ||
        timeoutSeconds > MAX_MTIME_TIMEOUT_SECONDS
    ) {
        throw new Error(
            `mtimes.timeoutSeconds must be an integer between 1 and ${MAX_MTIME_TIMEOUT_SECONDS}.`,
        );
    }
    return timeoutSeconds * 1000;
}

function remainingTime(deadline: number) {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) {
        throw new MTimeTimeout();
    }
    return remaining;
}

function isMTimeTimeout(error: unknown) {
    return (
        error instanceof MTimeTimeout ||
        (error instanceof ExecaError && error.timedOut) ||
        isArcDeadline(error)
    );
}

function isArcDeadline(error: unknown) {
    return (
        error instanceof ExecaError &&
        Boolean(error.exitCode) &&
        /\bDEADLINE_EXCEEDED\b/.test(error.stderr ?? '')
    );
}

async function groupPathsByScope(
    cwd: string,
    base: NormalizedPath,
    scopes: NormalizedPath[],
    paths: ReadonlySet<NormalizedPath>,
) {
    const groups = new Map<NormalizedPath, NormalizedPath[]>();
    await Promise.all(
        [...new Set(scopes.map(scopeKey))].map(async (scope) => {
            if (isAbsolute(scope) || scope === '..' || scope.startsWith('../')) {
                return;
            }

            // Arc can resolve a staged file scope to its copy source. Restrict the target
            // set only for known directories. Other scopes may return any of the targets.
            const directory =
                scope === base ||
                (await lstat(resolve(cwd, scope)).catch(() => undefined))?.isDirectory();
            if (directory) {
                groups.set(scope, []);
            }
        }),
    );

    for (const path of paths) {
        groups.get('.' as NormalizedPath)?.push(path);
        for (let end = path.length; end > 0; end = path.lastIndexOf('/', end - 1)) {
            groups.get(path.slice(0, end) as NormalizedPath)?.push(path);
        }
    }
    return groups;
}

function scopeKey(scope: NormalizedPath) {
    return isAbsolute(scope) ? scope : (scope.replace(/\/$/, '') as NormalizedPath);
}

function findKnownPaths(
    scopes: NormalizedPath[],
    paths: ReadonlySet<NormalizedPath>,
    targets: ReadonlySet<NormalizedPath>,
    decided: ReadonlySet<NormalizedPath>,
    scopeTargets?: ReadonlyMap<NormalizedPath, NormalizedPath[]>,
) {
    const known = new Set(paths);
    for (const scope of scopes) {
        for (const path of scopeTargets?.get(scopeKey(scope)) ?? targets) {
            if (!decided.has(path)) {
                known.delete(path);
            }
        }
    }
    return known;
}

function followPaths<T>(
    lines: string[],
    map: Record<string, T>,
    value: (prev: T) => T,
    opts?: {include?: Set<string>},
) {
    for (const rawLine of lines) {
        const change = parsePathChange(rawLine);
        if (!change) {
            continue;
        }
        const {status, from, to} = change;

        if (opts?.include && !opts.include.has(status)) {
            continue;
        }

        if (status === 'R') {
            const val = value(map[from]);
            if (val) {
                map[to] = val;
            }
            delete map[from];
        } else if (status === 'D') {
            delete map[from];
        } else {
            const val = value(map[from]);
            if (val) {
                map[from] = val;
            }
        }
    }
}

type ShouldAuthorBeIgnoredArgs = {
    login?: string;
};

function shouldBeIgnored(ignore: string[], {login}: ShouldAuthorBeIgnoredArgs) {
    if (!login) {
        return false;
    }

    if (!ignore.length) {
        return false;
    }

    for (const pattern of ignore) {
        if (minimatch(login, pattern)) {
            return true;
        }
    }

    return false;
}
