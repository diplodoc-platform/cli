import type {BuildConfig} from '../..';
import type {FullTap} from 'tapable';
import type {PageState} from '~/commands/build/services/entry';
import type {Toc} from '~/core/toc';

import {describe, expect, it, vi} from 'vitest';

import {Template} from '~/core/template';

import {Build} from '../..';
import {setupRun} from '../../__tests__';
import {getHooks} from '../../hooks';
import {getHooks as getEntryHooks} from '../../services/entry';
import {getHooks as getRedirectsHooks} from '../../services/redirects';
import {getHooks as getSearchHooks} from '../../services/search';

import {OutputHtml} from './index';

describe('OutputHtml feature', () => {
    describe('baseHref', () => {
        it('applies the configured base URL to every HTML template service', async () => {
            const build = new Build();
            const feature = new OutputHtml();
            feature.apply(build);

            const run = setupRun({
                baseHref: 'https://example.com/docs/',
            } as unknown as BuildConfig);

            const beforeRunHook = getHooks(build)
                .BeforeRun.for('html')
                .taps.find((tap: FullTap) => tap.name === 'Html')?.fn;
            await beforeRunHook?.(run);

            const templates = [
                {
                    template: new Template('en/page.html' as RelativePath, 'en'),
                    page: getEntryHooks(run.entry).Page,
                },
                {
                    template: new Template('index.html' as RelativePath, 'en'),
                    page: getRedirectsHooks(run.redirects).Page,
                },
                {
                    template: new Template('_search/en/index.html' as RelativePath, 'en'),
                    page: getSearchHooks(run.search).Page,
                },
            ];

            for (const {template, page} of templates) {
                await page.promise(template);
                expect(template.dump()).toContain('<base href="https://example.com/docs/" />');
            }
        });
    });

    describe('YFM012 filesize limit exceeded', () => {
        it('should log error when html file size exceeds limit', async () => {
            const build = new Build();
            const feature = new OutputHtml();
            feature.apply(build);

            const run = setupRun({
                content: {
                    maxHtmlSize: 100,
                },
            } as unknown as BuildConfig);

            const largeContent = 'a'.repeat(101);
            const entry = {
                data: {
                    content: {
                        data: {
                            toString: () => largeContent,
                        },
                    },
                },
                path: 'test.html',
                info: {},
            };

            const loggerLintSpy = vi.spyOn(run.logger, 'error');

            const buildHooks = getHooks(build);
            const beforeRunHook = buildHooks.BeforeRun.for('html').taps.find(
                (tap: FullTap) => tap.name === 'Html',
            )?.fn;
            if (beforeRunHook) {
                await beforeRunHook(run);
            }

            const entryHooks = getEntryHooks(run.entry);
            const sizeCheckHook = entryHooks.Dump.taps.find(
                (tap: FullTap) => tap.name === 'Html' && tap.stage === Infinity,
            );
            if (sizeCheckHook) {
                sizeCheckHook.fn(entry);
            }

            expect(loggerLintSpy).toHaveBeenCalledWith(
                'YFM012',
                expect.stringContaining('Filesize limit exceeded'),
            );
        });

        it('should not log error when html file size is within limit', async () => {
            const build = new Build();
            const feature = new OutputHtml();
            feature.apply(build);

            const run = setupRun({
                content: {
                    maxHtmlSize: 100,
                },
            } as unknown as BuildConfig);

            const smallContent = 'a'.repeat(99);
            const entry = {
                data: {
                    content: {
                        data: {
                            toString: () => smallContent,
                        },
                    },
                },
                path: 'test.html',
                info: {},
            };

            const loggerLintSpy = vi.spyOn(run.logger, 'error');

            const buildHooks = getHooks(build);
            const beforeRunHook = buildHooks.BeforeRun.for('html').taps.find(
                (tap: FullTap) => tap.name === 'Html',
            )?.fn;
            if (beforeRunHook) {
                await beforeRunHook(run);
            }

            const entryHooks = getEntryHooks(run.entry);
            const sizeCheckHook = entryHooks.Dump.taps.find(
                (tap: FullTap) => tap.name === 'Html' && tap.stage === Infinity,
            );
            if (sizeCheckHook) {
                sizeCheckHook.fn(entry);
            }

            expect(loggerLintSpy).not.toHaveBeenCalled();
        });
    });

    describe('_assets directory copying', () => {
        it('should copy _assets folder when it exists', async () => {
            const build = new Build();
            const feature = new OutputHtml();
            feature.apply(build);

            const run = setupRun({
                content: {
                    maxHtmlSize: 1000,
                    maxAssetSize: 1000,
                },
            } as unknown as BuildConfig);

            vi.spyOn(run.toc, 'entries', 'get').mockReturnValue([]);
            vi.spyOn(run.markdown, 'assets').mockResolvedValue([]);

            const existsSpy = vi.spyOn(run, 'exists').mockReturnValue(true);
            const copySpy = vi.spyOn(run, 'copy').mockResolvedValue([]);

            const buildHooks = getHooks(build);
            const afterRunHook = buildHooks.AfterRun.for('html').taps.find(
                (tap: FullTap) => tap.name === 'Html',
            )?.fn;

            if (afterRunHook) {
                await afterRunHook(run);
            }

            expect(existsSpy).toHaveBeenCalled();
            expect(copySpy).toHaveBeenCalled();
        });

        it('should skip copying _assets folder when it does not exist', async () => {
            const build = new Build();
            const feature = new OutputHtml();
            feature.apply(build);

            const run = setupRun({
                content: {
                    maxHtmlSize: 1000,
                    maxAssetSize: 1000,
                },
            } as unknown as BuildConfig);

            vi.spyOn(run.toc, 'entries', 'get').mockReturnValue([]);
            vi.spyOn(run.markdown, 'assets').mockResolvedValue([]);

            const existsSpy = vi.spyOn(run, 'exists').mockReturnValue(false);
            const copySpy = vi.spyOn(run, 'copy').mockResolvedValue([]);

            const buildHooks = getHooks(build);
            const afterRunHook = buildHooks.AfterRun.for('html').taps.find(
                (tap: FullTap) => tap.name === 'Html',
            )?.fn;

            if (afterRunHook) {
                await afterRunHook(run);
            }

            expect(existsSpy).toHaveBeenCalled();
            const assetsCallFound = copySpy.mock.calls.some((call) =>
                call[0]?.toString().includes('_assets'),
            );
            expect(assetsCallFound).toBe(false);
        });
    });

    describe('404 page', () => {
        it('should generate a 404 page from the default language toc', async () => {
            const build = new Build();
            const feature = new OutputHtml();
            feature.apply(build);

                        const run = setupRun({
                            lang: 'en',
                            langs: ['en'],
                        } as unknown as BuildConfig);

                        const toc = {path: 'en/toc.yaml'} as unknown as Toc;
            vi.spyOn(run.toc, 'tocs', 'get').mockReturnValue([toc]);

                        const stateSpy = vi.spyOn(run.entry, 'state');
            stateSpy.mockResolveValue({lang: 'en'} as unknown as PageState);
            const pageSpy = vi.spyOn(run.entry, 'page');
            pageSpy.mockResolveValue('<html>404</html>');
            const writeSpy = vi.spyOn(run, 'write');
            writeSpy.mockResolveValue(undefined);

                        const buildHooks = getHooks(build);
            const afterRunHook = buildHooks.AfterRun.for('html').taps.find(
                (tap: FullTap) => tap.name === 'Html.404',
            )?.fn;

                        expect(afterRunHook).toBeDefined();

                        await afterRunHook?.(run);

                        expect(stateSpy).toHaveBeenCalledWith(
                            '404.html',
                            expect.objectContaining({
                                leading: false,
                                title: 'Page not found',
                                html: expect.stringContaining('./en/index.html'),
                            }),
                        );
            expect(pageSpy).toHaveBeenCalledWith(
                expect.objectContaining({path: '404.html'}),
                expect.objectContaining({lang: 'en'}),
                expect.objectContaining({path: 'en/toc.yaml'}),
                undefined,
            );
            const template = pageSpy.mock.calls[0]?.[0];
            expect(template?.dump()).toContain('en/toc.js');
            expect(writeSpy).toHaveBeenCalledWith(
                expect.stringContaining('404.html'),
                '<html>404</html>',
                true,
            );
        });

                it('should skip the 404 page when the project has no toc', async () => {
                    const build = new Build();
                    const feature = new OutputHtml();
                    feature.apply(build);

                                const run = setupRun({
                                    lang: 'en',
                                    langs: ['en'],
                                } as unknown as BuildConfig);

                                vi.spyOn(run.toc, 'tocs', 'get').mockReturnValue([]);

                                const writeSpy = vi.spyOn(run, 'write');
                    writeSpy.mockResolveValue(undefined);

                                const buildHooks = getHooks(build);
                    const afterRunHook = buildHooks.AfterRun.for('html').taps.find(
                        (tap: FullTap) => tap.name === 'Html.404',
                    )?.fn;

                                expect(afterRunHook).toBeDefined();

                                await afterRunHook?.(run);

                                expect(writeSpy).not.toHaveBeenCalledWith(
                                    expect.stringContaining('404.html'),
                                    expect.anything(),
                                    expect.anything(),
                                );
                });
    });
})
;
