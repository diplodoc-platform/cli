import {join} from 'node:path';
import {prepareStructuredPage} from '@diplodoc/client/static';
import {load} from 'js-yaml';
import {parse} from 'node-html-parser';
import {describe, expect, it, vi} from 'vitest';

import {normalizePath} from '~/core/utils';

import {run, runBuild, setupBuild} from '../../../__tests__';

import {normalizeConstructorBlocks, prepareLeadingPage} from './leading-page';

function prepared(yaml: string) {
    const page = load(yaml) as Parameters<typeof prepareLeadingPage>[0];
    return prepareStructuredPage(prepareLeadingPage(page), {allowFullScreen: true});
}

describe('YAML compatibility in the static publisher', () => {
    it('treats blank YAML fields as absent while preserving links and their titles', () => {
        const page = prepared(`title: Book
description:
links:
  - title: Start
    href:
    links:
      - title: Guide
        description:
        href: guide.html`);

        expect(page).toStrictEqual({
            kind: 'leading',
            data: {
                title: 'Book',
                links: [{title: 'Start', links: [{title: 'Guide', href: 'guide.html'}]}],
            },
        });
        expect(prepared('title: Book\nlinks: [{title: Guide, href: false}]')).toBeUndefined();
    });

    it('keeps pages with a nav title or a fully filtered constructor', () => {
        expect(prepared('title: Guide\nnav: {title: Short}\ndescription: Welcome')).toEqual({
            kind: 'leading',
            data: {title: 'Guide', links: [], description: 'Welcome'},
        });
        expect(prepared('blocks: []\nanimated: false')).toEqual({
            kind: 'leading',
            data: {title: '', links: []},
        });
    });

    it.each([
        'openapi: 3.0.0\ninfo: {title: Internal}\nlinks: []',
        'links: [{operation: add, source: example}]',
    ])('keeps data-only YAML out of the browser state (%s)', (yaml) => {
        expect(prepared(yaml)).toStrictEqual({kind: 'leading', data: {title: '', links: []}});
    });

    it.each([
        'title: Guide\ncustomWidget: {}\nlinks: []',
        'links: [{href: invalid}]',
        'links: [{}]',
        'blocks: []\nanimated: invalid',
        'blocks: [{type: header-block, loadable: true}]',
        'blocks: [{type: unknown}]',
        'blocks: [{type: header-block}]\nmenu: {title: Menu}',
        'blocks: [{type: header-block}]\nmenu: {title: "", items: [Item]}',
    ])('keeps invalid or unsupported page data visible to validation (%s)', (yaml) => {
        expect(prepared(yaml)).toBeUndefined();
    });

    it('translates historical constructor names and removes only an empty menu placeholder', () => {
        const children = [{type: 'basic-card', title: 'Item', text: 'Body'}];
        const page = {
            title: 'Product',
            fullScreen: true,
            menu: {title: ''},
            blocks: [
                {type: 'slider-new-block', children},
                {type: 'cards-layout-block', children},
            ],
        };

        expect(
            prepareStructuredPage(prepareLeadingPage(normalizeConstructorBlocks(page)), {
                allowFullScreen: true,
            }),
        ).toEqual({
            kind: 'constructor',
            fullScreen: true,
            data: {
                blocks: [
                    {type: 'slider-block', children},
                    {type: 'card-layout-block', children},
                ],
            },
        });
        expect(page.menu).toEqual({title: ''});
        expect(page.blocks[0].type).toBe('slider-new-block');
    });

    it('uses TOC titles for data files and transforms Markdown inside legacy blocks', async () => {
        const build = setupBuild({
            globs: {'**/toc.yaml': [normalizePath('ru/toc.yaml')]},
            files: {
                'ru/toc.yaml': `title: Book
items:
  - {name: Cards, href: index.yaml}
  - {name: Specification, href: spec.yaml}`,
                'ru/index.yaml': `blocks:
  - type: cards-layout-block
    children: [{type: basic-card, title: Title, text: "See [link](https://card.example.org)"}]`,
                'ru/spec.yaml': 'openapi: 3.0.0\ninfo: {title: DoNotPublish}',
            },
        });

        await runBuild('-i /dev/null/input -o /dev/null/output -f html', build);
        const current = run(build);
        const read = (file: string) => {
            const write = vi
                .mocked(current.write)
                .mock.calls.find(([path]) => path === join(current.output, 'ru', file));
            return String(write?.[1]);
        };

        const spec = read('spec.html');
        expect(parse(spec).querySelector('title')?.innerText).toBe('Specification | Book');
        expect(spec).not.toContain('DoNotPublish');
        expect(
            parse(read('index.html')).querySelector('main a[href^="https://card.example.org"]')
                ?.innerText,
        ).toBe('link');
    });
});
