import {describe, expect, it} from 'vitest';

import {currentFragmentHref} from './browser-fragment-links';

describe('browser query for static document fragments', () => {
    const current = new URL('https://docs.test/nested/notes.html?edition=print');

    it('keeps the query for a fragment of the active article', () => {
        expect(currentFragmentHref(new URL('notes.html#fn', current), current)).toBe(
            '/nested/notes.html?edition=print#fn',
        );
    });

    it.each([
        'https://other.test/nested/notes.html#fn',
        '/nested/other.html#fn',
        '/nested/notes.html',
        '/nested/notes.html?edition=print#fn',
    ])('leaves a marked link to %s untouched', (href) => {
        expect(currentFragmentHref(new URL(href, current), current)).toBeUndefined();
    });
});
