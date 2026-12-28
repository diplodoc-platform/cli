import {describe, expect, it} from 'vitest';

import {Template} from './template';

describe('Template', () => {
    describe('setFaviconSrc', () => {
        it('renders a favicon link without a type for a source without a known extension', () => {
            const template = new Template('index.html' as RelativePath, 'en');
            template.setFaviconSrc('https://src');

            const html = template.dump();

            expect(html).toContain('<link rel="icon" href="https://src">');
            expect(html).not.toContain('type="undefined"');
        });

        it('renders a favicon link with a type for a source with a known extension', () => {
            const template = new Template('index.html' as RelativePath, 'en');
            template.setFaviconSrc('/favicon.ico');

            const html = template.dump();

            expect(html).toContain('<link rel="icon" type="image/x-icon" href="/favicon.ico">');
        });

        it('renders no favicon link when no source is set', () => {
            const template = new Template('index.html' as RelativePath, 'en');

            const html = template.dump();

            expect(html).not.toContain('rel="icon"');
        });
    });
});
