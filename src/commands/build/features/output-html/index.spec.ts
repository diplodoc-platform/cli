import type {Toc} from '~/core/toc';
import type {BuildConfig} from '../..';
import type {FullTap} from 'tapable';

import {describe, expect, it, vi} from 'vitest';

import {Template} from '~/core/template';
import {VFile} from '~/core/utils';

import {Build} from '../..';
import {setupRun} from '../../__tests__';
import {getHooks} from '../../hooks';
import {getHooks as getEntryHooks} from '../../services/entry';
import {getHooks as getRedirectsHooks} from '../../services/redirects';
import {getHooks as getSearchHooks} from '../../services/search';

import * as sharedClient from './shared-client/render';

import {OutputHtml} from './index';

describe('OutputHtml feature', () => {
    it.each(['shared', 'failed'])(
        'selects one HTML renderer and never reruns page hooks (%s)',
        async (mode) => {
            const run = setupRun({});
            const renderer = sharedClient.createSharedClientRenderer(run);
            const factory = vi
                .spyOn(sharedClient, 'getSharedClientRenderer')
                .mockReturnValue(renderer);
            const prepare = vi.spyOn(run.entry, 'prepareHead').mockImplementation(() => {});
            const onPage = vi.fn();
            const toc = {id: 'root', path: 'toc.yaml' as NormalizedPath, items: []};
            vi.spyOn(run.toc, 'for').mockReturnValue(toc);
            vi.spyOn(run.toc, 'dump').mockResolvedValue(
                new VFile<Toc>(toc.path, toc, JSON.stringify),
            );
            vi.spyOn(run.entry, 'state').mockResolvedValue({
                lang: 'en',
                data: {title: 'Guide', meta: {}},
            } as Awaited<ReturnType<typeof run.entry.state>>);
            vi.spyOn(renderer, 'render').mockImplementation(
                async (_entry, _state, _toc, _path, head) => {
                    await head();
                    if (mode === 'failed') throw new Error('SDK failed');
                    return 'shared';
                },
            );

            const build = new Build();
            new OutputHtml().apply(build);
            try {
                await getHooks(build)
                    .BeforeRun.for('html')
                    .taps.find((tap) => tap.name === 'Html')
                    ?.fn(run);
            } finally {
                factory.mockRestore();
            }

            const hooks = getEntryHooks(run.entry);
            hooks.Page.tap('Count', onPage);
            const dump = hooks.Dump.taps.find(
                (tap) => tap.name === 'Html' && tap.stage !== Infinity,
            );
            if (!dump) throw new Error('Missing HTML output hook');
            const format = vi.fn();
            const result = dump.fn({
                path: 'index.md',
                info: {},
                format,
                data: {type: 'md', content: '<p>Guide</p>', info: {title: 'Guide'}, meta: {}},
            });

            if (mode === 'failed') {
                await expect(result).rejects.toThrow('SDK failed');
                expect(format).not.toHaveBeenCalled();
            } else {
                await result;
                expect(format).toHaveBeenCalledOnce();
                expect(format.mock.calls[0][0]()).toBe('shared');
            }
            expect(prepare).toHaveBeenCalledOnce();
            expect(onPage).toHaveBeenCalledOnce();
        },
    );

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
});
