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

export function replaceLinks(root: HTMLElement, options: PreprocessSinglePageOptions) {
    const {path, tocDir} = options;

    for (const node of elements(root, 'a:not(.yfm-anchor):not([target="_blank"])')) {
        const href = node.getAttribute('href') || '';
        const linkFullPath = normalizePath(join(dirname(path), href));

        // TODO: isLinkOutOfToc is wrong check
        // we need to to something like TocService.getForPath
        // and then compare with local toc path.
        const isLinkOutOfToc = !linkFullPath.startsWith(tocDir);
        const isLinkOutOfRoot = linkFullPath.startsWith('../');

        if (isLinkOutOfToc || isLinkOutOfRoot) {
            return;
        }

        node.setAttribute('href', getSinglePageHref(tocDir, href, options.skipHtmlExtension));
    }
}

function prepareAnchorAttrs(node: HTMLElement, pathname: string, page: string) {
    for (const [name, value] of Object.entries(node.attributes)) {
        if (name === 'href') {
            const anchor = value.split('#')[1] || value;
            node.setAttribute(name, `${pathname}#${page}_${anchor}`);
        }

        if (name === 'id') {
            node.setAttribute(name, `${page}_${value}`);
        }
    }
}

export function addPagePrefixToAnchors(root: HTMLElement, options: PreprocessSinglePageOptions) {
    const {path, tocDir} = options;

    const url = getSinglePageHref(tocDir, path, options.skipHtmlExtension);
    const [pathname, anchor] = url.split('#');

    for (const node of elements(root, HEADERS_SELECTOR)) {
        prepareAnchorAttrs(node, pathname, anchor);
    }

    // Add the page prefix id to all existing anchors
    for (const node of elements(root, '.yfm-anchor')) {
        prepareAnchorAttrs(node, pathname, anchor);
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
): string {
    const delimeter = `<hr class="yfm-page__delimeter">`;

    return singlePageResults
        .filter(({content}) => content)
        .map(({content, path, title}) => {
            const root = parse(content);
            const options = {path, tocDir, title, skipHtmlExtension};

            addMainTitle(root, options);
            tryFixFirstPageHeader(root);
            addPagePrefixToAnchors(root, options);
            decreaseHeadingLevels(root);
            replaceLinks(root, options);

            return root.toString();
        })
        .join(delimeter);
}
