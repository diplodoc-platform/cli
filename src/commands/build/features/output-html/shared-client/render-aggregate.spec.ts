import type {Run} from '~/commands/build';
import type {Toc} from '~/core/toc';
import type {MarkdownData, PageData, PageState} from '../../../services/entry';

import {describe, expect, it, vi} from 'vitest';

import {normalizePath} from '~/core/utils';
import {Template} from '~/core/template';

import {EntryService, getHooks as getEntryHooks} from '../../../services/entry';

import {getSharedClientRenderer} from './render';
import {renderAggregate} from './render-aggregate';

describe('Aggregate documents', () => {
    it.each([{singlePage: true}, {pdfPage: true}] as const)(
        'renders a prepared document once with its own template and asset manifest (%o)',
        async (options) => {
            const pdf = 'pdfPage' in options;
            const path = normalizePath(pdf ? 'ru/pdf-page.html' : 'ru/single-page.html');
            const toc = {items: []} as unknown as Toc;
            const template = new Template(path, 'ru');
            const data = {
                html: '<p>Prepared document</p>',
                title: 'Book',
                leading: false,
                headings: [],
                meta: {},
            } as PageData<MarkdownData>;
            const state = {data: {...data}} as PageState;
            const run = {config: {}, vars: {relations: {}}} as Run;
            Object.assign(run, {entry: new EntryService(run)});

            const renderer = getSharedClientRenderer(run);
            const pageHook = vi.fn();
            getEntryHooks(run.entry).Page.tap('Test', pageHook);
            const head = vi.spyOn(run.entry, 'prepareHead').mockImplementation(() => undefined);
            const stylesheets = vi
                .spyOn(renderer, 'articleStylesheets')
                .mockResolvedValue(['_bundle/new-client/main.css']);
            const render = vi
                .spyOn(renderer, 'render')
                .mockImplementation(async (entry, _state, _toc, _path, prepareHead) => {
                    expect(entry.content.toString()).toBe(data.html);
                    expect(await prepareHead()).toBe(template);
                    return '<html>Rendered</html>';
                });

            await expect(
                renderAggregate(run, path, data, state, toc, template, options),
            ).resolves.toBe('<html>Rendered</html>');

            expect(render).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({path, type: 'md'}),
                state,
                toc,
                path,
                expect.any(Function),
                options,
            );
            expect(head).toHaveBeenCalledExactlyOnceWith(template, state, toc);
            expect(pageHook).toHaveBeenCalledOnce();
            expect(stylesheets).toHaveBeenCalledTimes(pdf ? 1 : 0);
            expect(state.data.cssLink).toEqual(pdf ? ['_bundle/new-client/main.css'] : undefined);
        },
    );
});
