import type {Run} from '@diplodoc/cli/lib/run';
import type {Contributor, SyncData, VcsConnector} from '@diplodoc/cli/lib/vcs';
import type {Config} from './types';

import {dirname} from 'node:path';
import {isMainThread} from 'node:worker_threads';
import {uniqBy} from 'lodash';

import {bounded, normalizePath} from '@diplodoc/cli/lib/utils';
import {configPath} from '@diplodoc/cli/lib/config';

import {ArcClient} from './arc-client';

export class ArcadiaVcsConnector implements VcsConnector {
    private authorByPath: Record<NormalizedPath, Contributor> = {};

    private contributorsByPath: Record<NormalizedPath, Contributor[]> = {};

    private mtimeByPath: Record<NormalizedPath, number> = {};

    private mtimeKnownPaths?: Set<NormalizedPath>;

    private config: Config;

    private arc: ArcClient;

    private run: Run<Config>;

    private base = '.' as NormalizedPath;

    private available = false;

    constructor(run: Run<Config>) {
        this.run = run;
        this.config = run.config;
        this.arc = new ArcClient(run.config, dirname(run.config[configPath] as AbsolutePath));
    }

    async init() {
        if (!isMainThread) {
            return this;
        }

        const {mtimes, authors, contributors} = this.config;

        if (!mtimes.enabled && !authors.enabled && !contributors.enabled) {
            return this;
        }

        try {
            await Promise.all(
                [
                    authors.enabled && this.fillAuthors(),
                    contributors.enabled && this.fillContributors(),
                ].filter(Boolean),
            );

            this.base = await this.arc.getBase();
            this.available = true;
        } catch (error) {
            if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
                this.run.logger.warn(
                    'Arcadia VCS extension disabled: arc is not available in this environment.',
                );
                return this;
            }
            throw error;
        }

        return this;
    }

    needsMTimePaths() {
        return this.available && this.config.mtimes.enabled;
    }

    async prepareMTimes(paths?: ReadonlySet<NormalizedPath>) {
        if (!this.needsMTimePaths()) {
            return;
        }

        const history = await this.arc.getMTimes(paths);
        this.mtimeByPath = history.mtimes;
        this.mtimeKnownPaths = history.timedOut ? history.knownPaths : undefined;
        if (history.timedOut) {
            // A history timeout is recoverable even in strict builds.
            process.stderr.write(
                'Arc history timed out. Pages with unconfirmed modification times will omit the date.\n',
            );
        }
    }

    getData() {
        return {
            base: this.base,
            mtimes: this.mtimeByPath,
            ...(this.mtimeKnownPaths && {mtimeKnownPaths: [...this.mtimeKnownPaths]}),
            authors: this.authorByPath,
            contributors: this.contributorsByPath,
        };
    }

    setData(data: SyncData) {
        this.base = data.base ?? ('.' as NormalizedPath);
        this.mtimeByPath = data.mtimes;
        this.mtimeKnownPaths = data.mtimeKnownPaths && new Set(data.mtimeKnownPaths);
        this.authorByPath = data.authors;
        this.contributorsByPath = data.contributors;
    }

    async getBase() {
        return this.base;
    }

    @bounded
    async getUserByLogin(login: string): Promise<Contributor> {
        return {
            login,
            url: `https://staff.yandex-team.ru/${login}`,
            avatar: `https://center.yandex-team.ru/api/v1/user/${login}/avatar/60.jpg`,
            email: `${login}@yandex-team.ru`,
            name: '',
        };
    }

    @bounded
    async getAuthorByPath(path: RelativePath): Promise<Contributor | null> {
        const file = normalizePath(path);
        return this.authorByPath[normalizePath(file)] ?? null;
    }

    @bounded
    async getContributorsByPath(path: RelativePath, deps: RelativePath[]): Promise<Contributor[]> {
        const author = await this.getAuthorByPath(path);
        const result: Contributor[] = [];

        result.push(...(this.contributorsByPath[normalizePath(path)] || []));
        for (const dep of deps) {
            result.push(...(this.contributorsByPath[normalizePath(dep)] || []));
        }

        return uniqBy(result.filter(Boolean), ({login}) => login).filter(
            ({login}) => login !== author?.login,
        );
    }

    @bounded
    async getModifiedTimeByPath(path: RelativePath) {
        const file = normalizePath(path);
        return this.mtimeByPath[file] ?? null;
    }

    isMTimeKnown(path: RelativePath) {
        return this.mtimeKnownPaths?.has(normalizePath(path)) ?? true;
    }

    private async fillAuthors() {
        const authors = await this.arc.getAuthors();
        for (const [path, info] of Object.entries(authors)) {
            this.authorByPath[path as NormalizedPath] = await this.getUserByLogin(info.login);
        }
    }

    private async fillContributors() {
        const contributors = await this.arc.getContributors();
        for (const [path, infos] of Object.entries(contributors)) {
            const users = await Promise.all(infos.map(({login}) => this.getUserByLogin(login)));
            const prev = this.contributorsByPath[path as NormalizedPath] || [];
            this.contributorsByPath[path as NormalizedPath] = prev.concat(users);
        }
    }
}
