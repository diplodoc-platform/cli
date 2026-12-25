import {describe, expect, it} from 'vitest';

import {resolveSearchPageMeta} from './page-meta';

describe('resolveSearchPageMeta', () => {
    it('returns the default title when nothing is configured', () => {
        expect(resolveSearchPageMeta(undefined, 'en')).toEqual({title: 'Search'});
        expect(resolveSearchPageMeta(undefined, 'ru')).toEqual({title: 'Поиск'});
        expect(resolveSearchPageMeta({}, 'en')).toEqual({title: 'Search'});
    });

    it('uses a plain string title and description for every language', () => {
        expect(
            resolveSearchPageMeta(
                {title: 'Find docs', description: 'Find anything in the docs'},
                'ru',
            ),
        ).toEqual({title: 'Find docs', description: 'Find anything in the docs'});
    });

    it('resolves localized titles and descriptions by language', () => {
        expect(
            resolveSearchPageMeta(
                {
                    title: {en: 'Search docs', ru: 'Поиск по документации'},
                    description: {en: 'Search the docs', ru: 'Поиск по документации'},
                },
                'ru',
            ),
        ).toEqual({title: 'Поиск по документации', description: 'Поиск по документации'});
    });

    it('falls back to the english text when the language is missing', () => {
        expect(resolveSearchPageMeta({title: {en: 'Search docs'}}, 'ru')).toEqual({
            title: 'Search docs',
        });
    });

    it('falls back to the default title when the language is not configured', () => {
        expect(resolveSearchPageMeta({title: {ru: 'Поиск по документации'}}, 'en')).toEqual({
            title: 'Search',
        });
    });

    it('omits the description when it is not configured', () => {
        expect(resolveSearchPageMeta({title: 'Find docs'}, 'en')).toEqual({
            title: 'Find docs',
        });
    });

    it('ignores non-string values', () => {
        expect(
            resolveSearchPageMeta({title: 42, description: true} as never, 'en'),
        ).toEqual({title: 'Search'});
    });
});
