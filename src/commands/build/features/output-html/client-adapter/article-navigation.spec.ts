import type {Heading} from '@diplodoc/transform/types';
import type {Toc} from '~/core/toc';
import type {EntryData, PageState} from '../../../services/entry/types';

import {describe, expect, it} from 'vitest';
import {renderStaticPage} from '@diplodoc/client/static';

import {Graph, VFile, normalizePath} from '~/core/utils';
import {Build} from '~/commands/build';
import {setupRun} from '~/commands/build/__tests__';
import {getHooks} from '~/commands/build/hooks';

import {OutputHtml} from '../index';

import {articleSource} from './adapter';

const path = normalizePath('ru/guide.html');
const root = {id: 'root', path: normalizePath('ru/toc.yaml')};

function page(toc: Toc, headings: Heading[] = []) {
    const data = {
        leading: false,
        title: 'Guide',
        headings,
        html: '<p>Guide</p>',
        meta: {},
    } satisfies PageState['data'];
    const entry: EntryData = {
        path,
        type: 'md',
        info: {...data, entryGraph: new Graph(), varsGraph: new Graph()},
        content: new VFile(path, data.html),
        meta: data.meta,
    };
    const state: PageState = {
        lang: 'ru',
        langs: ['ru'],
        router: {base: '../', depth: 1, pathname: path},
        analytics: {},
        data,
    };

    return articleSource(state, entry, toc, path, {title: data.title});
}

async function dumpToc(items: unknown[], hidden = false) {
    const run = setupRun({});
    const build = new Build();
    new OutputHtml().apply(build);
    await getHooks(build).BeforeRun.for('html').promise(run);

    // Untyped YAML can contain scalars that do not match the published TOC schema.
    const toc = {...root, hidden, items} as Toc;
    return (await run.toc.dump(path, toc)).data;
}

function render(source: ReturnType<typeof page>) {
    return renderStaticPage({
        source,
        document: {
            lang: 'ru',
            direction: 'ltr',
            baseHref: '../',
            manifest: {styles: [], headScripts: [], bodyScripts: [], preload: []},
        },
    });
}

describe('static article navigation', () => {
    it('keeps linked descendants in reading order when Transform emits an empty fragment', async () => {
        const first = {title: 'First', level: 2, href: '#first'};
        const child = {title: 'Child', level: 3, href: 'ru/guide.html#child'};
        const last = {title: 'Last', level: 2, href: '#last'};
        const source = page(root, [
            first,
            {title: 'No id', level: 2, href: 'ru/guide.html#', items: [child]},
            {title: 'No id either', level: 2, href: '#'},
            last,
        ]);

        expect(source.headings).toEqual([first, child, last]);
        await expect(render(source)).resolves.toContain('diplodoc-app-state');
    });

    it('normalizes YAML labels while retaining links and nested items', async () => {
        const toc = await dumpToc([
            {
                name: 'Releases',
                items: [
                    {name: 2025.01, href: 'guide.md'},
                    {name: 0, href: 'zero.md'},
                    {href: 'missing.md'},
                    {name: {invalid: true}, href: 'object.md'},
                ],
            },
        ]);

        expect(toc.items?.[0].items).toMatchObject([
            {name: '2025.01', href: 'ru/guide.html'},
            {name: '0', href: 'ru/zero.html'},
            {name: 'missing.md', href: 'ru/missing.html'},
            {name: 'object.md', href: 'ru/object.html'},
        ]);
        await expect(render(page(toc))).resolves.toContain('2025.01');
    });

    it('does not publish unprocessed children of a hidden TOC root', async () => {
        const toc = await dumpToc([{name: 'Hidden label', href: 'guide.md'}], true);
        const source = page(toc);

        expect(source.showToc).toBe(false);
        await expect(render(source)).resolves.not.toContain('Hidden label');
    });
});
