import type {StaticArticleSource} from '@diplodoc/client/static';
import type {Heading} from '@diplodoc/transform/types';
import type {EntryData} from '~/commands/build';
import type {Toc} from '~/core/toc';
import type {PageState} from '../../../services/entry/types';
import type {ArticleByline, BylineConfig} from './article-byline';

import {posix} from 'node:path';
import {sanitize} from '@diplodoc/transform/sanitize';

import {getPublicMeta} from '~/core/meta';
import {own} from '~/core/utils';

import {readArticleByline} from './article-byline';
import {projectStylesheetHref} from './project-styles';
import {UnsupportedPageError} from './unsupported-page';

function resourceList(resources: unknown, key: string): string[] {
    if (!resources || typeof resources !== 'object') {
        return [];
    }
    const value: unknown = Reflect.get(resources, key);
    return Array.isArray(value)
        ? value.filter((item): item is string => typeof item === 'string')
        : [];
}

function isResourceUrl(value: string) {
    try {
        const url = new URL(value, 'https://static.invalid/');
        return (
            Boolean(value.trim()) &&
            ['https:', 'http:'].includes(url.protocol) &&
            !url.username &&
            !url.password
        );
    } catch {
        return false;
    }
}

export function assertSupportedResources(
    resources: unknown,
    owner: string,
    generated?: unknown,
    projectStyles: readonly string[] = [],
    allowCustom = false,
): void {
    if (!resources || typeof resources !== 'object') {
        return;
    }

    for (const key of ['style', 'script']) {
        const value: unknown = Reflect.get(resources, key);
        const allowed = resourceList(generated, key);
        if (key === 'style') {
            allowed.push(...projectStyles);
        }

        if (
            Array.isArray(value) &&
            value.some(
                (item: unknown) =>
                    typeof item !== 'string' ||
                    (!allowed.includes(item) && !(allowCustom && isResourceUrl(item))),
            )
        ) {
            throw new UnsupportedPageError(`custom ${key} resources (${owner})`);
        }
    }
}

export function articleStyles(
    entry: EntryData,
    projectStyles: readonly string[],
    allowCustom = false,
): string[] {
    const compilerStyles = resourceList(entry.info.meta, 'style');

    return resourceList(entry.meta, 'style')
        .filter(
            (style) =>
                allowCustom || compilerStyles.includes(style) || projectStyles.includes(style),
        )
        .map((style) => (projectStyles.includes(style) ? projectStylesheetHref(style) : style));
}

export function documentBaseHref(outputPath: string, configuredBase?: string): string {
    if (configuredBase) {
        const url = new URL(configuredBase, 'https://static.invalid/');
        if (!['http:', 'https:'].includes(url.protocol) || !configuredBase.endsWith('/')) {
            throw new UnsupportedPageError(
                'baseHref must be an HTTP(S) or relative publication root ending with /',
            );
        }
        return configuredBase;
    }

    const directory = posix.dirname(outputPath);
    return directory === '.' ? './' : '../'.repeat(directory.split('/').length);
}

// Transform leaves an empty fragment for headings without an id. Keep their linked
// descendants in reading order without creating a link to the top of the page.
function linkedHeadings(headings: Heading[]): Heading[] {
    return headings.flatMap((heading) => {
        const items = heading.items && linkedHeadings(heading.items);
        if (!/#./u.test(heading.href)) {
            return items ?? [];
        }

        return items ? {...heading, items} : heading;
    });
}

type Breadcrumb = {name: string; url?: string};

// Only an explicit trail from a publisher belongs here. A nested TOC alone
// did not enable article breadcrumbs in v5.
function articleBreadcrumbs(value: unknown): Breadcrumb[] | undefined {
    if (!Array.isArray(value) || value.length < 2) return undefined;

    const trail: Breadcrumb[] = [];
    for (const item of value) {
        if (typeof item?.name !== 'string' || !item.name.trim()) return undefined;
        const {name, url} = item;
        trail.push(typeof url === 'string' && isResourceUrl(url) ? {name, url} : {name});
    }

    return trail;
}

export function articleSource(
    state: PageState,
    entry: EntryData,
    toc: Toc,
    path: string,
    metadata: StaticArticleSource['metadata'],
    bylineConfig?: BylineConfig,
): StaticArticleSource & ArticleByline & {tocTitle?: string; breadcrumbs?: Breadcrumb[]} {
    const {title, headings} = state.data;
    const {stage, noIndex, tags} = getPublicMeta(state.data.meta);
    const {toc: requestedToc, gallery} = state.viewerInterface ?? {};
    const showToc = own(toc, 'hidden') && toc.hidden === true ? false : requestedToc;

    return {
        path,
        title,
        // Transform extracts a formatted heading separately from the article body.
        headingHtml: entry.info.title ? sanitize(entry.info.title) : undefined,
        // A print preview includes title and ending pages absent from the generator state.
        html: entry.type === 'md' ? entry.content.toString() : '',
        headings: headings && linkedHeadings(headings),
        toc: toc.items,
        tocTitle: typeof toc.title === 'string' ? toc.title : undefined,
        breadcrumbs: state.data.leading ? undefined : articleBreadcrumbs(state.data.breadcrumbs),
        showToc: typeof showToc === 'boolean' ? showToc : undefined,
        galleryEnabled: typeof gallery === 'boolean' ? gallery : undefined,
        stage: typeof stage === 'string' ? stage : undefined,
        ...(bylineConfig && readArticleByline(state, toc, bylineConfig)),
        metadata: {...metadata, noIndex: noIndex === true, tags},
    };
}

/** The watch server identifies an entry by its source path, independent of the publication base. */
export function watchUrl(path: string): string {
    const url = new URL('http://localhost:3000/update');
    url.searchParams.set('page', path);

    return url.href;
}
