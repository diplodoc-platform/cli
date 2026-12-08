import {describe, expect, it} from 'vitest';

import {readLocalSearchHref} from './local-search';

const local = {enabled: true, provider: 'local', link: '_search/ru/index.html'};

describe('local CLI search link', () => {
    it('uses the existing localized and extensionless publication links', () => {
        expect(readLocalSearchHref(local, 'ru')).toBe(local.link);
        expect(readLocalSearchHref(local, 'ru', '/nested/')).toBe(local.link);
        expect(readLocalSearchHref({...local, link: '_search/en/'}, 'en', '../')).toBe(
            '_search/en/',
        );
    });

    it('omits a form for disabled and non-local search and mismatched language', () => {
        expect(readLocalSearchHref(undefined, 'ru')).toBeUndefined();
        expect(readLocalSearchHref({...local, enabled: false}, 'ru')).toBeUndefined();
        expect(readLocalSearchHref({...local, provider: 'external'}, 'ru')).toBeUndefined();
        expect(readLocalSearchHref(local, 'en')).toBeUndefined();
    });

    it.each(['https://docs.example.com/subdir/', '//docs.example.com/subdir/'])(
        'omits an SSR form when publication base %s can change its origin',
        (baseHref) => {
            expect(readLocalSearchHref(local, 'ru', baseHref)).toBeUndefined();
        },
    );

    it('accepts only the stock local result path', () => {
        expect(
            readLocalSearchHref(
                {...local, link: 'https://docs.example.com/_search/ru/index.html'},
                'ru',
            ),
        ).toBeUndefined();
        expect(
            readLocalSearchHref({...local, link: '_search/ru/other.html'}, 'ru'),
        ).toBeUndefined();
    });
});
