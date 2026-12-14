import type {EntryData, Run} from '~/commands/build';
import type {Toc} from '~/core/toc';
import type {PageState} from '../../../services/entry/types';

import {describe, expect, it, vi} from 'vitest';

import {createClientAdapter} from './render';

describe('static article integration', () => {
    it('rejects invalid search configuration before invoking any page hooks', async () => {
        const run = {config: {}, glob: vi.fn()};
        const renderer = createClientAdapter(run as unknown as Run);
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
