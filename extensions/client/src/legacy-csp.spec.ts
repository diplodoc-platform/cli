import {describe, expect, it} from 'vitest';

import {readCliDocumentHead} from './legacy-csp';

function document(head = '', body = ''): string {
    return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}

describe('legacy CLI content security policy', () => {
    it('keeps every enforced head policy in its original order, including decoded attributes', () => {
        const html = document(`
            <META HTTP-EQUIV="Content-Security-Policy" content="img-src 'self' https://images.example.com?size=4&amp;format=webp;">
            <meta name="description" content="Example article">
            <meta http-equiv="content-security-policy" content="default-src 'self';  font-src 'self';">
            <meta http-equiv="Content-Security-Policy-Report-Only" content="default-src 'self';">
        `);

        expect(readCliDocumentHead(html).contentSecurityPolicies).toEqual([
            "img-src 'self' https://images.example.com?size=4&format=webp;",
            "default-src 'self';  font-src 'self';",
        ]);
    });

    it('preserves the native CLI title when only the toc supplies a name for a constructor page', () => {
        const html = document('<title>Documentation &amp; examples | Docs</title>');

        expect(readCliDocumentHead(html).documentTitle).toBe('Documentation & examples | Docs');
    });

    it('leaves absent policies absent and ignores meta outside the legacy head', () => {
        expect(readCliDocumentHead(document()).contentSecurityPolicies).toEqual([]);
        expect(
            readCliDocumentHead(
                document(
                    '',
                    `<p>Article body</p><meta http-equiv="content-security-policy" content="img-src 'self';">`,
                ),
            ).contentSecurityPolicies,
        ).toEqual([]);
    });

    it('fails when the earlier renderer did not produce the expected HTML document', () => {
        expect(() => readCliDocumentHead('<p>Prepared article HTML</p>')).toThrow(
            'expected a rendered legacy HTML document',
        );
    });
});
