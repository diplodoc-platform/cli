import {describe, expect, it} from 'vitest';
import MarkdownIt from 'markdown-it';
import file from '@diplodoc/transform/lib/plugins/file';

import includes from './includes';
import includesDetect from './includes-detect';
import linksPlugin from './links';

const log = {error: () => {}, warn: () => {}, info: () => {}};

const ENTRIES = ['index.md', 'sub/page2.md', 'sub/page3.md'];

const INCLUDED_FILES = {'sub/page2.md': '[Go to page 3](page3.md)\n'} as Record<string, string>;

function createLinksOptions() {
    return {
        path: 'index.md',
        root: '',
        directoryPath: '',
        log,
        existsInProject: (path: string) => ENTRIES.includes(path),
        entries: ENTRIES,
        resolveAnchorPage: (path: NormalizedPath) => {
            return path.endsWith('.md') && ENTRIES.includes(path) ? path : null;
        },
    };
}

describe('Links inside included content', () => {
    it('should resolve a relative link inside an included file against the included file', () => {
        const md = new MarkdownIt({html: true});
        md.use(file);
        md.use(includesDetect, {path: 'index.md', files: INCLUDED_FILES, log});
        md.use(includes, {path: 'index.md', files: INCLUDED_FILES, log});
        md.use(linksPlugin, createLinksOptions());

        const html = md.render('# Main\n\n{% include [page2](sub/page2.md) %}', {
            path: 'index.md',
        });

        expect(html).toContain('href="sub/page3.html"');
        expect(html).not.toContain('href="page3.html"');
    });

    it('should resolve a link tagged with the included file against that file', () => {
        const md = new MarkdownIt({html: true});
        md.use(file);
        md.use(linksPlugin, createLinksOptions());

        // Simulate the includes plugin: it tags every token from an included
        // file with meta.sourceFile = the included file's path.
        md.core.ruler.before('links', 'test-include-source', (state) => {
            for (const token of state.tokens) {
                if (token.type !== 'inline' || !token.children) {
                    continue;
                }

                for (const child of token.children) {
                    if (child.type === 'link_open') {
                        child.meta = {...child.meta, sourceFile: 'sub/page2.md'};
                    }
                }
            }
        });

        const html = md.render('[Go to page 3](page3.md)');

        expect(html).toContain('href="sub/page3.html"');
        expect(html).not.toContain('href="page3.html"');
    });
});
