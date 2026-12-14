import {describe, expect, it} from 'vitest';
import {prepareStructuredPage} from '@diplodoc/client/static';

import {
    type PreparedCliEntry,
    adaptCliArticle,
    assertSupportedResources,
    documentBaseHref,
    plainText,
    watchUrl,
} from './adapter';

function entry(overrides: Partial<PreparedCliEntry> = {}): PreparedCliEntry {
    return {
        type: 'md',
        path: 'ru/navigation/child.md',
        content: {toString: () => '<p>Already transformed &amp; sanitized.</p>'},
        info: {
            title: '<strong>Child &amp; title</strong>',
            headings: [
                {
                    title: '<code>Section</code>',
                    href: 'ru/navigation/child.html#%D1%80%D0%B0%D0%B7%D0%B4%D0%B5%D0%BB',
                    level: 2,
                },
            ],
        },
        meta: {
            title: 'SEO &amp; child',
            canonical: 'https://docs.example/child',
            keywords: ['one', 'two'],
            metadata: [{name: 'robots', content: 'index, follow'}],
            alternate: [
                {href: '/de/child.html', hreflang: 'de'},
                {href: '/child.md', type: 'text/markdown', title: 'Source'},
                {href: '/llms.txt', rel: 'describedby'},
            ],
            'restricted-access': [['secret-role']],
        },
        ...overrides,
    };
}

describe('CLI prepared article adapter', () => {
    it('maps actual CLI title extraction, headings, metadata and nested navigation without retransforming HTML', () => {
        const page = adaptCliArticle(entry(), {
            title: 'Docs',
            items: [
                {
                    id: 'branch',
                    name: 'Branch',
                    items: [
                        {id: 'child', name: 'Child', href: 'ru/navigation/child.html'},
                        {id: 'hidden', name: 'Hidden', hidden: true, href: 'hidden.html'},
                    ],
                },
            ],
        });

        expect(page.article).toMatchObject({
            id: 'ru/navigation/child.html',
            title: 'Child & title',
            headingHtml: '<strong>Child &amp; title</strong>',
            html: '<p>Already transformed &amp; sanitized.</p>',
            headings: [{id: 'раздел', text: 'Section', level: 2}],
            metadata: {title: 'SEO & child | Docs', keywords: 'one, two', robots: 'index, follow'},
        });
        expect(page.article.metadata.alternates).toEqual([
            {href: '/de/child.html', hrefLang: 'de'},
            {href: '/child.md', type: 'text/markdown', title: 'Source'},
        ]);
        expect(page.navigation.activeItemId).toBe('child');
        expect(page.navigation.items[0]?.items).toHaveLength(1);
        expect(JSON.stringify(page)).not.toContain('secret-role');
    });

    it('keeps nested Transform headings between their parent and the next section', () => {
        const page = adaptCliArticle(
            entry({
                info: {
                    headings: [
                        {
                            title: 'Parent',
                            href: '#p',
                            level: 2,
                            items: [{title: 'Child', href: '#c', level: 3}],
                        },
                        {title: 'Next', href: '#n', level: 2},
                    ],
                },
            }),
            {},
        );

        expect(page.article.headings.map(({id, level}) => [id, level])).toEqual([
            ['p', 2],
            ['c', 3],
            ['n', 2],
        ]);
    });

    it('passes only public tags from the normalized CLI entry to the shared client', () => {
        const page = adaptCliArticle(entry({meta: {tags: ['guide', '_system', 'second']}}), {});

        expect(page.article.metadata.tags).toEqual(['guide', 'second']);
        expect(JSON.stringify(page)).not.toContain('_system');
        expect(
            adaptCliArticle(entry({meta: {tags: ['_system']}}), {}).article.metadata,
        ).not.toHaveProperty('tags');
    });

    it('maps the explicit frontmatter Open Graph values independently of other metadata', () => {
        const page = adaptCliArticle(
            entry({
                meta: {
                    title: 'Document title',
                    description: 'Document description',
                    metadata: [
                        {property: 'og:title', content: '<b>Sharing</b> &amp; title'},
                        {property: 'og:description', content: 'Sharing description'},
                        {
                            property: 'og:image',
                            content: 'https://docs.test/cover.png?size=1200&format=jpg',
                        },
                        {property: 'twitter:title', content: 'Not an Open Graph property'},
                    ],
                },
            }),
            {},
        );

        expect(page.article.metadata).toMatchObject({
            title: 'Document title',
            description: 'Document description',
        });
        expect(page.article.metadata.openGraph).toEqual({
            title: 'Sharing & title',
            description: 'Sharing description',
            image: 'https://docs.test/cover.png?size=1200&format=jpg',
        });
    });

    it('matches the document entry with a query and rejects a fragment alias as active', () => {
        const page = adaptCliArticle(entry(), {
            items: [
                {id: 'article', name: 'Child', href: 'ru/navigation/child.html?lang=ru'},
                {id: 'anchor', name: 'Heading', href: 'ru/navigation/child.html#intro'},
                {id: 'external', name: 'Other site', href: '//example.test/outside'},
            ],
        });

        expect(page.navigation.activeItemId).toBe('article');
        expect(page.navigation.items[2]).toMatchObject({external: true});
    });

    it('preserves project and article gallery settings', () => {
        expect(adaptCliArticle(entry(), {}).article.galleryEnabled).toBe(true);
        expect(adaptCliArticle(entry(), {}, {galleryEnabled: false}).article.galleryEnabled).toBe(
            false,
        );
        expect(
            adaptCliArticle(entry({meta: {interface: {gallery: false}}}), {}).article
                .galleryEnabled,
        ).toBe(false);
        expect(
            adaptCliArticle(
                entry({meta: {interface: {gallery: true}}}),
                {},
                {galleryEnabled: false},
            ).article.galleryEnabled,
        ).toBe(true);
    });

    it('uses the article TOC visibility when configured and falls back to the project setting', () => {
        const toc = {items: [{id: 'child', name: 'Child', href: 'ru/navigation/child.html'}]};

        expect(adaptCliArticle(entry(), toc, {showToc: false}).navigation.items).toEqual([]);
        expect(
            adaptCliArticle(entry({meta: {interface: {toc: false}}}), toc).navigation.items,
        ).toEqual([]);
        expect(
            adaptCliArticle(entry({meta: {interface: {toc: true}}}), toc, {showToc: false})
                .navigation.items,
        ).toHaveLength(1);
    });

    it('keeps normalized string keywords and noIndex without requiring array input', () => {
        const page = adaptCliArticle(entry({meta: {keywords: 'one,two', noIndex: true}}), {});
        expect(page.article.metadata).toMatchObject({keywords: 'one,two', robots: 'noindex'});
    });

    it('preserves a prepared document heading when the CLI did not extract a title', () => {
        const html = '<div><h1>Generated operation</h1></div>';
        const page = adaptCliArticle(
            entry({info: {}, meta: {}, content: {toString: () => html}}),
            {},
            {documentTitle: 'Generated operation | Docs'},
        );

        expect(page.article.html).toBe(html);
        expect(page.article.metadata?.title).toBe('Generated operation | Docs');
    });

    it('sanitizes extracted inline headings and keeps metadata titles as text', () => {
        const title = '<samp onclick="bad()">command</samp> with x<sup>2</sup>';
        const page = adaptCliArticle(entry({info: {title}}), {});
        expect(page.article.headingHtml).toBe('<samp>command</samp> with x<sup>2</sup>');
        expect(page.article.headingHtml).not.toContain('onclick');
        const fromMeta = adaptCliArticle(entry({info: {}, meta: {title: 'A &amp; B'}}), {});
        expect(fromMeta.article.headingHtml).toBe('A &amp; B');
    });

    it('does not inject source title markup or decoded entities into HTML', () => {
        const page = adaptCliArticle(entry({info: {title: '&lt;img src=x onerror=bad&gt;'}}), {});
        expect(page.article.headingHtml).toBe('&lt;img src=x onerror=bad&gt;');
        expect(plainText('<span title="a > b">A &amp; B</span>')).toBe('A & B');
    });

    it('carries prepared YAML links, the CLI output path and the native document title', () => {
        const leading = prepareStructuredPage({
            title: 'Help &amp; reference',
            links: [{title: 'Start', href: 'ru/dev/start.html'}],
        });
        expect(leading?.kind).toBe('leading');

        const page = adaptCliArticle(
            entry({type: 'yaml', path: 'ru/dev/index.yaml'}),
            {items: [{id: 'home', name: 'Docs', href: 'ru/dev/index.html'}]},
            {
                outputPath: 'ru/dev/index.html',
                structuredPage: leading,
                documentTitle: 'Help & reference | Docs',
            },
        );

        expect(page.structuredPage).toEqual(leading);
        expect(JSON.parse(JSON.stringify(page))).toStrictEqual(page);
        expect(page.article).toMatchObject({
            id: 'ru/dev/index.html',
            title: 'Help & reference',
            html: '',
            metadata: {title: 'Help & reference | Docs'},
        });
        expect(page.navigation.activeItemId).toBe('home');
    });

    it('rejects non-article data and malformed prepared headings', () => {
        expect(() => adaptCliArticle(entry({type: 'yaml'}), {})).toThrow(
            'unsupported structured page',
        );
        expect(() =>
            adaptCliArticle(entry({info: {headings: [{title: 'x', href: '#x', level: 9}]}}), {}),
        ).toThrow('heading level');
        expect(() =>
            adaptCliArticle(
                entry({info: {headings: [{title: 'x', href: 'child.html', level: 2}]}}),
                {},
            ),
        ).toThrow('no fragment');
    });

    it.each(['style', 'script'])('rejects unsupported custom %s resources', (kind) => {
        expect(() => assertSupportedResources({[kind]: ['custom']}, 'project')).toThrow(
            `custom ${kind}`,
        );
        expect(() => adaptCliArticle(entry({meta: {[kind]: ['custom']}}), {})).toThrow(
            `custom ${kind}`,
        );
        const page = adaptCliArticle(
            entry({meta: {resources: {[kind]: ['unused-private-resource']}}}),
            {},
        );
        expect(JSON.stringify(page)).not.toContain('unused-private-resource');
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

it('resolves bare HTML fragment links against the published article while preserving other markup', () => {
    const html = `<p><a href='#one&amp;two'>Note</a><a href="other.html#one">Other</a></p>
<svg><a href="#symbol"><use href="#symbol" /></a></svg>
<code>&lt;a href="#one"&gt;</code>`;
    const page = adaptCliArticle(entry({content: html}), {}, {outputPath: 'ru/not#es.html'});

    expect(page.article.html).toContain(
        html.replace(
            "href='#one&amp;two'",
            'href="ru/not%23es.html#one&amp;two" data-cli-fragment',
        ),
    );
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
