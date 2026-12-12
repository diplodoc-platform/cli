import {describe, expect, it} from 'vitest';

import {createCliManifest} from './assets';

describe('CLI browser manifest', () => {
    it('namespaces browser entry and all CSS without relying on a BFF', () => {
        expect(
            createCliManifest({
                'src/browser.tsx': {
                    isEntry: true,
                    file: 'assets/browser-ab.js',
                    css: ['assets/style.css'],
                    imports: ['vendor'],
                },
                vendor: {file: 'assets/vendor-cd.js', css: ['assets/style.css']},
            }),
        ).toEqual({
            styles: [{rel: 'stylesheet', href: '_bundle/new-client/assets/style.css'}],
            preload: [],
            headScripts: [],
            bodyScripts: [{type: 'module', src: '_bundle/new-client/assets/browser-ab.js'}],
        });
    });

    it('preserves lazy article feature styles and adds only the selected renderer in dependency order', () => {
        const chunks = {
            app: {
                isEntry: true,
                file: 'app.js',
                css: ['app.css'],
                imports: ['base'],
                dynamicImports: ['leading', 'constructor', 'gallery', 'math', 'diagram', 'tabs'],
            },
            base: {file: 'base.js', css: ['base.css']},
            gallery: {file: 'gallery.js', imports: ['leading', 'common'], css: ['gallery.css']},
            math: {file: 'math.js', dynamicImports: ['katex']},
            katex: {file: 'katex.js', css: ['katex.css']},
            diagram: {file: 'diagram.js', name: 'render-mermaid', css: ['zoom.css']},
            tabs: {file: 'tabs.js', css: ['tabs.css']},
            common: {
                file: 'common.js',
                imports: ['base', 'gallery'],
                css: ['base.css', 'common.css'],
            },
            leading: {
                file: 'leading.js',
                name: 'leading-content',
                imports: ['common'],
                css: ['leading.css'],
            },
            constructor: {
                file: 'constructor.js',
                name: 'constructor-content',
                imports: ['common'],
                css: ['constructor.css'],
                dynamicImports: ['slider'],
            },
            slider: {file: 'slider.js', css: ['slider.css']},
            unrelated: {file: 'unrelated.css'},
        };
        const styles = (kind?: 'leading' | 'constructor') =>
            createCliManifest(chunks, kind).styles.map(({href}) =>
                href?.replace('_bundle/new-client/', ''),
            );
        const articleStyles = [
            'base.css',
            'app.css',
            'common.css',
            'gallery.css',
            'tabs.css',
            'katex.css',
        ];

        expect(styles()).toEqual(articleStyles);
        expect(styles('leading')).toEqual([...articleStyles, 'leading.css']);
        expect(styles('constructor')).toEqual([...articleStyles, 'constructor.css', 'slider.css']);
    });

    it('rejects missing artifacts and paths escaping the namespace', () => {
        expect(() => createCliManifest({})).toThrow('no entry');
        expect(() => createCliManifest({entry: {isEntry: true, file: '../server.js'}})).toThrow(
            'invalid browser asset',
        );
        expect(() => createCliManifest({entry: {isEntry: true, file: 'app.js'}})).toThrow(
            'no stylesheet',
        );
    });

    it('loads the standalone CSS record emitted by the actual Vite build and chooses the JS entry', () => {
        const manifest = createCliManifest({
            'style.css': {file: 'assets/style-hash.css', isEntry: true},
            'src/browser.tsx': {file: 'assets/browser-hash.js', isEntry: true},
            runtime: {file: 'assets/runtime-hash.js'},
        });
        expect(manifest.styles).toEqual([
            {rel: 'stylesheet', href: '_bundle/new-client/assets/style-hash.css'},
        ]);
        expect(manifest.bodyScripts).toEqual([
            {type: 'module', src: '_bundle/new-client/assets/browser-hash.js'},
        ]);
    });

    it('leaves imported chunks to ESM instead of hoisting relative preloads ahead of base', () => {
        expect(
            createCliManifest({
                entry: {
                    isEntry: true,
                    file: 'assets/browser.js',
                    css: ['assets/style.css'],
                    imports: ['chunk'],
                },
                chunk: {file: 'assets/chunk.js'},
            }).preload,
        ).toEqual([]);
    });
});
