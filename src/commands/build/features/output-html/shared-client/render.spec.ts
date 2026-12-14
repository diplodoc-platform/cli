import type {EntryData, Run} from '~/commands/build';
import type {Toc} from '~/core/toc';
import type {PageState} from '../../../services/entry/types';

import {describe, expect, it, vi} from 'vitest';

import {currentFragmentHref} from './browser-fragment-links';
import {createSharedClientRenderer} from './render';

describe('static article integration', () => {
    it('rejects invalid search configuration before invoking any page hooks', async () => {
        const run = {config: {}, glob: vi.fn()};
        const renderer = createSharedClientRenderer(run as unknown as Run);
        const state: PageState = {
            lang: 'ru',
            router: {pathname: 'ru/index' as NormalizedPath, base: '../', depth: 1},
            langs: ['ru'],
            analytics: {},
            data: {leading: false, headings: [], html: '', meta: {}, title: ''},
            search: {enabled: true, provider: 'external'},
        };

        const prepareHead = vi.fn();
        await expect(
            renderer.render(
                {path: 'index.md'} as EntryData,
                state,
                {} as Toc,
                'index.html' as NormalizedPath,
                prepareHead,
            ),
        ).rejects.toThrow('Invalid search configuration for index.md');

        expect(prepareHead).not.toHaveBeenCalled();
        expect(run.glob).not.toHaveBeenCalled();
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
