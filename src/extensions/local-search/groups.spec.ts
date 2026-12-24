import type {Toc} from '@diplodoc/cli/lib/toc';

import {describe, expect, it} from 'vitest';

import {collectSearchGroups} from './groups';

const toc = (items: object[], path = 'en/toc.yaml') => ({path, items}) as Toc;

describe('collectSearchGroups', () => {
    it('uses the nearest group without leaking it to siblings or external links', () => {
        const {groups, pages} = collectSearchGroups([
            toc([
                {href: 'index.md'},
                {
                    name: 'Disk',
                    searchGroup: true,
                    items: [
                        {href: 'first.md'},
                        {
                            name: 'API',
                            searchGroup: {title: ' Disk API '},
                            href: 'api/index.md',
                            items: [{href: 'api/details.md'}],
                        },
                        {href: 'last.md'},
                        {href: 'https://example.com'},
                    ],
                },
            ]),
        ]);

        expect(groups.map(({title}) => title)).toEqual(['Disk', 'Disk API']);
        const [disk, api] = groups;
        expect(Object.fromEntries(pages)).toEqual({
            'en/first.md': disk.value,
            'en/api/index.md': api.value,
            'en/api/details.md': api.value,
            'en/last.md': disk.value,
        });
    });

    it('merges repeated titles in one section and keeps the first group for shared pages', () => {
        const guide = {name: 'Guide', searchGroup: true, href: 'shared.md'};
        const {groups, pages} = collectSearchGroups([
            toc([
                guide,
                {...guide, href: 'other.md'},
                {name: 'Admins', labeled: true, items: [guide, {...guide, href: 'admin.md'}]},
            ]),
        ]);

        expect(groups).toHaveLength(2);
        expect(pages.get('en/shared.md')).toBe(groups[0].value);
        expect(pages.get('en/other.md')).toBe(groups[0].value);
        expect(pages.get('en/admin.md')).toBe(groups[1].value);
    });

    it('keeps IDs stable when another guide is removed and separates root TOCs', () => {
        const guide = {name: 'Disk', searchGroup: true, href: 'disk.md'};
        const {groups} = collectSearchGroups([
            toc([{name: 'Mail', searchGroup: true}, guide]),
            toc([guide], 'fr/toc.yaml'),
        ]);

        expect(groups).toHaveLength(3);
        expect(collectSearchGroups([toc([guide])]).groups).toEqual([groups[1]]);
    });

    it.each([{searchGroup: true}, {name: 'Disk', searchGroup: {title: ' '}}])(
        'rejects a marker without a usable title: %j',
        (item) => {
            expect(() => collectSearchGroups([toc([item])])).toThrow(
                'Invalid searchGroup in en/toc.yaml: provide a name or searchGroup.title',
            );
        },
    );
});
