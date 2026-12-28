import type {BuildRun, EntryInfo} from '@diplodoc/cli';
import type {Toc} from '@diplodoc/cli/lib/toc';

import {join} from 'node:path';
import {describe, expect, it, vi} from 'vitest';

import {LocalSearchProvider} from './provider';

function setupProvider(tocs: Toc[] = []) {
    const files = new Map<string, string>();
    const run = {
        config: {skipHtmlExtension: false},
        toc: {tocs},
        assetsPath: 'assets',
        output: 'output',
        search: {page: vi.fn()},
        copy: vi.fn(),
        write: (path: string, content: string) => files.set(path, content),
    };
    const provider = new LocalSearchProvider(run as unknown as BuildRun, {
        enabled: true,
        tolerance: 2,
        confidence: 'phrased',
    });

    function resources(lang: string) {
        const path = join(run.output, provider.resourcesLink(lang));
        const script = files.get(path) || '';
        const payload = script.match(/(?:^|\n)window\.__DATA__\.search\.resources = (.+);$/u)?.[1];
        if (!payload) throw new Error('Missing local search resources');
        return JSON.parse(payload);
    }

    return {provider, resources};
}

describe('LocalSearchProvider config', () => {
    it('exposes an empty tags list in search page config', () => {
        const {provider} = setupProvider();

        expect(provider.config('en')).toHaveProperty('tags', []);
    });

    it('exposes tags only in search page config', async () => {
        const {provider} = setupProvider();

        await provider.add('page.md', 'en', {
            html: '<p>Page</p>',
            meta: {tags: ['info', '_internal']},
            title: 'Page',
        } as EntryInfo);

        expect(provider.config('en')).toMatchObject({tags: ['info']});
        expect(provider.config('en', false)).toHaveProperty('tags', []);
    });

    it('publishes only indexed groups for each language in TOC order', async () => {
        const {provider, resources} = setupProvider([
            {
                path: 'toc.yaml',
                items: [
                    {name: 'Disk', searchGroup: true, href: 'disk.md'},
                    {name: 'Hidden', searchGroup: true, href: 'hidden.md'},
                    {name: 'Mail', searchGroup: true, href: 'mail.md'},
                    {name: 'Disque', searchGroup: true, href: 'fr/disk.md'},
                ],
            } as Toc,
        ]);
        const page = {html: '<p>Page</p>', title: 'Page'} as EntryInfo;

        await provider.add('mail.md', 'en', page);
        await provider.add('disk.md', 'en', page);
        await provider.add('fr/disk.md', 'fr', page);
        await provider.add('index.md', 'de', page);
        await provider.release();

        expect(resources('en').groups).toEqual([
            {value: expect.any(String), title: 'Disk'},
            {value: expect.any(String), title: 'Mail'},
        ]);
        expect(resources('fr').groups).toEqual([{value: expect.any(String), title: 'Disque'}]);
        expect(resources('de')).not.toHaveProperty('groups');
    });

    it('omits groups for publications without markers', async () => {
        const {provider, resources} = setupProvider();

        await provider.add('page.md', 'en', {html: '<p>Page</p>', title: 'Page'} as EntryInfo);
        await provider.release();

        expect(resources('en')).not.toHaveProperty('groups');
    });
});
