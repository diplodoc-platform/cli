import type {Run} from '~/commands/build';
import type {PageState} from '../../../services/entry/types';

import {join} from 'node:path';
import {parse} from 'node-html-parser';
import {describe, expect, it, vi} from 'vitest';

import {getHooks as getBaseHooks} from '~/core/program';
import {normalizePath} from '~/core/utils';
import {getHooks as getVcsHooks} from '~/core/vcs';

import {run, runBuild, setupBuild} from '../../../__tests__';
import {getHooks as getEntryHooks} from '../../../services/entry';

import * as adapter from './adapter';
import {readArticleByline} from './article-byline';

const toc = {id: 'book', path: normalizePath('en/toc.yaml')};
const enabled = {enabled: true, ignore: []};
const config = {authors: enabled, contributors: enabled, vcsPath: enabled};
const editHref = 'https://code.example.org/edit/guide';
const edit = {vcsUrl: editHref, vcsType: 'github'};
const author = {
    name: 'Alice',
    login: 'private-alias',
    email: 'private-email',
    url: 'https://example.org/alice',
    avatar: '/alice.png',
    extra: 'private-extra',
};
const contributor = {...author, name: '', login: 'bob', url: '/bob', avatar: ''};
const people = {
    author: {name: author.name, url: author.url, avatar: author.avatar},
    contributors: [{login: 'bob', url: contributor.url}],
};

function page(meta: Hash = {}, data: Hash = {}, viewerInterface: Hash = {}): PageState {
    return {
        lang: 'en',
        langs: ['en'],
        analytics: {},
        router: {base: '../', depth: 1, pathname: normalizePath('en/guide')},
        data: {leading: false, title: 'Guide', html: '', headings: [], meta, ...data},
        viewerInterface,
    };
}

describe('static article byline', () => {
    it('projects only display fields and ignores incomplete records', () => {
        const state = page({
            author,
            contributors: [null, {}, 'raw', {email: 'private'}, {...contributor, name: null}],
        });
        expect(readArticleByline(state, toc, config)).toStrictEqual(people);
        expect(readArticleByline(page(), toc, config)).toStrictEqual({});
        expect(
            readArticleByline(page({author: 'login', contributors: {}}), toc, config),
        ).toStrictEqual({});
    });

    it('respects independent build flags and the final interface settings', () => {
        const meta = {author, contributors: [contributor]};
        const state = page(meta, edit);
        const disabled = {...enabled, enabled: false};
        expect(readArticleByline(state, toc, {...config, authors: disabled})).toEqual({
            contributors: people.contributors,
            editHref,
        });
        expect(readArticleByline(state, toc, {...config, contributors: disabled})).toEqual({
            author: people.author,
            editHref,
        });
        expect(readArticleByline(state, toc, {...config, vcsPath: disabled})).toEqual(people);
        expect(
            readArticleByline(page(meta, edit, {edit: false, contributors: false}), toc, config),
        ).toEqual({});
        expect(readArticleByline(page(meta, {...edit, leading: true}), toc, config)).toEqual({});
    });

    it('requires a resolved page URL and VCS type with editing allowed by both page and TOC', () => {
        const meta = {
            vcsPath: 'private/file.md',
            sourcePath: 'private/other.md',
            ...edit,
            editHref,
        };
        expect(readArticleByline(page(meta), toc, config)).toEqual({});
        expect(readArticleByline(page(meta, {vcsUrl: editHref}), toc, config)).toEqual({});
        expect(readArticleByline(page({}, {...edit, vcsType: 'arcanum'}), toc, config)).toEqual({
            editHref,
        });
        for (const restriction of [
            {editable: false},
            {stage: 'preview'},
            {stage: 'tech-preview'},
        ]) {
            expect(readArticleByline(page(restriction, edit), toc, config)).toEqual({});
            expect(readArticleByline(page({}, edit), {...toc, ...restriction}, config)).toEqual({});
        }
    });

    it.each([
        ' java\nscript:alert(1)',
        'data:text/html,private',
        'file:///private/file',
        '//private.example.org',
        '/\\private.example.org',
        'https://user:private@example.org',
        'https://example.org/edit?access_token=private',
        'https://example.org/#access_token=private',
        'https://[invalid',
    ])('discards unsafe links while keeping the name (%s)', (url) => {
        const state = page({author: {...author, url, avatar: url}}, {...edit, vcsUrl: url});
        expect(readArticleByline(state, toc, config)).toStrictEqual({author: {name: 'Alice'}});
    });
});

async function publish(
    content: string,
    format: 'html' | 'md',
    flags: string,
    destination?: typeof edit,
) {
    const build = setupBuild({
        globs: {'**/toc.yaml': [toc.path]},
        files: {
            [toc.path]: 'title: Book\nitems:\n  - {name: Guide, href: guide.md}',
            'en/guide.md': content,
        },
    });
    getBaseHooks<Run>(build).BeforeAnyRun.tap('Byline', (current) => {
        getVcsHooks(current.vcs).VcsConnector.tap('Byline', () => ({
            getBase: async () => normalizePath('.'),
            getData: () => ({authors: {}, contributors: {}, mtimes: {}}),
            setData() {},
            getAuthorByPath: async () => author,
            getContributorsByPath: async () => [contributor],
            getModifiedTimeByPath: async () => null,
            getUserByLogin: async () => null,
        }));
        if (destination) {
            getEntryHooks(current.entry).State.tap('Byline', (state) => {
                Object.assign(state.data, destination);
            });
        }
    });

    await runBuild(`-i /dev/null/input -o /dev/null/output -f ${format} ${flags}`, build);
    const current = run(build);
    const output = join(current.output, 'en', `guide.${format}`);
    const written = vi.mocked(current.write).mock.calls.find(([file]) => file === output);
    expect(written).toBeDefined();
    return String(written?.[1]);
}

describe('article publication', () => {
    const content = `---
vcsPath: private-original.md
sourcePath: private-source.md
vcsUrl: private-meta
vcsType: github
editHref: private-edit
metadata:
  - {name: custom, property: vcsToken, content: private-field}
---
# Guide

Body`;
    const flags = '--authors --contributors';

    it.each(['html', 'md'] as const)('publishes the same safe source via %s', async (format) => {
        const source = vi.spyOn(adapter, 'articleSource');
        try {
            const first = await publish(content, format, '--vcs ' + flags, edit);
            const html = format === 'html' ? first : await publish(first, 'html', '', edit);
            expect(source).toHaveReturnedWith(
                expect.objectContaining({...people, editHref, tocTitle: 'Book'}),
            );
            expect(JSON.stringify(source.mock.results[0].value)).not.toMatch(
                /private-|vcsPath|sourcePath|vcsUrl|vcsType/,
            );
            expect(html).not.toMatch(/private-|vcsPath|sourcePath|vcsUrl|vcsType/);
            const document = parse(html);
            expect(document.querySelector('article')?.text).toContain('Body');
            expect(document.querySelector('a[href="https://example.org/alice"]')?.text).toContain(
                'Alice',
            );
            expect(document.querySelector('a[href="/bob"]')?.text).toContain('bob');
            expect(document.querySelector(`a[href="${editHref}"]`)).not.toBeNull();
            const state = document.querySelector('#diplodoc-app-state');
            expect(state).not.toBeNull();
            expect(state?.text).not.toMatch(/Alice|bob|alice\.png/);
            expect(JSON.parse(state?.text ?? '{}')['cli.document']).toMatchObject({
                editHref,
                tocTitle: 'Book',
            });
        } finally {
            source.mockRestore();
        }
    });

    it('keeps credits from Markdown without enabling history collection', async () => {
        const source = vi.spyOn(adapter, 'articleSource');
        try {
            const html = await publish(
                `---
author: {name: Alice, email: private-email}
contributors: [{login: bob, url: /bob}]
---
# Guide`,
                'html',
                '',
            );
            expect(source).toHaveReturnedWith(
                expect.objectContaining({
                    author: {name: 'Alice'},
                    contributors: people.contributors,
                }),
            );
            expect(html).not.toContain('private-email');
        } finally {
            source.mockRestore();
        }
    });

    it('omits metadata when all three options are disabled on the HTML pass', async () => {
        const md = await publish(content, 'md', '--vcs ' + flags);
        const source = vi.spyOn(adapter, 'articleSource');
        try {
            const html = await publish(
                md,
                'html',
                '--no-authors --no-contributors --no-vcs-path',
                edit,
            );
            expect(source).toHaveReturnedTimes(1);
            const article = source.mock.results[0].value;
            for (const key of ['author', 'contributors', 'editHref']) {
                expect(article).not.toHaveProperty(key);
            }
            expect(html).not.toMatch(/Alice|bob|private-|edit\/guide/);
        } finally {
            source.mockRestore();
        }
    });

    it('never promotes front matter or source paths to an edit link without a State hook', async () => {
        const html = await publish(content, 'html', flags);
        expect(html).not.toMatch(/private-|vcsUrl|vcsType|editHref|edit\/guide/);
        expect(parse(html).querySelector('article')?.text).toContain('Body');
    });

    it('removes unsafe URLs and private fields from the entire document', async () => {
        const input = `---
author: {name: Alice, url: 'https://private-user@example.org', email: private-email}
contributors:
  - {login: bob, avatar: 'data:text/html,private-avatar', url: 'javascript:private()'}
---
# Guide`;
        const html = await publish(input, 'html', flags, {
            ...edit,
            vcsUrl: 'https://example.org/?token=private-value',
        });
        expect(html).not.toMatch(/private-|javascript:private/);
        expect(parse(html).querySelector('article h1')?.text).toContain('Guide');
    });
});
