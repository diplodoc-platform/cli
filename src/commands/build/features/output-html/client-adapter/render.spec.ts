import type {EntryData, Run} from '~/commands/build';
import type {Toc} from '~/core/toc';
import type {PageState} from '../../../services/entry/types';

import {describe, expect, it, vi} from 'vitest';

import {Template} from '~/core/template';
import {Graph, VFile, normalizePath} from '~/core/utils';

import {createClientAdapter} from './render';

const client = vi.hoisted(() => ({
    render: vi.fn(async () => '<html>Rendered</html>'),
    supportsNavigation: vi.fn(),
    isStandardNavigation: vi.fn(),
}));

vi.mock('./runtime', () => ({loadRuntime: async () => client}));

function article() {
    const path = normalizePath('index.md');
    const template = new Template(path, 'ru');
    const prepareHead = vi.fn(async () => template);
    const run = {config: {}, output: 'output', exists: vi.fn(() => false)} as unknown as Run;
    const renderer = createClientAdapter(run);
    const data = {
        leading: false,
        headings: [],
        html: '<p>Article</p>',
        meta: {},
        title: '',
    } satisfies PageState['data'];
    const entry: EntryData = {
        type: 'md',
        path,
        content: new VFile(path, data.html),
        info: {...data, entryGraph: new Graph(), varsGraph: new Graph()},
        meta: {},
    };
    const state: PageState = {
        lang: 'ru',
        router: {pathname: path, base: './', depth: 0},
        langs: ['ru'],
        analytics: {},
        data,
        search: {enabled: true, provider: 'external'},
    };
    const toc: Toc = {id: 'book', path: normalizePath('toc.yaml'), items: []};
    const render = (pdfPage = false) =>
        renderer.render(entry, state, toc, normalizePath('index.html'), prepareHead, {pdfPage});

    return {entry, state, toc, render, prepareHead, template, run};
}

describe('static article integration', () => {
    it('rejects invalid search configuration before invoking any page hooks', async () => {
        const {render, prepareHead, run} = article();
        client.supportsNavigation.mockReturnValue(true);

        await expect(render()).rejects.toThrow('Invalid search configuration for index.md');

        expect(prepareHead).not.toHaveBeenCalled();
        expect(run.exists).not.toHaveBeenCalled();
    });

    it.each([true, false])(
        'skips unused search and navigation when requested by Client (pdfPage=%s)',
        async (pdfPage) => {
            const {render, toc} = article();
            toc.navigation = true;
            client.supportsNavigation.mockReturnValue(false);

            await expect(render(pdfPage)).resolves.toBe('<html>Rendered</html>');

            expect(client.supportsNavigation).toHaveBeenLastCalledWith({pdfPage});
            expect(client.isStandardNavigation).not.toHaveBeenCalled();
            expect(client.render).toHaveBeenLastCalledWith(
                expect.objectContaining({
                    document: expect.objectContaining({navigation: undefined, search: undefined}),
                }),
            );
        },
    );

    it('hands off approved resources and keeps the Algolia worker out of document scripts', async () => {
        const {entry, render, state, template} = article();
        const api = '_search/algolia.js';
        const script = '_bundle/page-constructor-extension.js';
        const meta = {script: [script], style: ['styles.css']};
        entry.info.meta = meta;
        entry.meta = meta;
        state.search = {
            enabled: true,
            provider: 'algolia',
            api,
            link: '_search/ru/',
            appId: 'DEMO',
            indexName: 'docs',
        };
        client.supportsNavigation.mockReturnValue(true);
        state.langs = ['ru', {lang: 'en', href: '/en/article'}];
        template.addScript(api, {position: 'state'});
        template.addScript('head.js', {position: 'leading'});
        template.addScript('init()', {inline: true, position: 'state'});
        template.addScript('end.js');

        await render();

        expect(client.render).toHaveBeenLastCalledWith(
            expect.objectContaining({
                document: expect.objectContaining({
                    langs: ['ru', {lang: 'en', href: '/en/article'}],
                    search: expect.objectContaining({worker: api}),
                    resources: {
                        styles: ['styles.css'],
                        pageConstructorScript: script,
                        scripts: [
                            {position: 'head', src: 'head.js', attrs: {}},
                            {position: 'beforeClient', text: 'init()', attrs: {}},
                            {position: 'afterClient', src: 'end.js', attrs: {}},
                        ],
                    },
                }),
            }),
        );
    });
});
