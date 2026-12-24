import type {Build, Run} from '~/commands/build';
import type {Command} from '~/core/config';
import type {VcsServiceConfig} from '~/core/vcs';
import type {VFile} from '~/core/utils';

import {uniq} from 'lodash';

import {defined, toggleable} from '~/core/config';
import {getHooks as getBaseHooks} from '~/core/program';
import {getHooks as getLeadingHooks} from '~/core/leading';
import {getHooks as getMarkdownHooks} from '~/core/markdown';
import {get} from '~/core/utils';

import {options} from './config';

export type ContributorsArgs = {
    vcsPath?: {enabled: boolean};
    mtimes?: {enabled: boolean};
    authors?: {enabled: boolean; ignore: string[]};
    contributors?: {enabled: boolean; ignore: string[]};
    ignoreAuthor?: string[];
};

export type ContributorsConfig = VcsServiceConfig;

export class Contributors {
    apply(program: Build) {
        getBaseHooks(program).Command.tap('Contributors', (command: Command) => {
            command.addOption(options.vcsPath);
            command.addOption(options.mtimes);
            command.addOption(options.authors);
            command.addOption(options.contributors);
            command.addOption(options.ignoreAuthor);
        });

        getBaseHooks(program).Config.tap('Contributors', (config, args) => {
            config.vcsPath = toggleable('vcsPath', args, config);
            config.mtimes = toggleable('mtimes', args, config);

            // Missing flags disable history lookup only. Explicit opt-outs also hide
            // credits supplied by front matter or a previous Markdown build.
            for (const field of ['authors', 'contributors'] as const) {
                const usePrepared = !(field in args) && !(field in config);
                config[field] = {...toggleable(field, args, config), usePrepared};
            }

            if (defined('ignoreAuthor', args)) {
                config.authors.ignore = args.ignoreAuthor as string[];
                config.contributors.ignore = args.ignoreAuthor as string[];
            }

            if (config.authors.ignore && !Array.isArray(config.authors.ignore)) {
                config.authors.ignore = [].concat(config.authors.ignore);
            }

            if (config.contributors.ignore && !Array.isArray(config.contributors.ignore)) {
                config.contributors.ignore = [].concat(config.contributors.ignore);
            }

            return config;
        });

        getBaseHooks<Run>(program).BeforeAnyRun.tap('Contributors', (run) => {
            const addMetadata = async <T extends string | object, P extends {path: NormalizedPath}>(
                vfile: VFile<T>,
                rawDeps: P[],
            ) => {
                const deps = uniq(rawDeps.map(get('path')));
                const meta = await run.vcs.metadata(vfile.path, deps);

                run.meta.add(vfile.path, meta);
                run.meta.addResources(vfile.path, meta);
            };

            getLeadingHooks(run.leading).Dump.tapPromise(
                {name: 'Contributors', stage: -1},
                async (vfile) => {
                    const rawDeps = await run.leading.deps(vfile.path);

                    await addMetadata(vfile, rawDeps);
                },
            );

            getMarkdownHooks(run.markdown).Dump.tapPromise(
                {name: 'Contributors', stage: -1},
                async (vfile) => {
                    const rawDeps = await run.markdown.deps(vfile.path);

                    await addMetadata(vfile, rawDeps);
                },
            );
        });
    }
}
