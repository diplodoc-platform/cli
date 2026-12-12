import {describe, expect, it} from 'vitest';

import {cliDocumentDirection} from './direction';

describe('CLI document direction', () => {
    it.each([
        ['he', 'rtl'],
        ['ar', 'rtl'],
        ['en', 'ltr'],
        ['ru', 'ltr'],
    ])('uses the public CLI policy for %s', (lang, direction) => {
        expect(cliDocumentDirection(lang)).toBe(direction);
    });
});
