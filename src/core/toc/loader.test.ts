import {describe, expect, it} from 'vitest';

import {checkTocItemNames} from './loader';
import type {RawTocItem} from './types';

describe('checkTocItemNames', () => {
    it('should return an empty list when every toc item has a name', () => {
        const items = [{href: 'a.md', name: 'A'}] as unknown as RawTocItem[];

        expect(checkTocItemNames(items)).toEqual([]);
    });

    it('should report a toc item missing a name', () => {
        const items = [{href: 'a.md'}] as unknown as RawTocItem[];

        expect(checkTocItemNames(items)).toEqual(['items[0]']);
    });

    it('should report a nested toc item missing a name', () => {
        const items = [
            {items: [{href: 'b.md'}], name: 'Parent'},
        ] as unknown as RawTocItem[];

        expect(checkTocItemNames(items)).toEqual(['items[0].items[0]']);
    });

    it('should not require a name for an unnamed include item', () => {
        const items = [{include: {path: 'other-toc.yaml'}}] as unknown as RawTocItem[];

        expect(checkTocItemNames(items)).toEqual([]);
    });
});
