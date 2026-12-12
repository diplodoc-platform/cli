import {type DefaultTreeAdapterMap, parse} from 'parse5';

import {plainText} from './adapter';

const managedNames = new Set(['description', 'keywords', 'robots', 'viewport']);
const managedProperties = new Set(['og:description', 'og:image', 'og:title']);

function isElement(node: DefaultTreeAdapterMap['node']): node is DefaultTreeAdapterMap['element'] {
    return 'tagName' in node;
}

export function readCliDocumentHead(html: string) {
    const {childNodes} = parse(html, {sourceCodeLocationInfo: true});
    const root = childNodes.filter(isElement).find((node) => node.tagName === 'html');
    const head = root?.childNodes.filter(isElement).find((node) => node.tagName === 'head');

    if (!head || !childNodes.some((node) => node.nodeName === '#documentType')) {
        throw new Error('new-client-cli: expected a rendered legacy HTML document');
    }

    const elements = head.childNodes.filter(isElement);
    const title = elements.find((node) => node.tagName === 'title')?.sourceCodeLocation;
    // A title element is raw text. Read its source once so literal escaped tags
    // survive while inline YFM formatting stays out of the browser tab.
    const documentTitle =
        title?.startTag && title.endTag
            ? plainText(html.slice(title.startTag.endOffset, title.endTag.startOffset))
            : undefined;

    const contentSecurityPolicies = elements.flatMap((node) => {
        if (node.tagName !== 'meta') {
            return [];
        }

        const httpEquiv = node.attrs.find(({name}) => name === 'http-equiv')?.value;
        const content = node.attrs.find(({name}) => name === 'content')?.value;

        return httpEquiv?.toLowerCase() === 'content-security-policy' && content !== undefined
            ? [content]
            : [];
    });

    const extraMeta = elements.flatMap((node) => {
        if (node.tagName !== 'meta') {
            return [];
        }

        const attrs = Object.fromEntries(node.attrs.map(({name, value}) => [name, value]));
        const {name, property, content, 'http-equiv': httpEquiv} = attrs;
        if (
            content === undefined ||
            httpEquiv?.toLowerCase() === 'content-security-policy' ||
            managedNames.has(name?.toLowerCase()) ||
            managedProperties.has(property?.toLowerCase())
        ) {
            return [];
        }

        return [{name, property, httpEquiv, content}];
    });
    const extraLinks = elements.flatMap((node) => {
        if (node.tagName !== 'link') {
            return [];
        }

        const {rel, href, type} = Object.fromEntries(
            node.attrs.map(({name, value}) => [name, value]),
        );
        return href && ['describedby', 'icon', 'shortcut icon'].includes(rel)
            ? [{rel, href, type}]
            : [];
    });

    return {contentSecurityPolicies, documentTitle, extraMeta, extraLinks};
}
