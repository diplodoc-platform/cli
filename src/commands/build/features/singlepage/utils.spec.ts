import {parse} from 'node-html-parser';
import {describe, expect, it} from 'vitest';

import {normalizePath} from '~/core/utils';

import {getSinglePageHref, joinSinglePageResults} from './utils';

describe('Single-page publication links', () => {
    it.each([
        ['.', 'article.md', 'article.html', false, 'single-page.html#article'],
        ['.', 'index.md', '.', true, 'single-page#index'],
        ['ru', 'ru/index.md', 'ru/', true, 'ru/single-page#ru_index'],
        ['ru', 'ru/setup/cli.md', 'ru/setup/cli.html', false, 'ru/single-page.html#ru_setup_cli'],
        ['ru', 'ru/setup/cli.md', 'ru/setup/cli', true, 'ru/single-page#ru_setup_cli'],
    ] as const)(
        'uses the same section for %s / %s and the public URL %s',
        (dir, path, href, skip, target) => {
            const tocDir = normalizePath(dir);
            const result = joinSinglePageResults(
                [{path, title: 'Article', content: '<p>Content</p>'}],
                tocDir,
                skip,
            );
            const page = parse(result);
            expect(getSinglePageHref(tocDir, href, skip)).toBe(target);
            expect(page.querySelector('h2 .yfm-anchor')?.getAttribute('href')).toBe(target);
            expect(page.querySelector('h2 .yfm-anchor')?.id).toBe(target.split('#')[1]);
            expect(page.querySelector('h2')?.getAttribute('data-original-article')).toBe(href);
        },
    );

    it('makes a headingless page reachable from the table of contents', () => {
        const result = joinSinglePageResults(
            [{path: 'ru/config.md', content: '<p>Text only</p>'}],
            normalizePath('ru'),
        );

        expect(parse(result).querySelector('#ru_config')?.getAttribute('href')).toBe(
            'ru/single-page.html#ru_config',
        );
        expect(result).toContain('<p>Text only</p>');
    });
});
