import {join} from 'node:path';
import {parse} from 'node-html-parser';
import {describe, expect, it, vi} from 'vitest';
import {prepareStructuredPage} from '@diplodoc/client/static';

import {normalizePath} from '~/core/utils';

import {run, runBuild, setupBuild} from '../../../__tests__';

import {prepareLeadingPage} from './leading-page';

describe('Legacy YAML fields', () => {
    it('uses the public aliases for links and preserves resolved nested URLs', () => {
        const input = {
            links: [
                {name: 'Group', links: [{name: 'About', url: 'ru/about?test=1#about'}]},
                {name: 'Nested', href: 'ru/page.html'},
            ],
        };
        const prepared = prepareStructuredPage(prepareLeadingPage(input, 'Book'));

        expect(prepared).toEqual({
            kind: 'leading',
            data: {
                title: 'Book',
                links: [
                    {title: 'Group', links: [{title: 'About', href: 'ru/about?test=1#about'}]},
                    {title: 'Nested', href: 'ru/page.html'},
                ],
            },
        });
        expect(input.links?.[0]).not.toHaveProperty('title');
    });

    it('keeps canonical keys, including an explicit empty page title', () => {
        const input = {
            title: '',
            links: [{name: 'Old', title: 'New', url: 'before', href: 'after'}],
        };
        expect(prepareStructuredPage(prepareLeadingPage(input, 'Book'))).toEqual({
            kind: 'leading',
            data: {title: '', links: [{title: 'New', href: 'after'}]},
        });
    });

    it('keeps one main landmark in ordinary, fullscreen and fully filtered YAML pages', async () => {
        const build = setupBuild({
            globs: {'**/toc.yaml': [normalizePath('ru/toc.yaml')]},
            files: {
                'ru/toc.yaml': `title: Book
navigation:
  logo: {url: './'}
  header:
    leftItems: [{type: link, url: 'ru/', text: Start, urlTitle: Home}]
  footer:
    menuItems: [{text: Help, url: 'ru/help/'}]
items:
  - {name: Start, href: index.yaml}
  - {name: Cards, href: cards.yaml}
  - {name: Full, href: full.yaml}`,
                'ru/index.yaml':
                    'title: Welcome\nblocks: [{type: header-block, title: Removed, when: false}]',
                'ru/cards.yaml':
                    'blocks: [{type: card-layout-block, children: [{type: basic-card, title: Card, text: "See [more](https://yaml.example.com)"}]}]',
                'ru/full.yaml':
                    'fullScreen: true\nblocks: [{type: header-block, title: Fullscreen}]',
            },
        });

        await runBuild('-i /dev/null/input -o /dev/null/output -f html', build);
        const current = run(build);
        const read = (file: string) => {
            const writes = vi
                .mocked(current.write)
                .mock.calls.filter(([path]) => path === join(current.output, 'ru', file));
            expect(writes).toHaveLength(1);
            const page = parse(String(writes[0][1]));

            expect(page.querySelectorAll('main')).toHaveLength(1);
            expect(page.querySelector('article main')).toBeNull();
            expect(page.querySelector('nav a[title="Home"]')?.innerText).toBe('Start');
            return page;
        };

        const filtered = read('index.html');
        expect(filtered.querySelector('article h1')?.innerText).toContain('Welcome');
        expect(filtered.querySelector('article')?.innerText).not.toContain('Removed');
        expect(filtered.querySelector('footer a')?.innerText).toBe('Help');

        const cards = read('cards.html');
        expect(cards.querySelector('#article-content main')?.innerText).toContain('Card');
        expect(cards.querySelector('main a[href^="https://yaml.example.com"]')?.innerText).toBe(
            'more',
        );

        const full = read('full.html');
        expect(full.querySelector('main')?.innerText).toContain('Fullscreen');
        expect(full.querySelector('#article-content')).toBeNull();
    });

    it('does not rewrite Page Constructor or coerce invalid fields', () => {
        const page = {title: 'Page', blocks: [{type: 'hero-block', url: '/start'}]};
        expect(prepareLeadingPage(page)).toBe(page);
        const invalid = {title: 'Page', links: [{name: 'Broken', url: 3}]};
        expect(prepareStructuredPage(prepareLeadingPage(invalid))).toBeUndefined();
    });
});
