import {access, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'node-html-parser';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';

import {TestAdapter} from '../fixtures';
import {resolvePageResources} from '../fixtures/html';

describe('Local search publication paths', () => {
    let workspace: string;

    beforeAll(async () => {
        workspace = await realpath(await mkdtemp(join(tmpdir(), 'diplodoc-search-base-')));
    });

    afterAll(async () => {
        await rm(workspace, {recursive: true, force: true});
    });

    const deployments = [
        {name: 'absolute base', baseHref: 'https://example.com/help/docs/'},
        {name: 'relative base under a prefix', baseHref: undefined},
        {
            name: 'relative base at the origin root',
            baseHref: undefined,
            root: 'https://example.com/',
        },
    ];

    const cases = deployments.flatMap((deployment) =>
        [false, true].map((skipHtmlExtension) => ({...deployment, skipHtmlExtension})),
    );

    it.each(cases)(
        'loads emitted resources with $name (skipHtmlExtension=$skipHtmlExtension)',
        async (deployment) => {
            const {skipHtmlExtension} = deployment;
            const directory = await mkdtemp(join(workspace, 'case-'));
            const input = join(directory, 'input');
            const output = join(directory, 'output');
            const root = deployment.root || 'https://example.com/help/docs/';

            await mkdir(join(input, 'docs'), {recursive: true});
            await writeFile(
                join(input, '.yfm'),
                [
                    'lang: en',
                    'search:',
                    '  provider: local',
                    ...(deployment.baseHref ? [`baseHref: ${deployment.baseHref}`] : []),
                ].join('\n'),
            );
            await writeFile(join(input, 'toc.yaml'), 'href: docs/page.md\n');
            await writeFile(join(input, 'docs/page.md'), '# Searchable page\n\nContent.\n');

            await TestAdapter.testBuildPass(input, output, {
                md2md: false,
                args: skipHtmlExtension ? '--skip-html-extension' : '',
            });

            const searchPath = `_search/en/${skipHtmlExtension ? '' : 'index.html'}`;
            const html = await readFile(join(output, '_search/en/index.html'), 'utf8');
            const {scripts, links} = resolvePageResources(html, new URL(searchPath, root));

            expect(scripts.length).toBeGreaterThan(0);
            expect(links.length).toBeGreaterThan(0);

            for (const url of [...scripts, ...links]) {
                expect(url.href.startsWith(root), url.href).toBe(true);
                await access(join(output, url.pathname.slice(new URL(root).pathname.length)));
            }

            const resources = scripts.filter((url) => url.pathname.endsWith('-resources.js'));
            expect(resources).toHaveLength(1);
            expect(scripts.indexOf(resources[0])).toBeLessThan(
                scripts.findIndex((url) => url.pathname.includes('/_bundle/')),
            );

            const page = await readFile(join(output, 'docs/page.html'), 'utf8');
            const expected = new URL(searchPath, root);

            for (const [source, url] of [
                [page, new URL('docs/page.html', root)],
                [html, expected],
            ] as const) {
                const document = parse(source);
                expect(document.querySelector('html[data-client-renderer="new-cli"]')).toBeTruthy();
                expect(document.querySelector('script#diplodoc-state')).toBeNull();
                const form = document.querySelector('form[role="search"]');
                const base = document.querySelector('base')?.getAttribute('href');
                const action = form?.getAttribute('action');

                expect(form?.getAttribute('method')).toBe('get');
                expect(form?.querySelector('input[name="query"]')).toBeTruthy();
                if (!base || !action) throw new Error('Missing publication base or search action');

                const publication = new URL(base, url);
                expect(publication.href).toBe(root);
                expect(new URL(action, publication).href).toBe(expected.href);

                const payload = document.querySelector('script#diplodoc-app-state')?.rawText;
                if (!payload) throw new Error('Missing shared client state');
                const {search} = JSON.parse(payload)['cli.document'];
                expect(search.link).toBe(searchPath);
                for (const path of [search.worker, search.api]) {
                    expect(new URL(path, publication).origin).toBe(url.origin);
                    await access(join(output, path));
                }
            }
        },
    );
});
