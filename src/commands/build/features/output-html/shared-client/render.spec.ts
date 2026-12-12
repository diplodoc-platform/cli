import type {EntryData, Run} from '~/commands/build';
import type {Toc} from '~/core/toc';
import type {PageState} from '../../../services/entry/types';

import {join} from 'node:path';
import {describe, expect, it, vi} from 'vitest';

import {ASSETS_FOLDER} from '~/constants';

import {currentFragmentHref} from './browser-fragment-links';
import {createSharedClientRenderer} from './render';

describe('static article integration', () => {
    it.each([
        {config: {staticContent: true}},
        {config: {singlePage: true}},
        {config: {watch: true}},
        {config: {skipHtmlExtension: true}},
        {config: {neuroExpert: {projectId: 'project'}}},
        {config: {allowCustomResources: true, resources: {script: ['custom.js']}}},
        {state: {analytics: {counters: [123]}}},
        {state: {feedback: {url: '/feedback'}}},
        {state: {search: {enabled: true, provider: 'external'}}},
        {toc: {navigation: {header: {}}}},
        {toc: {label: {title: 'Preview'}}},
    ])('preserves host-specific behavior without loading v6 for %o', async (options) => {
        const run = {config: 'config' in options ? options.config : {}, glob: vi.fn()};
        const renderer = createSharedClientRenderer(run as unknown as Run);
        const state = {
            lang: 'ru',
            data: {meta: {}},
            ...('state' in options && options.state),
        } as PageState;

        const html = await renderer.render(
            {} as EntryData,
            state,
            ('toc' in options ? options.toc : {}) as Toc,
            'index.html' as NormalizedPath,
            '',
        );

        expect(html).toBeUndefined();
        await renderer.copyAssets();
        expect(run.glob).not.toHaveBeenCalled();
    });

    it('publishes the browser files after a worker reports a shared page', async () => {
        const run = {
            config: {},
            bundlePath: '_bundle',
            glob: vi
                .fn()
                .mockResolvedValue([
                    'shared-client-manifest.json',
                    'shared-client-browser.js',
                    'shared-client-index.css',
                ]),
            copy: vi.fn(),
        };

        const renderer = createSharedClientRenderer(run as unknown as Run);
        renderer.markSharedPage();
        await renderer.copyAssets();

        expect(run.copy).toHaveBeenCalledTimes(2);
        for (const file of ['shared-client-browser.js', 'shared-client-index.css']) {
            expect(run.copy).toHaveBeenCalledWith(
                join(ASSETS_FOLDER, file),
                join('_bundle', 'new-client', file),
            );
        }
    });
});

describe('links generated from bare article fragments', () => {
    const current = new URL('https://docs.test/ru/page.html?mode=full');

    it('retains the request query when qualifying a same-page fragment', () => {
        const target = new URL('page.html#footnote', current);
        expect(currentFragmentHref(target, current)).toBe('/ru/page.html?mode=full#footnote');
    });

    it.each(['other.html#id', 'https://other.test/ru/page.html#id', 'page.html', '#id'])(
        'leaves %s untouched',
        (href) => {
            expect(currentFragmentHref(new URL(href, current), current)).toBeUndefined();
        },
    );
});
