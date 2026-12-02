import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {load} from 'js-yaml';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {TestAdapter} from '../fixtures';

describe('TOC navigation from YAML fragments', () => {
    let root: string;
    let input: string;

    beforeEach(() => {
        root = realpathSync.native(mkdtempSync(join(tmpdir(), 'diplodoc-toc-')));
        input = join(root, 'input');
        mkdirSync(join(input, 'shared'), {recursive: true});
    });

    afterEach(() => rmSync(root, {recursive: true, force: true}));

    it('expands shared navigation for each TOC in Markdown and static builds', async () => {
        writeFileSync(join(input, 'shared/header.yaml'), 'leftItems: !include links.yaml');
        writeFileSync(
            join(input, 'shared/links.yaml'),
            [
                '- {type: link, text: "{{section}}", url: ru/help/}',
                '- {type: link, text: Hidden, when: false, url: hidden/}',
                '- type: dropdown',
                '  items: [{type: link, text: External, url: "https://example.org/"}]',
            ].join('\n'),
        );
        const footer = {menuItems: [{text: 'Help', url: 'ru/help/'}]};
        writeFileSync(join(input, 'shared/footer.yaml'), JSON.stringify(footer));

        for (const [dir, prefix] of [
            ['ru', '..'],
            ['ru/guide', '../..'],
        ]) {
            mkdirSync(join(input, dir), {recursive: true});
            writeFileSync(join(input, dir, 'presets.yaml'), 'default:\n  section: ' + dir);
            writeFileSync(join(input, dir, 'index.md'), '# Home');
            writeFileSync(
                join(input, dir, 'toc.yaml'),
                [
                    'navigation:',
                    `  header: !include ${prefix}/shared/header.yaml`,
                    `  footer: !include ${prefix}/shared/footer.yaml`,
                    'items: [{name: Home, href: index.md}]',
                ].join('\n'),
            );
        }

        const output = join(root, 'output');
        await TestAdapter.testBuildPass(input, output, {});
        for (const dir of ['ru', 'ru/guide']) {
            const expected = {
                navigation: {
                    header: {
                        leftItems: [
                            {type: 'link', text: dir, url: 'ru/help/'},
                            {
                                type: 'dropdown',
                                items: [
                                    {type: 'link', text: 'External', url: 'https://example.org/'},
                                ],
                            },
                        ],
                    },
                    footer,
                },
            };
            const md = readFileSync(join(output, dir, 'toc.yaml'), 'utf8');
            const js = readFileSync(join(output + '-html', dir, 'toc.js'), 'utf8');
            expect(load(md)).toMatchObject(expected);
            expect(
                JSON.parse(
                    js
                        .slice(js.indexOf('=') + 1)
                        .trim()
                        .replace(/;$/, ''),
                ),
            ).toMatchObject(expected);
        }
    });

    it('rejects a fragment outside the input directory', async () => {
        writeFileSync(join(root, 'outside.yaml'), 'leftItems: []');
        writeFileSync(join(input, 'toc.yaml'), 'navigation:\n  header: !include ../outside.yaml');
        const result = await TestAdapter.runner.runRaw(['-i', input, '-o', join(root, 'output')]);
        expect(result.code).not.toBe(0);
        expect(result.stderr).toContain('outside the project directory');
    });
});
