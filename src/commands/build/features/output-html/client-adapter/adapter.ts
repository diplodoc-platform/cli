import type {
    ArticleAlternate,
    ArticleHeading,
    ArticlePageData,
    StructuredPage,
    TocItem,
} from '@diplodoc/client/ui';

import {posix} from 'node:path';
import {type DefaultTreeAdapterMap, parseFragment} from 'parse5';
import {sanitize} from '@diplodoc/transform/sanitize';
import {readArticleOpenGraph} from '@diplodoc/client/article-metadata';

import {getPublicMeta} from '~/core/meta';

import {qualifyFragmentLinks} from './fragment-links';
import {projectStylesheetHref} from './project-styles';
import {UnsupportedPageError} from './unsupported-page';

interface PreparedHeading {
    readonly title: string;
    readonly href: string;
    readonly level: number;
    readonly items?: readonly PreparedHeading[];
}

export interface PreparedCliEntry {
    readonly type: 'md' | 'yaml';
    readonly path: string;
    readonly content: {toString(): string};
    readonly info: {
        readonly meta?: unknown;
        readonly title?: string;
        readonly headings?: readonly PreparedHeading[];
    };
    readonly meta: Readonly<Record<string, unknown>> & {readonly tags?: string[]};
}

export interface PreparedCliToc {
    readonly title?: string;
    readonly items?: readonly PreparedCliTocItem[];
}

export interface PreparedCliTocItem {
    readonly id: string;
    readonly name: string;
    readonly href?: string;
    readonly hidden?: boolean;
    readonly items?: readonly PreparedCliTocItem[];
}

function definedProps<T extends object>(props: T): T {
    return Object.fromEntries(
        Object.entries(props).filter(([, value]) => value !== undefined),
    ) as T;
}

export function plainText(html: string): string {
    function visit(node: DefaultTreeAdapterMap['node']): string {
        if (node.nodeName === '#text') {
            return (node as DefaultTreeAdapterMap['textNode']).value;
        }

        return 'childNodes' in node ? node.childNodes.map(visit).join('') : '';
    }

    return visit(parseFragment(html));
}

function escapeText(text: string): string {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function stringValue(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
}

function decodeFragment(fragment: string): string {
    try {
        return decodeURIComponent(fragment);
    } catch {
        return fragment;
    }
}

function alternateLinks(value: unknown): ArticleAlternate[] {
    if (!Array.isArray(value)) {
        return [];
    }

    return value.flatMap((item: unknown) => {
        if (
            !item ||
            typeof item !== 'object' ||
            !('href' in item) ||
            typeof item.href !== 'string'
        ) {
            return [];
        }
        if ('rel' in item && item.rel !== 'alternate') {
            return [];
        }

        return [
            definedProps({
                href: item.href,
                hrefLang: 'hreflang' in item ? stringValue(item.hreflang) : undefined,
                type: 'type' in item ? stringValue(item.type) : undefined,
                title: 'title' in item ? stringValue(item.title) : undefined,
            }),
        ];
    });
}

function robotsValue(meta: Readonly<Record<string, unknown>>): string | undefined {
    if (meta.noIndex === true) {
        return 'noindex';
    }
    if (!Array.isArray(meta.metadata)) {
        return undefined;
    }

    for (const item of meta.metadata) {
        if (item && typeof item === 'object' && item.name === 'robots') {
            return stringValue(item.content);
        }
    }

    return undefined;
}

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
    entry: PreparedCliEntry,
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

function readInterfaceFlag(
    pageInterface: unknown,
    key: 'toc' | 'gallery',
    fallback: boolean,
): boolean {
    if (!pageInterface || typeof pageInterface !== 'object') {
        return fallback;
    }

    const value: unknown = Reflect.get(pageInterface, key);

    return typeof value === 'boolean' ? value : fallback;
}

function cliPageTitle(entry: PreparedCliEntry, structuredPage?: StructuredPage): string {
    const leadingTitle = structuredPage?.kind === 'leading' ? structuredPage.data.title : undefined;
    return plainText(leadingTitle || entry.info.title || stringValue(entry.meta.title) || '');
}

interface CliPageOptions {
    readonly showToc?: boolean;
    readonly headings?: readonly PreparedHeading[];
    readonly allowCustomResources?: boolean;
    readonly projectStyles?: readonly string[];
    readonly galleryEnabled?: boolean;
    readonly structuredPage?: StructuredPage;
    readonly outputPath?: string;
    readonly documentTitle?: string;
}

export function adaptCliArticle(
    entry: PreparedCliEntry,
    toc: PreparedCliToc,
    options: CliPageOptions = {},
): ArticlePageData {
    const {structuredPage, projectStyles = []} = options;
    if (entry.type === 'yaml' && !structuredPage) {
        throw new Error(`new-client-cli: unsupported structured page ${entry.path}`);
    }

    // Nested front matter is metadata, not an executable resource list.
    assertSupportedResources(
        entry.meta,
        entry.path,
        entry.info.meta,
        projectStyles,
        options.allowCustomResources,
    );

    const outputPath = options.outputPath ?? entry.path.replace(/\.(?:md|ya?ml)$/u, '.html');
    const title = cliPageTitle(entry, structuredPage);
    const headTitle = plainText(stringValue(entry.meta.title) || title);
    // Transform groups subheadings under their parent. The reader needs document order.
    function mapHeadings(headings: readonly PreparedHeading[]): ArticleHeading[] {
        return headings.flatMap((heading) => {
            if (!Number.isInteger(heading.level) || heading.level < 1 || heading.level > 6) {
                throw new UnsupportedPageError(`invalid heading level in ${entry.path}`);
            }
            const fragment = heading.href.split('#').slice(1).join('#');
            if (!fragment) {
                throw new UnsupportedPageError(`heading has no fragment in ${entry.path}`);
            }
            return [
                {
                    id: decodeFragment(fragment),
                    text: plainText(heading.title),
                    href: heading.href,
                    level: heading.level as ArticleHeading['level'],
                },
                ...mapHeadings(heading.items ?? []),
            ];
        });
    }

    let activeItemId: string | undefined;
    function mapItems(items: readonly PreparedCliTocItem[]): TocItem[] {
        return items
            .filter((item) => !item.hidden)
            .map((item) => {
                const {href} = item;
                // The CLI stores document paths relative to the publication base.
                const external = href !== undefined && /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(href);
                if (
                    href &&
                    !external &&
                    !href.includes('#') &&
                    href.split('?', 1)[0] === outputPath
                ) {
                    activeItemId = item.id;
                }
                return definedProps({
                    id: item.id,
                    text: plainText(item.name),
                    href,
                    external: external || undefined,
                    items: item.items && mapItems(item.items),
                });
            });
    }
    const pageInterface = entry.meta.interface;
    const showToc = readInterfaceFlag(pageInterface, 'toc', options.showToc ?? true);
    const galleryEnabled = readInterfaceFlag(
        pageInterface,
        'gallery',
        options.galleryEnabled ?? true,
    );
    const items = showToc ? mapItems(toc.items ?? []) : [];
    const keywords = Array.isArray(entry.meta.keywords)
        ? entry.meta.keywords
              .filter((value): value is string => typeof value === 'string')
              .join(', ')
        : stringValue(entry.meta.keywords);
    const tags = getPublicMeta(entry.meta).tags;

    // Transform extracts inline YFM from the first heading separately from the article body.
    // Frontmatter titles, by contrast, are plain text.
    const heading = entry.info.title ? sanitize(entry.info.title) : escapeText(title);

    return {
        ...(structuredPage && {structuredPage}),
        article: {
            id: outputPath,
            title,
            ...(heading &&
                !structuredPage && {headingHtml: qualifyFragmentLinks(heading, outputPath)}),
            html: structuredPage ? '' : qualifyFragmentLinks(entry.content.toString(), outputPath),
            headings: mapHeadings(options.headings ?? entry.info.headings ?? []),
            galleryEnabled,
            ...(typeof entry.meta.stage === 'string' && {stage: entry.meta.stage}),
            metadata: definedProps({
                title:
                    options.documentTitle ??
                    (toc.title ? `${headTitle} | ${plainText(toc.title)}` : headTitle),
                canonical: stringValue(entry.meta.canonical),
                alternates: alternateLinks(entry.meta.alternate),
                description: stringValue(entry.meta.description),
                keywords,
                robots: robotsValue(entry.meta),
                openGraph: readArticleOpenGraph(entry.meta.metadata, plainText),
                tags,
            }),
        },
        navigation: definedProps({items, activeItemId}),
    };
}

/** The watch server identifies an entry by its source path, independent of the publication base. */
export function watchUrl(path: string): string {
    const url = new URL('http://localhost:3000/update');
    url.searchParams.set('page', path);

    return url.href;
}
