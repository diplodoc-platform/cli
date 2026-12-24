import {join} from 'node:path';
import {parse} from 'node-html-parser';
import {describe, expect, it, vi} from 'vitest';

import {normalizePath} from '~/core/utils';

import {run, runBuild, setupBuild} from '../../__tests__';

describe('Single-page output', () => {
    it.each(['', '--skip-html-extension --static-content'])(
        'uses the same renderer for the standalone pages and their aggregate (%s)',
        async (flags) => {
            const build = setupBuild({
                globs: {'**/toc.yaml': [normalizePath('ru/toc.yaml')]},
                files: {
                    'ru/toc.yaml':
                        'title: Book\nitems: [{name: Home, href: index.md}, {name: Guide, href: guide.md}]',
                    'ru/index.md': '# Home\n\nFirst chapter',
                    'ru/guide.md': '# Guide\n\nSecond chapter',
                },
            });

            await runBuild(
                `-i /dev/null/input -o /dev/null/output -f html --single-page ${flags}`,
                build,
            );
            const current = run(build);
            const writes = vi.mocked(current.write);
            const read = (file: string) => {
                const results = writes.mock.calls.filter(
                    ([path]) => path === join(current.output, 'ru', file),
                );
                expect(results).toHaveLength(1);
                return String(results[0][1]);
            };

            for (const file of ['index.html', 'guide.html', 'single-page.html']) {
                const html = read(file);
                expect(html).toContain('data-client-renderer="new-cli"');
                expect(html).not.toContain('single-page-toc.js');
            }

            const html = read('single-page.html');
            const page = parse(html);
            const body = page.querySelector('article > [data-article-content]');
            expect(body?.innerText).toContain('First chapter');
            expect(body?.innerText).toContain('Second chapter');
            const url = flags ? 'ru/single-page' : 'ru/single-page.html';
            expect(page.querySelector(`nav a[href="${url}#ru_index"]`)).toBeTruthy();
            expect(page.querySelector(`nav a[href="${url}#ru_guide"]`)).toBeTruthy();
            expect(body?.querySelector('#ru_index')).toBeTruthy();
            expect(body?.querySelector('#ru_guide')).toBeTruthy();
            if (flags) {
                expect(html.match(/Second chapter/g)).toHaveLength(1);
            }

            const exported = JSON.parse(read('single-page.json'));
            expect(exported.data.toc.items[1].href).toBe(flags ? 'ru/guide' : 'ru/guide.html');
        },
    );
});
