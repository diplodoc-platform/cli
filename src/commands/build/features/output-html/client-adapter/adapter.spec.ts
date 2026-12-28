import type {Toc} from '~/core/toc';
import type {EntryData, PageState} from '../../../services/entry/types';

import {describe, expect, it} from 'vitest';
import {renderStaticPage} from '@diplodoc/client/static';
import {parse} from 'node-html-parser';

import {Template} from '~/core/template';
import {Graph, VFile, normalizePath} from '~/core/utils';

import {articleSource, assertSupportedResources, documentBaseHref, watchUrl} from './adapter';
import {readCliDocumentHead} from './document-head';

const path = normalizePath('ru/guide.html');
const toc = {
    id: 'book',
    path: normalizePath('ru/toc.yaml'),
    items: [{name: 'Child', id: 'child', href: path}],
} satisfies Toc;
const metadata = {title: 'Child | Docs'};

function makeSource(
    title: string,
    viewerInterface: Hash = {},
    html = '<p>Already transformed.</p>',
    breadcrumbs?: unknown,
) {
    const data = {
        leading: false,
        title,
        headings: [{title: 'Section', href: '#section', level: 2}],
        html: '<p>Already transformed.</p>',
        meta: {
            stage: 'preview',
            interface: {toc: true, gallery: false},
            tags: ['guide', '_system'],
            'restricted-access': [['private-role']],
        },
    } satisfies PageState['data'];
    const entry: EntryData = {
        path,
        type: 'md',
        info: {...data, entryGraph: new Graph(), varsGraph: new Graph()},
        content: new VFile(path, html),
        meta: data.meta,
    };
    const state: PageState = {
        lang: 'ru',
        langs: ['ru'],
        router: {base: '../', depth: 1, pathname: path},
        analytics: {},
        data: {...data, breadcrumbs},
        viewerInterface,
    };

    return articleSource(state, entry, toc, path, metadata);
}

describe('CLI publication input', () => {
    it('uses the final State hook settings and filters out private entry metadata', () => {
        const source = makeSource('Child', {toc: false, gallery: true});
        expect(source).toMatchObject({
            title: 'Child',
            html: '<p>Already transformed.</p>',
            path,
            galleryEnabled: true,
            showToc: false,
            stage: 'preview',
            metadata: {title: metadata.title, tags: ['guide']},
        });
        expect(source.toc).toBe(toc.items);
        expect(source.headings).toEqual([{title: 'Section', href: '#section', level: 2}]);
        expect(JSON.stringify(source)).not.toMatch(/_system|private-role|restricted-access/);
    });

    it('uses only explicit publisher breadcrumbs and drops unrelated fields', () => {
        const source = (trail?: unknown) => makeSource('Child', {}, undefined, trail);
        expect(source().breadcrumbs).toBeUndefined();
        expect(source([{name: 'Here'}]).breadcrumbs).toBeUndefined();
        expect(source([null, {name: 'Here'}]).breadcrumbs).toBeUndefined();
        expect(
            source([
                {name: 'Docs', url: 'en/index.html', internal: 'private'},
                {name: 'Section', url: 'data:text/plain,unsafe'},
                {name: 'Child'},
            ]).breadcrumbs,
        ).toEqual([{name: 'Docs', url: 'en/index.html'}, {name: 'Section'}, {name: 'Child'}]);
    });

    it('passes the complete print preview even when generator state contains just the body', () => {
        const html = '<header>Cover</header><p>Already transformed.</p><footer>End</footer>';
        expect(makeSource('Book', {}, html).html).toBe(html);
    });

    it('sanitizes extracted inline YFM and preserves escaped entities', () => {
        const source = makeSource('<samp onclick="bad()">cmd</samp> &lt;T&gt;');
        expect(source.headingHtml).toBe('<samp>cmd</samp> &lt;T&gt;');
        expect(makeSource('').headingHtml).toBeUndefined();
    });

    it('renders the public head after extensions without escaping the title twice', async () => {
        const template = new Template(path, 'ru');
        template.setTitle('<samp>Guide</samp> &lt;T&gt; &amp;copy; | Docs');
        template.addMeta({name: 'Keywords', content: 'one,two'});
        template.addMeta({property: 'og:title', content: '<b>Sharing</b> &amp; title'});
        template.addAlternates([
            {href: '/de/guide.html', hreflang: 'de'},
            {href: '/guide.md', type: 'text/markdown', title: 'Source'},
            {href: '/llms.txt', rel: 'describedby'},
        ]);

        const {articleMetadata, ...head} = readCliDocumentHead(template);
        const html = await renderStaticPage({
            source: {...makeSource('Child'), metadata: articleMetadata},
            document: {
                ...head,
                lang: 'ru',
                baseHref: '../',
                manifest: {styles: [], headScripts: [], bodyScripts: [], preload: []},
            },
        });
        const doc = parse(html);

        expect(doc.querySelector('title')?.text).toBe('Guide <T> &copy; | Docs');
        expect(doc.querySelector('meta[name=keywords]')?.getAttribute('content')).toBe('one,two');
        expect(doc.querySelector('meta[property="og:title"]')?.getAttribute('content')).toBe(
            'Sharing & title',
        );
        expect(doc.querySelectorAll('link[rel=alternate]')).toHaveLength(2);
        expect(doc.querySelector('link[hreflang=de]')?.getAttribute('href')).toBe('/de/guide.html');
        expect(doc.querySelector('link[type="text/markdown"]')?.getAttribute('title')).toBe(
            'Source',
        );
        expect(doc.querySelectorAll('link[rel=describedby]')).toHaveLength(1);
    });

    it.each(['style', 'script'])('rejects unsupported custom %s resources', (kind) => {
        expect(() => assertSupportedResources({[kind]: ['custom']}, 'project')).toThrow(
            `custom ${kind}`,
        );
        expect(() =>
            assertSupportedResources({resources: {[kind]: ['unused-private-resource']}}, 'entry'),
        ).not.toThrow();
        expect(() => assertSupportedResources({[kind]: []}, 'project')).not.toThrow();
    });

    it('keeps a relative default root for deep documents and an explicit publication prefix', () => {
        expect(documentBaseHref('index.html')).toBe('./');
        expect(documentBaseHref('ru/раздел/100%.html')).toBe('../../');
        expect(documentBaseHref('ru/child.html', '/nested/docs/')).toBe('/nested/docs/');
        // eslint-disable-next-line no-script-url -- negative policy test rejects a script scheme
        expect(() => documentBaseHref('index.html', 'javascript:bad/')).toThrow('baseHref');
        expect(() => documentBaseHref('index.html', '/nested')).toThrow('baseHref');
    });
});

describe('CLI watch preview', () => {
    it('passes the original entry path as a single encoded EventSource parameter', () => {
        const path = "ru/a & b's + 100% #1.md";
        const url = new URL(watchUrl(path));

        expect(url.origin).toBe('http://localhost:3000');
        expect(url.pathname).toBe('/update');
        expect([...url.searchParams]).toEqual([['page', path]]);
    });
});
