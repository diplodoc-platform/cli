import type {BuildConfig, BuildRawConfig} from '..';
import type {Mock, MockInstance} from 'vitest';

import {join} from 'node:path';
import {merge} from 'lodash';
import {describe, expect, it, vi} from 'vitest';
import {when} from 'vitest-when';

import {parse} from '~/commands';
import {getHooks as getBaseHooks} from '~/core/program';
import {withConfigUtils} from '~/core/config';
import {normalizePath} from '~/core/utils';

import {handler as originalHandler} from '../handler';
import {Run} from '../run';
import {Build} from '..';

export const handler = originalHandler as Mock;

// eslint-disable-next-line no-var
var resolveConfig: Mock;

vi.mock('../handler');
vi.mock(import('../features/output-html/shared-client/runtime'), async (importOriginal) => ({
    ...(await importOriginal()),
    async loadRuntime() {
        // Only HTML tests need the real SSR entry. Use source modules without a CLI build.
        const renderer = await import('../features/output-html/shared-client/server');
        const {createCliManifest} = await import('../features/output-html/shared-client/assets');
        const manifest = createCliManifest({
            browser: {
                file: 'shared-client-browser.js',
                isEntry: true,
                css: ['shared-client-main.css'],
            },
        });

        return {
            ...renderer,
            manifests: {article: manifest, leading: manifest, constructor: manifest},
        };
    },
}));
vi.mock('~/extensions/local-search', () => ({
    Extension: function () {
        return {apply() {}};
    },
}));
vi.mock('~/core/config', async (importOriginal) => {
    resolveConfig = vi.fn((_path, {defaults, fallback}) => {
        return defaults || fallback;
    });

    return {
        ...((await importOriginal()) as {}),
        resolveConfig,
    };
});

const Mocked = Symbol('Mocked');

export type RunSpy = Run & {
    glob: MockInstance<Run['glob']>;
    copy: MockInstance<Run['copy']>;
    read: MockInstance<Run['read']>;
    write: MockInstance<Run['write']>;
    [Mocked]: boolean;
};

export function setupRun(config: DeepPartial<BuildConfig>, run?: Run): RunSpy {
    run =
        run ||
        new Run({
            input: '/dev/null/input',
            output: '/dev/null/output',
            template: {enabled: false, features: {}, scopes: {code: false}},
            ...config,
        } as BuildConfig);

    const stringify = (arg: unknown) => {
        if (typeof arg === 'object' && arg) {
            return JSON.stringify(arg);
        }

        return String(arg);
    };

    const impl =
        (method: string) =>
        (...args: unknown[]) => {
            throw new Error(
                `Method ${method} with args\n${args.map(stringify).join('\n')} not implemented.`,
            );
        };

    for (const method of ['glob', 'copy', 'read', 'write', 'remove', 'exists'] as string[]) {
        // @ts-ignore
        vi.spyOn(run, method).mockImplementation(impl(method));
    }

    for (const method of ['proc', 'info', 'warn', 'error', 'deprecation'] as string[]) {
        // @ts-ignore
        vi.spyOn(run.logger, method).mockImplementation(() => {});
    }

    (run as RunSpy)[Mocked] = true;

    return run as RunSpy;
}

export function run(build: Build) {
    // @ts-ignore
    return build.run;
}

type BuildState = {
    globs?: Hash<NormalizedPath[]>;
    files?: Hash<string>;
};
export function setupBuild(state?: BuildState): Build {
    const build = new Build();

    getBaseHooks(build).BeforeAnyRun.tap({stage: -1, name: 'Tests'}, (run) => {
        if (!(run as RunSpy)[Mocked]) {
            setupRun({}, run as Run);
        }

        when(run.exists).calledWith(expect.anything()).thenReturn(false);
        when(run.copy).calledWith(expect.anything(), expect.anything()).thenResolve();
        when(run.copy)
            .calledWith(expect.anything(), expect.anything(), expect.anything())
            .thenResolve();
        when(run.write).calledWith(expect.anything(), expect.anything()).thenResolve();
        when(run.write)
            .calledWith(expect.anything(), expect.anything(), expect.anything())
            .thenResolve();
        when(run.remove).calledWith(expect.anything()).thenResolve();
        when(run.glob).calledWith('shared-client-*', expect.anything()).thenResolve([]);
        when(run.glob).calledWith('**/toc.yaml', expect.anything()).thenResolve([]);
        when(run.glob).calledWith('**/presets.yaml', expect.anything()).thenResolve([]);

        if (state && state.globs) {
            for (const [pattern, files] of Object.entries(state.globs)) {
                when(run.glob).calledWith(pattern, expect.anything()).thenResolve(files);
            }
        }

        if (state && state.files) {
            for (const [file, content] of Object.entries(state.files)) {
                when(run.read)
                    .calledWith(normalizePath(join(run.input, file)) as AbsolutePath)
                    .thenResolve(content);
            }
        }
    });

    return build;
}

export async function runBuild(argv: string, build?: Build) {
    build = build || setupBuild();

    const rawArgs = ['node', 'index'].concat(argv.split(' '));
    const args = parse(rawArgs, 'build');

    // Apply modules by calling init
    await build.init(args);
    await build.parse(rawArgs);

    if (build.report.code > 0) {
        throw new Error('Build exit with error');
    }
}

export function testConfig(name: string, args: string, result: DeepPartial<BuildConfig>): void;
export function testConfig(name: string, args: string, error: Error): void;
export function testConfig(
    name: string,
    args: string,
    config: DeepPartial<BuildRawConfig>,
    result: DeepPartial<BuildConfig>,
): void;
export function testConfig(
    name: string,
    args: string,
    config: DeepPartial<BuildRawConfig>,
    error: Error,
): void;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function testConfig(name: string, args: string, config: any, result?: any): void {
    it(name, async () => {
        if (!result) {
            result = config;
            config = {};
        }

        resolveConfig.mockImplementation((path, {defaults}) => {
            if (path.endsWith('.yfmlint')) {
                return withConfigUtils(path, {});
            }

            if (path.endsWith('redirects.yaml')) {
                return withConfigUtils(null, {});
            }

            return withConfigUtils(path, merge({}, defaults, config));
        });

        handler.mockImplementation((run: Run) => {
            expect(run.config).toMatchObject(result as Partial<BuildRawConfig>);
        });

        if (result instanceof Error) {
            await expect(() =>
                runBuild('--input ./input --output ./output ' + args),
            ).rejects.toThrow(expect.objectContaining(result));
        } else {
            await runBuild('--input ./input --output ./output ' + args);

            expect(handler).toBeCalled();
        }
    });
}

export function testNestedBooleanFlag(
    name: string,
    arg: string,
    defaults: boolean,
    configPath: string[],
) {
    describe(name, () => {
        const createConfig = (value: boolean) => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const config: any = {};
            let current = config;

            for (let i = 0; i < configPath.length - 1; i++) {
                current[configPath[i]] = {};
                current = current[configPath[i]];
            }

            current[configPath[configPath.length - 1]] = value;
            return config;
        };

        testConfig('should handle default', '', createConfig(defaults));

        testConfig('should handle arg', arg, createConfig(defaults), createConfig(true));
    });
}

export function testBooleanFlag(name: string, arg: string, defaults: boolean) {
    describe(name, () => {
        testConfig('should handle default', '', {
            [name]: defaults,
        });

        testConfig('should handle arg', arg, {
            [name]: true,
        });

        testConfig(
            'should handle config enabled',
            '',
            {
                [name]: true,
            },
            {
                [name]: true,
            },
        );

        testConfig(
            'should handle config disabled',
            '',
            {
                [name]: false,
            },
            {
                [name]: false,
            },
        );
    });
}
