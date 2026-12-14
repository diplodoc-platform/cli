import {describe, expect, it} from 'vitest';

import {Template} from '~/core/template';

import {readCliDocumentHead} from './document-head';

describe('CLI host document metadata', () => {
    it('leaves title decoding to the static renderer', () => {
        const template = new Template('page.md' as NormalizedPath, 'en');
        template.setTitle('<samp>x</samp> &lt;T&gt; &amp;copy; | Docs');

        expect(readCliDocumentHead(template).articleMetadata.title).toBe(
            '<samp>x</samp> &lt;T&gt; &amp;copy; | Docs',
        );
    });

    it('passes public tag fields once for the reader to interpret', () => {
        const template = new Template('page.md' as NormalizedPath, 'en');
        template.addMeta({name: 'Robots', content: 'noindex', private: 'do not transfer'});
        template.addMeta({property: 'og:description', content: 'Guide'});
        template.addMeta({'http-equiv': 'last-modified', content: '2026-10-01'});
        template.addMeta({name: 'custom', content: 'one'});
        template.addMeta({name: 'custom', content: 'two'});
        template.addMeta({name: 'empty'});

        const {articleMetadata, extraMeta} = readCliDocumentHead(template);

        expect(articleMetadata).not.toHaveProperty('meta');
        expect(extraMeta).toEqual([
            {name: 'Robots', content: 'noindex'},
            {property: 'og:description', content: 'Guide'},
            {httpEquiv: 'last-modified', content: '2026-10-01'},
            {name: 'custom', content: 'one'},
            {name: 'custom', content: 'two'},
        ]);
    });

    it('passes both explicit and generated policies to the renderer exactly once', () => {
        const template = new Template('page.md' as NormalizedPath, 'en');
        const policy = "img-src 'self' https://images.example.com?size=4&format=webp;";
        template.addMeta({'http-equiv': 'Content-Security-Policy', content: policy});
        template.addCsp({'connect-src': ['http://localhost:3000']});

        const head = readCliDocumentHead(template);

        expect(head.contentSecurityPolicies).toEqual([policy, template.getHead().policy]);
        expect(head.extraMeta).toEqual([]);
    });
});
