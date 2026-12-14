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
