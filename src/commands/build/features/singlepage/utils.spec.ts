import {parse} from 'node-html-parser';
import {describe, expect, it} from 'vitest';

import {normalizePath} from '~/core/utils';

import {getSinglePageHref, indexPages, joinSinglePageResults} from './utils';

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
    it.each([false, true])(
        'resolves links using the real publication and emitted sections, short links: %s',
        (skip) => {
            const first = {
                path: 'en/dev/android.md',
                content: [
                    '<a href="android/install#setup">relative</a>',
                    '<a href="en/dev/android/install.html">published</a>',
                    '<a href="https://example.org">external</a>',
                    '<a href="other">other toc</a>',
                    '<a href="android/install#custom">custom id</a>',
                    '<a href="#intro">local</a>',
                    '<h2 id="intro">Intro</h2>',
                    '<a href="android/install?lang=en">query</a>',
                ].join(''),
            };
            const second = {
                path: 'en/dev/android/install.md',
                content: '<h2 id="setup">Setup</h2><ul id="custom"></ul>',
            };
            const pages = indexPages([first, second, {path: 'en/dev/other.md', content: ''}]);
            const root = parse(
                joinSinglePageResults(
                    [first, second, second],
                    normalizePath('en/dev/android'),
                    skip,
                    pages,
                ),
            );
            const base = 'en/dev/android/single-page' + (skip ? '' : '.html');
            const section = base + '#en_dev_android_install';

            expect(root.querySelectorAll('#en_dev_android_install')).toHaveLength(1);
            expect(
                root
                    .querySelectorAll('a:not(.yfm-anchor)')
                    .map((node) => node.getAttribute('href')),
            ).toEqual([
                section + '_setup',
                section,
                'https://example.org',
                'en/dev/other' + (skip ? '' : '.html'),
                'en/dev/android/install' + (skip ? '' : '.html') + '#custom',
                base + '#en_dev_android_intro',
                'android/install?lang=en',
            ]);
        },
    );

    it('does not duplicate a heading ID or append a second fragment for an empty permalink', () => {
        const content = [
            '<h2 id="steps">Steps</h2>',
            '<h2 id="steps1"><a class="yfm-anchor" id="steps" href="en/install.html#steps1"></a></h2>',
            '<h3><a class="yfm-anchor" href="en/install.html#"></a></h3>',
        ].join('');
        const root = parse(
            joinSinglePageResults([{path: 'en/install.md', content}], normalizePath('en')),
        );

        expect(root.querySelectorAll('#en_install_steps')).toHaveLength(1);
        expect(root.querySelector('[href="en/single-page.html#en_install_steps1"]')).toBeTruthy();
        expect(
            root.querySelectorAll('a').map((node) => node.getAttribute('href')?.split('#')),
        ).toEqual(expect.arrayContaining([['en/single-page.html', 'en_install']]));
        expect(
            root
                .querySelectorAll('a')
                .every((node) => node.getAttribute('href')?.split('#').length === 2),
        ).toBe(true);
    });
});
