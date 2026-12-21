import type {BuildConfig} from '.';
import type {MockInstance} from 'vitest';
import type {ExtendedOption} from '~/core/config';
import type {Stats} from 'node:fs';

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {constants as fsConstants} from 'node:fs/promises';

import {normalizePath} from '~/core/utils';

import {combineProps, fileSizeConverter} from './config';
import {
    handler,
    runBuild as run,
    setupRun,
    testConfig as test,
    testBooleanFlag,
    testNestedBooleanFlag,
} from './__tests__';
import {Run} from './run';

import {Build} from '.';

describe('Build command', () => {
    describe('config', () => {
        it('should fail without required output prop', async () => {
            await expect(() => run('--input ./input')).rejects.toThrow(
                `error: required option '-o, --output <string>' not specified`,
            );
        });

        it('should handle required props in args', async () => {
            await run('--input ./input --output ./output');

            expect(handler).toBeCalled();
        });

        describe('input', () => {
            test('should be absolute', '--input ./input', {
                input: expect.stringMatching(/^(\/|[A-Z]:\\).*?(\/|\\)input$/),
            });
        });

        describe('output', () => {
            test('should be absolute', '--output ./output', {
                output: expect.stringMatching(/^(\/|[A-Z]:\\).*?(\/|\\)output$/),
            });
        });

        describe('metadata', () => {
            test('should handle default', '', {
                rawAddMeta: false,
                addSystemMeta: false,
                addResourcesMeta: true,
                addMetadataMeta: true,
            });

            test(
                'should handle config',
                '',
                {
                    rawAddMeta: true,
                    addResourcesMeta: false,
                    addMetadataMeta: false,
                },
                {
                    rawAddMeta: true,
                    addResourcesMeta: false,
                    addMetadataMeta: false,
                },
            );
        });

        describe('langs', () => {
            test('should handle default', '', {
                langs: ['ru'],
            });

            test('should handle arg', '--langs en', {
                langs: ['en'],
            });

            test('should handle shorthand arg', '--lang en', {
                langs: ['en'],
            });

            test('should handle multiple arg', '--lang en --lang ru', {
                langs: ['en', 'ru'],
            });

            test('should handle multiple different arg', '--lang en --langs ru', {
                langs: ['en', 'ru'],
            });

            test(
                'should handle config',
                '',
                {
                    langs: ['ru', 'en'],
                },
                {
                    langs: ['ru', 'en'],
                },
            );

            test(
                'should handle empty config',
                '',
                {
                    langs: [],
                },
                {
                    langs: ['ru'],
                },
            );

            test(
                'should fail on unlisted lang',
                '',
                {
                    // @ts-ignore
                    lang: 'fr',
                    langs: ['ru', 'en'],
                },
                new Error(`Configured default lang 'fr' is not listed in langs (ru, en)`),
            );
        });

        describe('lang', () => {
            test('should handle default', '', {
                lang: 'ru',
            });

            test(
                'should handle config',
                '',
                {
                    lang: 'en',
                },
                {
                    lang: 'en',
                },
            );

            test(
                'should handle first lang from langs',
                '',
                {
                    langs: ['en', 'ru'],
                },
                {
                    lang: 'en',
                },
            );
        });

        describe('outputFormat', () => {
            test('should handle default', '', {
                outputFormat: 'html',
            });

            test('should handle arg', '--output-format md', {
                outputFormat: 'md',
            });

            test('should handle shorthand arg', '-f md', {
                outputFormat: 'md',
            });

            test(
                'should handle config',
                '',
                {
                    outputFormat: 'md',
                },
                {
                    outputFormat: 'md',
                },
            );

            it('should fail on unknown format', async () => {
                await expect(() =>
                    run('--input ./input --output ./output --output-format other'),
                ).rejects.toThrow(
                    `error: option '-f, --output-format <value>' argument 'other' is invalid. Allowed choices are html, md.`,
                );
            });
        });

        describe('varsPreset', () => {
            test('should handle default', '', {
                varsPreset: 'default',
            });

            test('should handle arg', '--vars-preset public', {
                varsPreset: 'public',
            });

            test(
                'should handle config',
                '',
                {
                    varsPreset: 'public',
                },
                {
                    varsPreset: 'public',
                },
            );
        });

        describe('vars', () => {
            test('should handle default', '', {
                vars: {},
            });

            test('should handle arg', '--vars {"a":1}', {
                vars: {a: 1},
            });

            test('should handle shorthand arg', '-v {"a":1}', {
                vars: {a: 1},
            });

            test(
                'should handle config',
                '',
                {
                    vars: {a: 1},
                },
                {
                    vars: {a: 1},
                },
            );

            // TODO: should merge args ang config
            // test('should merge args ang config')
        });

        describe('ignoreStage', () => {
            test('should handle default', '', {
                ignoreStage: ['skip'],
            });

            test('should handle arg', '--ignore-stage preview', {
                ignoreStage: ['preview'],
            });

            test(
                'should handle config',
                '',
                {
                    ignoreStage: ['preview'],
                },
                {
                    ignoreStage: ['preview'],
                },
            );

            test(
                'should handle simplified config',
                '',
                {
                    // @ts-ignore
                    ignoreStage: 'preview',
                },
                {
                    ignoreStage: ['preview'],
                },
            );
        });

        describe('allow', () => {
            test('should handle default', '', {
                allow: [],
            });

            test(
                'should replace config with arg',
                '--allow ru',
                {
                    allow: ['en', 'draft'],
                },
                {
                    allow: ['ru/**'],
                },
            );

            test('should handle args', '--allow toc.yaml --allow presets.yaml', {
                allow: ['toc.yaml', 'presets.yaml'],
            });

            test(
                'should handle config',
                '',
                {
                    allow: ['draft', 'aa/*'],
                },
                {
                    allow: ['draft/**', 'aa/*/**'],
                },
            );
        });

        describe('ignore', () => {
            test('should handle default', '', {
                ignore: [],
            });

            test('should handle arg', '--ignore **/*.md', {
                ignore: ['**/*.md'],
            });

            test('should handle args', '--ignore **/*.md --ignore **/*.yaml', {
                ignore: ['**/*.md', '**/*.yaml'],
            });

            test(
                'should handle config',
                '',
                {
                    ignore: ['**/*.md'],
                },
                {
                    ignore: ['**/*.md'],
                },
            );

            // TODO: should merge args ang config
            // test('should merge args ang config')
        });

        describe('ignoreYaMake', () => {
            test('should handle default', '', {
                ignoreYaMake: false,
            });

            test('should handle arg', '--ignore-ya-make', {
                ignoreYaMake: true,
            });

            test(
                'should handle config',
                '',
                {
                    ignoreYaMake: true,
                },
                {
                    ignoreYaMake: true,
                },
            );

            test(
                'should prioritize CLI arg over config',
                '--ignore-ya-make',
                {
                    ignoreYaMake: false,
                },
                {
                    ignoreYaMake: true,
                },
            );
        });

        describe('strict', () => {
            test('should handle default', '', {
                strict: false,
            });

            test('should handle arg', '--strict', {
                strict: true,
            });

            // test('should handle arg', arg, {
            //     [name]: true,
            // });

            test(
                'should handle config enabled',
                '',
                {
                    strict: true,
                },
                {
                    strict: true,
                },
            );

            test(
                'should handle config disabled',
                '',
                {
                    strict: false,
                },
                {
                    strict: false,
                },
            );

            test(
                'should prioritize CLI arg over config',
                '--strict',
                {strict: false},
                {strict: true},
            );

            test(
                'should prioritize CLI no-strict over config',
                '--no-strict',
                {strict: true},
                {strict: false},
            );
        });

        describe('vcs', () => {
            test('should handle default', '', {
                vcs: {enabled: false},
                vcsPath: {enabled: true},
            });

            test('should handle arg', '--vcs', {
                vcs: {enabled: true},
            });

            test(
                'should handle simple config',
                '',
                {
                    // @ts-ignore
                    vcs: true,
                },
                {
                    vcs: {enabled: true},
                },
            );

            test(
                'should handle complex config 1',
                '',
                {
                    vcs: {enabled: true},
                },
                {
                    vcs: {enabled: true},
                },
            );

            test(
                'should handle complex config 1',
                '',
                {
                    vcs: {enabled: false},
                },
                {
                    vcs: {enabled: false},
                },
            );

            test('should handle arg', '--no-vcs-path', {
                vcsPath: {enabled: false},
            });

            test(
                'should handle vcsPath config',
                '',
                {
                    vcsPath: {enabled: false},
                },
                {
                    vcsPath: {enabled: false},
                },
            );
        });

        describe('vcsToken', () => {
            test('should handle default', '', {
                vcs: {enabled: false},
            });

            test('should handle arg', '--vcs-token A', {
                vcs: {
                    enabled: false,
                    token: 'A',
                },
            });

            test(
                'should throw if token passed to config',
                '',
                {
                    vcs: {
                        enabled: true,
                        token: 'A',
                    },
                },
                new Error('Do not store secret VCS token in config. Use args or env.'),
            );
        });

        describe('preprocess', () => {
            test('should handle default', '', {
                preprocess: {
                    hashIncludes: true,
                    mergeIncludes: true,
                    mergeAutotitles: true,
                    disableMetaMaxLineWidth: false,
                },
            });

            test('should handle arg hashIncludes', '--hash-includes', {
                preprocess: {
                    hashIncludes: true,
                },
            });

            test('should handle arg mergeIncludes', '--merge-includes', {
                preprocess: {
                    mergeIncludes: true,
                },
            });

            test('should handle arg mergeAutotitles', '--merge-autotitles', {
                preprocess: {
                    mergeAutotitles: true,
                },
            });

            test('should handle arg disableMetaMaxLineWidth', '--disable-meta-max-line-width', {
                preprocess: {
                    disableMetaMaxLineWidth: true,
                },
            });

            test(
                'should handle mergeAutotitles=false',
                '',
                {
                    preprocess: {
                        mergeAutotitles: false,
                    },
                },
                {
                    preprocess: {
                        mergeAutotitles: false,
                    },
                },
            );

            test(
                'should handle disableMetaMaxLineWidth=false',
                '',
                {
                    preprocess: {
                        disableMetaMaxLineWidth: false,
                    },
                },
                {
                    preprocess: {
                        disableMetaMaxLineWidth: false,
                    },
                },
            );

            test(
                'should handle mergeIncludes=true',
                '',
                {
                    preprocess: {
                        mergeIncludes: true,
                    },
                },
                {
                    preprocess: {
                        mergeIncludes: true,
                    },
                },
            );

            test(
                'should handle mergeIncludes=false',
                '',
                {
                    preprocess: {
                        mergeIncludes: false,
                    },
                },
                {
                    preprocess: {
                        mergeIncludes: false,
                    },
                },
            );
        });

        describe('pdf', () => {
            test('should handle default', '', {
                pdf: {
                    enabled: false,
                },
            });

            test('should enable pdf when flag is present', '--pdf', {
                pdf: {enabled: true},
            });
        });

        describe('--pdf-debug arg', () => {
            test('should handle default', '', {
                pdfDebug: false,
            });

            test('should enable pdfDebug when arg is present', '--pdf-debug', {
                pdfDebug: true,
            });
        });

        describe('disableCsp', () => {
            test('should handle config enabled', '', {disableCsp: true}, {disableCsp: true});

            test('should handle config disabled', '', {disableCsp: false}, {disableCsp: false});

            test('should enable disableCsp when arg is present', '--disable-csp', {
                disableCsp: true,
            });
        });

        describe('svgMaxEntityCount', () => {
            test('leaves the limit unset by default', '', {
                content: {svgMaxEntityCount: undefined},
            });
            test('accepts the flag', '--svg-max-entity-count 1024', {
                content: {svgMaxEntityCount: 1024},
            });
            test(
                'accepts config',
                '',
                {
                    content: {svgMaxEntityCount: 2048},
                },
                {
                    content: {svgMaxEntityCount: 2048},
                },
            );
            test(
                'gives the flag precedence over config',
                '--svg-max-entity-count 1024',
                {
                    content: {svgMaxEntityCount: 2048},
                },
                {
                    content: {svgMaxEntityCount: 1024},
                },
            );
            test(
                'rejects fractional config',
                '',
                {
                    content: {svgMaxEntityCount: 1.5},
                },
                new Error('svgMaxEntityCount must be a non-negative safe integer'),
            );
            test('preserves an explicit zero', '--svg-max-entity-count 0', {
                content: {svgMaxEntityCount: 0},
            });
            for (const value of ['-1', '1.5', 'Infinity', 'invalid', '9007199254740992']) {
                test(
                    `rejects ${value}`,
                    `--svg-max-entity-count ${value}`,
                    new Error('svgMaxEntityCount must be a non-negative safe integer'),
                );
            }
        });

        describe('maxInlineSvgSize', () => {
            test('should handle default', '', {
                content: {
                    maxInlineSvgSize: 2 * 1024 ** 2, // 2M in bytes
                },
            });

            test('should handle arg with K unit', '--max-inline-svg-size 128K', {
                content: {
                    maxInlineSvgSize: 128 * 1024, // 128K in bytes
                },
            });

            test('should handle arg with M unit', '--max-inline-svg-size 4M', {
                content: {
                    maxInlineSvgSize: 4 * 1024 ** 2, // 4M in bytes
                },
            });

            test(
                'should handle config with K unit',
                '',
                {
                    content: {
                        maxInlineSvgSize: 512 * 1024, // 512K in bytes
                    },
                },
                {
                    content: {
                        maxInlineSvgSize: 512 * 1024, // 512K in bytes
                    },
                },
            );

            test('should limit to max value when exceeding 16M', '--max-inline-svg-size 20M', {
                content: {
                    maxInlineSvgSize: 16 * 1024 ** 2, // Limited to 16M in bytes
                },
            });
        });

        describe('maxAssetSize', () => {
            test('should handle default', '', {
                content: {
                    maxAssetSize: 64 * 1024 ** 2, // 64M in bytes
                },
            });

            test('should handle arg with K unit', '--max-asset-size 128K', {
                content: {
                    maxAssetSize: 128 * 1024, // 128K in bytes
                },
            });

            test('should handle arg with M unit', '--max-asset-size 4M', {
                content: {
                    maxAssetSize: 4 * 1024 ** 2, // 4M in bytes
                },
            });

            test('should handle arg with zero value to disable', '--max-asset-size 0', {
                content: {
                    maxAssetSize: 64 * 1024 ** 2, // Should use default when 0 is specified
                },
            });

            test(
                'should handle config with K unit',
                '',
                {
                    content: {
                        maxAssetSize: 512 * 1024, // 512K in bytes
                    },
                },
                {
                    content: {
                        maxAssetSize: 512 * 1024, // 512K in bytes
                    },
                },
            );

            test(
                'should handle config with M unit',
                '',
                {
                    content: {
                        maxAssetSize: 32 * 1024 ** 2, // 32M in bytes
                    },
                },
                {
                    content: {
                        maxAssetSize: 32 * 1024 ** 2, // 32M in bytes
                    },
                },
            );
        });

        testBooleanFlag('addMapFile', '--add-map-file', false);
        testBooleanFlag('allowCustomResources', '--allow-custom-resources', false);
        testBooleanFlag('staticContent', '--static-content', false);
        testBooleanFlag('addSystemMeta', '--add-system-meta', false);
        testBooleanFlag('allowHtml', '--allow-html', true);
        testBooleanFlag('sanitizeHtml', '--sanitize-html', true);
        testBooleanFlag('addAlternateMeta', '--add-alternate-meta', true);
        test(
            'Should prioritize CLI no-add-alternate-meta over config',
            '--no-add-alternate-meta',
            {addAlternateMeta: true},
            {addAlternateMeta: false},
        );

        testNestedBooleanFlag('interfaceToc', '--interface-toc', true, ['interface', 'toc']);
        testNestedBooleanFlag('interfaceSearch', '--interface-search', true, [
            'interface',
            'search',
        ]);
        testNestedBooleanFlag('interfaceFeedback', '--interface-feedback', true, [
            'interface',
            'feedback',
        ]);

        test(
            'should preserve interface.markdownActions from config',
            '',
            {interface: {markdownActions: 'visible'}},
            {interface: {markdownActions: 'visible'}},
        );

        testBooleanFlag('originAsInput', '--origin-as-input', false);

        testBooleanFlag('buildStats', '--build-stats', false);

        testNestedBooleanFlag('aiMdCompanions', '--ai-md-companions', false, [
            'ai',
            'mdCompanions',
        ]);
        test(
            'should prioritize CLI no-ai-md-companions over config',
            '--no-ai-md-companions',
            {ai: {mdCompanions: true}},
            {ai: {mdCompanions: false}},
        );

        testBooleanFlag('copyOnWrite', '--copy-on-write', true);

        test(
            'should prioritize CLI no-copy-on-write over config',
            '--no-copy-on-write',
            {copyOnWrite: true},
            {copyOnWrite: false},
        );

        describe('workerMaxOldSpace', () => {
            test('should handle default', '', {
                workerMaxOldSpace: 0,
            });

            test('should handle arg', '--worker-max-old-space 512', {
                workerMaxOldSpace: 512,
            });

            test(
                'should handle config',
                '',
                {
                    workerMaxOldSpace: 1024,
                },
                {
                    workerMaxOldSpace: 1024,
                },
            );

            test(
                'should prioritize CLI arg over config',
                '--worker-max-old-space 256',
                {workerMaxOldSpace: 1024},
                {workerMaxOldSpace: 256},
            );
        });

        // test('should handle required props in config', '', {
        //     input: './input',
        //     output: './output',
        // }, {
        //     input: './input',
        //     output: './output',
        // });
    });

    describe('utilities', () => {
        describe('combineProps', () => {
            it('should combine properties from config and args correctly', () => {
                const config: Hash = {
                    output: './output' as AbsolutePath,
                    content: {
                        maxInlineSvgSize: 1024,
                    },
                };

                const args: Hash<ExtendedOption> = {
                    maxInlineSvgSize: {
                        defaultValue: 2048,
                        parseArg: (value: string, _previous: unknown) => Number(value),
                    } as ExtendedOption,
                };

                const result = combineProps(
                    config as BuildConfig,
                    'content',
                    ['maxInlineSvgSize'],
                    args,
                );

                expect(result).toEqual({
                    maxInlineSvgSize: 1024,
                });
            });

            it('should use arg value when config value is null', () => {
                const config: Hash = {
                    output: './output',
                    maxInlineSvgSize: 2048, // This is the arg value
                    content: {},
                };

                const args: Hash<ExtendedOption> = {
                    maxInlineSvgSize: {
                        defaultValue: 1024,
                        parseArg: (value: string, _previous: unknown) => Number(value),
                    } as ExtendedOption,
                };

                const result = combineProps(
                    config as BuildConfig,
                    'content',
                    ['maxInlineSvgSize'],
                    args,
                );

                expect(result).toEqual({
                    maxInlineSvgSize: 2048,
                });
            });

            it('should parse arg value when parseArg function is provided', () => {
                const config: Hash = {
                    output: './output',
                    content: {
                        maxInlineSvgSize: '4096',
                    },
                };

                const args: Hash<ExtendedOption> = {
                    maxInlineSvgSize: {
                        defaultValue: 2048,
                        parseArg: (value: string, _previous: unknown) => parseInt(value, 10),
                    } as ExtendedOption,
                };

                const result = combineProps(
                    config as BuildConfig,
                    'content',
                    ['maxInlineSvgSize'],
                    args,
                );

                expect(result).toEqual({
                    maxInlineSvgSize: 4096,
                });
            });

            it('should handle empty props array', () => {
                const config: Hash = {
                    output: './output',
                    content: {
                        maxInlineSvgSize: 1024,
                    },
                };

                const args: Hash<ExtendedOption> = {};

                const result = combineProps(config as BuildConfig, 'content', [], args);

                expect(result).toEqual({});
            });

            it('should handle missing properties gracefully', () => {
                const config: Hash = {
                    output: './output',
                    content: {},
                };

                const args: Hash<ExtendedOption> = {};

                const result = combineProps(
                    config as BuildConfig,
                    'content',
                    ['maxInlineSvgSize'],
                    args,
                );

                expect(result).toEqual({});
            });
        });

        describe('fileSizeConverter', () => {
            it('should convert bytes without unit', () => {
                const converter = fileSizeConverter({max: '16M'});
                const result = converter('1024', '2048');

                expect(result).toBe(1024);
            });

            it('should convert kilobytes with K unit', () => {
                const converter = fileSizeConverter({max: '16M'});
                const result = converter('512K', '2M');

                expect(result).toBe(524288); // 512 * 1024
            });

            it('should convert megabytes with M unit', () => {
                const converter = fileSizeConverter({max: '16M'});
                const result = converter('3M', '2M');

                expect(result).toBe(3145728); // 3 * 1024 * 1024
            });

            it('should handle lowercase units', () => {
                const converter = fileSizeConverter({max: '16M'});
                const result = converter('2m', '1M');

                expect(result).toBe(2097152); // 2 * 1024 * 1024
            });

            it('should handle lowercase kilobytes', () => {
                const converter = fileSizeConverter({max: '16M'});
                const result = converter('256k', '1M');

                expect(result).toBe(262144); // 256 * 1024
            });

            it('should use default value when input is empty', () => {
                const converter = fileSizeConverter({max: '16M'});
                const result = converter('', '4M');

                expect(result).toBe(4194304); // 4 * 1024 * 1024
            });

            it('should return number as is when input is already a number', () => {
                const converter = fileSizeConverter({});
                const result = converter(1024 as unknown as string, '2M');

                expect(result).toBe(1024);
            });

            it('should limit to max value when specified', () => {
                const converter = fileSizeConverter({max: '16M'});
                const result = converter('20M', '2M');

                expect(result).toBe(16777216); // 16 * 1024 * 1024
            });

            it('should return 0 value', () => {
                const converter = fileSizeConverter({max: '16M'});
                const result = converter(0 as unknown as string, '4M');

                expect(result).toBe(0); // 0
            });

            it('should use default value when disableIfZero is true and input is "0"', () => {
                const converter = fileSizeConverter({disableIfZero: true});
                const result = converter('0', '4M');

                expect(result).toBe(4194304); // 4 * 1024 * 1024 (default value)
            });

            it('should return 0 when disableIfZero is false and input is "0"', () => {
                const converter = fileSizeConverter({disableIfZero: false});
                const result = converter('0', '4M');

                expect(result).toBe(0); // 0
            });

            it('should return 0 when disableIfZero is not specified and input is "0"', () => {
                const converter = fileSizeConverter({});
                const result = converter('0', '4M');

                expect(result).toBe(0); // 0
            });

            it('should throw error for unknown unit type', () => {
                const converter = fileSizeConverter({});

                expect(() => converter('5G', '2M')).toThrow(
                    'Unknown unit type at config: G. Allowed: K, M, k, m or without unit',
                );
            });
        });
    });

    describe('originAsInput integration', () => {
        describe('with mocked file system', () => {
            let realpathSyncSpy: MockInstance;

            beforeEach(() => {
                // Mock realpathSync to properly resolve paths instead of relying on error behavior
                realpathSyncSpy = vi
                    .spyOn(Run.prototype, 'realpathSync')
                    .mockImplementation((path: AbsolutePath) => {
                        // Simulate proper path resolution for existing paths
                        if (path === '/test/input' || path === '/test/output') {
                            return path as AbsolutePath;
                        }
                        // For temp paths, resolve them relative to output
                        if (path.includes('.tmp_input')) {
                            return '/test/output/.tmp_input' as AbsolutePath;
                        }
                        return path as AbsolutePath;
                    });
            });

            afterEach(() => {
                realpathSyncSpy.mockRestore();
            });

            it('should use original input directory when originAsInput is true', async () => {
                const config = {
                    input: '/test/input',
                    output: '/test/output',
                    originAsInput: true,
                } as BuildConfig;

                const run = new Run(config);

                expect(run.originalInput).toBe('/test/input');
                expect(run.input).toBe('/test/input'); // Should use original input directly
                expect(realpathSyncSpy).toHaveBeenCalledWith('/test/input');
                expect(realpathSyncSpy).toHaveBeenCalledWith('/test/output');
            });

            it('should use temporary input directory when originAsInput is false', async () => {
                const config = {
                    input: '/test/input',
                    output: '/test/output',
                    originAsInput: false,
                } as BuildConfig;

                const run = new Run(config);

                expect(run.originalInput).toBe('/test/input');
                // Should use temp directory in output - use platform-agnostic assertion
                expect(run.input).toMatch(/[\\/]test[\\/]output[\\/]\.tmp_input$/);
                expect(run.input).not.toBe(run.originalInput);
                expect(realpathSyncSpy).toHaveBeenCalledWith('/test/input');
                expect(realpathSyncSpy).toHaveBeenCalledWith('/test/output');
            });

            it('should use temporary input directory by default', async () => {
                const config = {
                    input: '/test/input',
                    output: '/test/output',
                    // originAsInput not specified, should default to false
                } as BuildConfig;

                const run = new Run(config);

                expect(run.originalInput).toBe('/test/input');
                // Should use temp directory by default - use platform-agnostic assertion
                expect(run.input).toMatch(/[\\/]test[\\/]output[\\/]\.tmp_input$/);
                expect(run.input).not.toBe(run.originalInput);
                expect(realpathSyncSpy).toHaveBeenCalledWith('/test/input');
                expect(realpathSyncSpy).toHaveBeenCalledWith('/test/output');
            });

            it('should correctly handle path resolution with originAsInput=true', async () => {
                const config = {
                    input: '/test/input',
                    output: '/test/output',
                    originAsInput: true,
                } as BuildConfig;

                const run = new Run(config);

                // Verify that input and originalInput are the same when originAsInput is true
                expect(run.input).toBe(run.originalInput);
                expect(run.input).toBe('/test/input');
                expect(realpathSyncSpy).toHaveBeenCalledWith('/test/input');
                expect(realpathSyncSpy).toHaveBeenCalledWith('/test/output');
            });

            it('should correctly handle path resolution with originAsInput=false', async () => {
                const config = {
                    input: '/test/input',
                    output: '/test/output',
                    originAsInput: false,
                } as BuildConfig;

                const run = new Run(config);

                // Verify that input is different from originalInput when originAsInput is false
                expect(run.input).not.toBe(run.originalInput);
                // Use platform-agnostic assertion for temp input path
                expect(run.input).toMatch(/[\\/]test[\\/]output[\\/]\.tmp_input$/);
                expect(run.originalInput).toBe('/test/input');
                expect(realpathSyncSpy).toHaveBeenCalledWith('/test/input');
                expect(realpathSyncSpy).toHaveBeenCalledWith('/test/output');
            });
        });

        describe('with createTestRun factory', () => {
            function createTestRun(config: BuildConfig): Run {
                const run = new Run(config);

                // Mock realpathSync to simulate proper file system behavior
                vi.spyOn(run, 'realpathSync').mockImplementation((path: AbsolutePath) => {
                    // Simulate proper path resolution for existing paths
                    if (path === '/test/input' || path === '/test/output') {
                        return path as AbsolutePath;
                    }
                    // For temp paths, resolve them relative to output
                    if (path.includes('.tmp_input')) {
                        return '/test/output/.tmp_input' as AbsolutePath;
                    }
                    return path as AbsolutePath;
                });

                return run;
            }

            it('should use original input directory when originAsInput is true', async () => {
                const config = {
                    input: '/test/input',
                    output: '/test/output',
                    originAsInput: true,
                } as BuildConfig;

                const run = createTestRun(config);

                expect(run.originalInput).toBe('/test/input');
                expect(run.input).toBe('/test/input'); // Should use original input directly
            });

            it('should use temporary input directory when originAsInput is false', async () => {
                const config = {
                    input: '/test/input',
                    output: '/test/output',
                    originAsInput: false,
                } as BuildConfig;

                const run = createTestRun(config);

                expect(run.originalInput).toBe('/test/input');
                // Should use temp directory in output - use platform-agnostic assertion
                expect(run.input).toMatch(/[\\/]test[\\/]output[\\/]\.tmp_input$/);
                expect(run.input).not.toBe(run.originalInput);
            });
        });

        describe('copyOnWrite integration', () => {
            it('should use COPYFILE_FICLONE flag when copyOnWrite is true', async () => {
                const config = {
                    input: '/test/input',
                    output: '/test/output',
                    copyOnWrite: true,
                } as BuildConfig;

                const run = new Run(config);

                // Mock the file system operations
                const statSpy = vi
                    .spyOn(run.fs, 'stat')
                    .mockResolvedValue({isFile: () => true} as Stats);
                const mkdirSpy = vi.spyOn(run.fs, 'mkdir').mockResolvedValue(undefined);
                const copyFileSpy = vi.spyOn(run.fs, 'copyFile').mockResolvedValue();

                await run.copy('/test/input/file.md', '/test/output/file.md');

                // Verify that COPYFILE_FICLONE flag was used
                expect(copyFileSpy).toHaveBeenCalledWith(
                    '/test/input/file.md',
                    '/test/output/file.md',
                    fsConstants.COPYFILE_FICLONE,
                );

                statSpy.mockRestore();
                mkdirSpy.mockRestore();
                copyFileSpy.mockRestore();
            });

            it('should not use COPYFILE_FICLONE flag when copyOnWrite is false', async () => {
                const config = {
                    input: '/test/input',
                    output: '/test/output',
                    copyOnWrite: false,
                } as BuildConfig;

                const run = new Run(config);

                // Mock the file system operations
                const statSpy = vi
                    .spyOn(run.fs, 'stat')
                    .mockResolvedValue({isFile: () => true} as Stats);
                const mkdirSpy = vi.spyOn(run.fs, 'mkdir').mockResolvedValue(undefined);
                const copyFileSpy = vi.spyOn(run.fs, 'copyFile').mockResolvedValue();

                await run.copy('/test/input/file.md', '/test/output/file.md');

                // Verify that no flags were used (0)
                expect(copyFileSpy).toHaveBeenCalledWith(
                    '/test/input/file.md',
                    '/test/output/file.md',
                    0,
                );

                statSpy.mockRestore();
                mkdirSpy.mockRestore();
                copyFileSpy.mockRestore();
            });

            it('should default to copyOnWrite=false when not specified in config object', async () => {
                const config = {
                    input: '/test/input',
                    output: '/test/output',
                    // copyOnWrite not specified, will be undefined
                } as BuildConfig;

                const run = new Run(config);

                // Mock the file system operations
                const statSpy = vi
                    .spyOn(run.fs, 'stat')
                    .mockResolvedValue({isFile: () => true} as Stats);
                const mkdirSpy = vi.spyOn(run.fs, 'mkdir').mockResolvedValue(undefined);
                const copyFileSpy = vi.spyOn(run.fs, 'copyFile').mockResolvedValue();

                await run.copy('/test/input/file.md', '/test/output/file.md');

                // When copyOnWrite is undefined in config object, it defaults to false (0)
                // because the default value is only applied during CLI argument parsing
                expect(copyFileSpy).toHaveBeenCalledWith(
                    '/test/input/file.md',
                    '/test/output/file.md',
                    0,
                );

                statSpy.mockRestore();
                mkdirSpy.mockRestore();
                copyFileSpy.mockRestore();
            });
        });
    });

    // describe('apply', () => {});
    describe('process', () => {
        it('retries entry metadata before rendering after the first transfer fails', async () => {
            const run = setupRun({rawAddMeta: true});
            const build = new Build();
            Object.assign(build, {run});
            const file = normalizePath('page.md');

            vi.spyOn(run.meta, 'add').mockImplementationOnce(() => {
                throw new Error('Metadata transfer failed');
            });
            const deps = vi.spyOn(run.markdown, 'deps').mockResolvedValue([]);
            const dump = vi.spyOn(run.entry, 'dump').mockImplementation(async () => {
                expect(run.meta.get(file).noIndex).toBe(true);
                return {
                    path: file,
                    info: {},
                    toString: () => '# Page',
                } as Awaited<ReturnType<Run['entry']['dump']>>;
            });
            run.write.mockResolvedValue(undefined);

            await expect(
                build.collectMTimePaths(file, {noIndex: true}, 0),
            ).resolves.toBeUndefined();
            expect(deps).not.toHaveBeenCalled();
            await build.process(file, {noIndex: true}, 0);

            expect(dump).toHaveBeenCalledExactlyOnceWith(file);
        });

        it('uses parsed leading-page metadata after preparing its modification time', async () => {
            const run = setupRun({rawAddMeta: true});
            const build = new Build();
            Object.assign(build, {run});
            const file = normalizePath('index.yaml');
            const include = normalizePath('_includes/intro.md');
            const sourcePath = normalizePath('published/index.yaml');
            const includeSourcePath = normalizePath('shared/intro.md');
            const incomingMeta = {title: 'TOC title'};

            vi.spyOn(run.leading, 'load').mockImplementation(async () => {
                run.meta.add(file, {title: 'Page title', vcsPath: sourcePath}, true);
                run.meta.add(include, {vcsPath: includeSourcePath}, true);
                return {title: 'Page title'};
            });
            vi.spyOn(run.leading, 'deps').mockResolvedValue([{path: include}, {path: include}]);
            vi.spyOn(run.entry, 'dump').mockResolvedValue({
                path: file,
                info: {},
                toString: () => 'title: Page title',
            } as Awaited<ReturnType<Run['entry']['dump']>>);
            vi.mocked(run.write).mockResolvedValue(undefined);

            await expect(build.collectMTimePaths(file, incomingMeta, 0)).resolves.toEqual([
                sourcePath,
                includeSourcePath,
            ]);
            await build.process(file, incomingMeta, 0);

            expect(run.meta.get(file)).toMatchObject({title: 'Page title', vcsPath: sourcePath});
        });

        it('preserves cached page resources when receiving main-thread metadata', async () => {
            const run = setupRun({addResourcesMeta: true});
            const build = new Build();
            Object.assign(build, {run});
            const file = normalizePath('page.md');
            const resources = {
                style: ['custom.css'],
                csp: [{'frame-src': ['https://example.com']}],
            };
            run.meta.addResources(file, resources);
            const incomingMeta = {...run.meta.snapshot(file), title: 'Page'};
            run.meta.addResources(file, {style: ['cached.css']});

            vi.spyOn(run.entry, 'dump').mockResolvedValue({
                path: file,
                info: {},
                toString: () => '# Page',
            } as Awaited<ReturnType<Run['entry']['dump']>>);
            vi.mocked(run.write).mockResolvedValue(undefined);

            await build.process(file, incomingMeta);

            expect(run.meta.snapshot(file)).toMatchObject({
                title: 'Page',
                ...resources,
                style: ['custom.css', 'cached.css'],
            });
        });
    });
});
