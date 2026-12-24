import type HTMLElement from 'node-html-parser/dist/nodes/html';

import {dirname, join} from 'node:path';
import {parse} from 'node-html-parser';

import {normalizePath, shortLink} from '~/core/utils';

const HEADERS_SELECTOR = 'h1, h2, h3, h4, h5, h6';

export const SINGLE_PAGE_FILENAME = 'single-page.html';

export interface SinglePageResult {
    path: string;
    content: string;
    title?: string;
}

export interface PreprocessSinglePageOptions {
    path: string;
    tocDir: string;
    title?: string;
    skipHtmlExtension?: boolean;
}

function dropExt(path: string) {
    return path.replace(/\.(md|ya?ml|html)$/i, '');
}

export function getAnchorId(tocDir: string, path: string) {
    const [pathname, hash] = path.split('#');
    const url = normalizePath(dropExt(pathname)) + (hash ? '#' + hash : '');

    // TODO: encodeURIComponent will be best option
    return relativeTo(tocDir, url.replace(/\.\.\/|[/#]/g, '_'));
}

function relativeTo(root: string, path: string) {
    root = normalizePath(root);
    path = normalizePath(path);

    if (root && path.startsWith(root + '/')) {
        path = path.replace(root + '/', '');
    }

    return path;
}

export function getSinglePageUrl(tocDir: string, path: string, pageName: string): NormalizedPath {
    const prefix = normalizePath(tocDir) || '.';
    const suffix = getAnchorId(tocDir, path);

    if (prefix === '.') {
        return ('#' + suffix) as NormalizedPath;
    }

    return normalizePath(join(prefix, `${pageName}#` + suffix));
}

/** The document uses a publication-wide base, including in the root directory. */
export function getSinglePageHref(
    tocDir: string,
    href: string,
    skipHtmlExtension = false,
): NormalizedPath {
    const path =
        skipHtmlExtension && (href === '.' || href.endsWith('/')) ? join(href, 'index.html') : href;
    const url = getSinglePageUrl(tocDir, path, SINGLE_PAGE_FILENAME);
    const target = url.startsWith('#') ? SINGLE_PAGE_FILENAME + url : url;

    return normalizePath(skipHtmlExtension ? shortLink(target) : target);
}

function elements(root: HTMLElement, selector: string): HTMLElement[] {
    return Array.from(root.querySelectorAll(selector));
}

export function decreaseHeadingLevels(root: HTMLElement) {
    const headersSelector = 'h1, h2, h3, h4, h5';

    root.querySelectorAll(headersSelector).forEach((node) => {
        const {rawTagName} = node;
        const newHeadingLevel = Number(rawTagName.charAt(1)) + 1;

        node.rawTagName = `h${newHeadingLevel}`;
    });
}

export function tryFixFirstPageHeader(root: HTMLElement) {
    const firstPageHeader = root.querySelector(HEADERS_SELECTOR);
    if (!firstPageHeader || firstPageHeader.rawTagName === 'h1') {
        return;
    }

    firstPageHeader.rawTagName = 'h1';
}

/** Resolve both published links and relative links embedded in raw HTML. */
export function indexPages(entries: SinglePageResult[]) {
    const pages = new Map<string, string>();

    for (const {path} of entries) {
        const base = dropExt(path);
        pages.set(path, path);
        pages.set(base, path);
        pages.set(base + '.html', path);
        pages.set(shortLink(base + '.html'), path);
    }

    return pages;
}

function replaceLinks(
    root: HTMLElement,
    {path, tocDir, skipHtmlExtension}: PreprocessSinglePageOptions,
    pages: ReadonlyMap<string, string>,
    anchors: ReadonlySet<string>,
) {
    for (const node of elements(root, 'a[href]:not(.yfm-anchor):not([target="_blank"])')) {
        const href = node.getAttribute('href');
        if (!href || href.includes('?') || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(href)) {
            continue;
        }

        const [file, fragment, extra] = href.split('#');
        if (extra !== undefined) {
            continue;
        }

        const target = file
            ? (pages.get(file) ?? pages.get(normalizePath(join(dirname(path), file))))
            : path;
        if (!target) {
            continue;
        }

        const section = getSinglePageHref(tocDir, target, skipHtmlExtension);
        const destination = fragment ? section + '_' + fragment : section;

        if (anchors.has(destination.split('#')[1])) {
            node.setAttribute('href', destination);
        } else {
            // Other TOCs and custom IDs keep pointing to the standalone article.
            const page = dropExt(target) + '.html';
            const url = skipHtmlExtension ? shortLink(page) : page;
            node.setAttribute('href', fragment ? url + '#' + fragment : url);
        }
    }
}

export function addPagePrefixToAnchors(root: HTMLElement, options: PreprocessSinglePageOptions) {
    const {path, tocDir} = options;

    const url = getSinglePageHref(tocDir, path, options.skipHtmlExtension);
    const [, anchor] = url.split('#');

    const ids = new Set<string>();
    for (const node of elements(root, HEADERS_SELECTOR + ', .yfm-anchor')) {
        const id = node.getAttribute('id');
        if (id) {
            const prefixed = anchor + '_' + id;
            // A generated alias can repeat the ID of an earlier heading.
            if (ids.has(prefixed) && node.classList.contains('yfm-anchor')) {
                node.removeAttribute('id');
            } else {
                node.setAttribute('id', prefixed);
                ids.add(prefixed);
            }
        }

        const href = node.getAttribute('href');
        if (href) {
            const fragment = href.split('#')[1];
            node.setAttribute('href', fragment ? url + '_' + fragment : url);
        }
    }

    const mainHeader = root.querySelector('h1');
    const pageAnchor = parse('<a class="yfm-anchor" aria-hidden="true"></a>')
        .firstChild as HTMLElement;
    pageAnchor.setAttribute('href', url);
    pageAnchor.setAttribute('id', anchor);

    if (mainHeader) {
        const originalPage = `${dropExt(path)}.html`;
        mainHeader.setAttribute(
            'data-original-article',
            options.skipHtmlExtension ? shortLink(originalPage) : originalPage,
        );
        mainHeader.appendChild(pageAnchor);
    } else {
        // Headingless pages still have a link in the aggregate table of contents.
        root.insertAdjacentHTML('afterbegin', pageAnchor.toString());
    }
}

export function addMainTitle(root: HTMLElement, options: PreprocessSinglePageOptions) {
    if (options.title) {
        root.insertAdjacentHTML('afterbegin', `<h1>${options.title}</h1>`);
    }
}

export function joinSinglePageResults(
    singlePageResults: SinglePageResult[],
    tocDir: NormalizedPath,
    skipHtmlExtension = false,
    pages = indexPages(singlePageResults),
): string {
    // Several items in a TOC can point to the same article.
    const entries = new Map(singlePageResults.map((item) => [item.path, item]));
    const anchors = new Set<string>();
    const sections = [];

    for (const {content, path, title} of entries.values()) {
        if (!content) {
            continue;
        }

        const root = parse(content);
        const options = {path, tocDir, title, skipHtmlExtension};

        addMainTitle(root, options);
        tryFixFirstPageHeader(root);
        addPagePrefixToAnchors(root, options);
        decreaseHeadingLevels(root);

        for (const node of elements(root, '[id]')) {
            anchors.add(node.id);
        }

        sections.push({root, options});
    }

    return sections
        .map(({root, options}) => {
            replaceLinks(root, options, pages, anchors);

            return root.toString();
        })
        .join('<hr class="yfm-page__delimeter">');
}
