import {type DefaultTreeAdapterMap, parse} from 'parse5';

function isElement(node: DefaultTreeAdapterMap['node']): node is DefaultTreeAdapterMap['element'] {
    return 'tagName' in node;
}

export function readCliDocumentHead(html: string) {
    const {childNodes} = parse(html);
    const root = childNodes.filter(isElement).find((node) => node.tagName === 'html');
    const head = root?.childNodes.filter(isElement).find((node) => node.tagName === 'head');

    if (!head || !childNodes.some((node) => node.nodeName === '#documentType')) {
        throw new Error('new-client-cli: expected a rendered legacy HTML document');
    }

    const elements = head.childNodes.filter(isElement);
    const title = elements.find((node) => node.tagName === 'title');
    const documentTitle = title?.childNodes
        .map((node) => ('value' in node ? node.value : ''))
        .join('');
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

    return {contentSecurityPolicies, documentTitle};
}
