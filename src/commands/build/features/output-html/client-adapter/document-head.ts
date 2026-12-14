import type {Template} from '~/core/template';

const managedNames = new Set(['description', 'keywords', 'robots', 'viewport']);
const managedProperties = new Set(['og:description', 'og:image', 'og:title']);

export function readCliDocumentHead(template: Template, searchPage = false) {
    const {title, meta, links, favicon, policy, canonical} = template.getHead();
    const contentSecurityPolicies: string[] = [];
    const extraMeta = meta.flatMap((attributes) => {
        const {name, property, content, 'http-equiv': httpEquiv} = attributes;
        if (typeof content !== 'string') {
            return [];
        }

        if (httpEquiv?.toLowerCase() === 'content-security-policy') {
            contentSecurityPolicies.push(content);
            return [];
        }

        if (
            !searchPage &&
            (managedNames.has(name?.toLowerCase()) ||
                managedProperties.has(property?.toLowerCase()))
        ) {
            return [];
        }

        return [{name, property, httpEquiv, content}];
    });

    if (policy) {
        contentSecurityPolicies.push(policy);
    }

    const extraLinks = links.flatMap(({rel, href, type}) =>
        rel && href && ['describedby', 'icon', 'shortcut icon'].includes(rel)
            ? [{rel, href, type}]
            : [],
    );
    if (favicon) {
        extraLinks.push(favicon);
    }

    return {
        articleMetadata: {
            title,
            canonical,
            alternates: links.flatMap(({href, hreflang, rel, type, title: linkTitle}) =>
                typeof href === 'string' && (rel === undefined || rel === 'alternate')
                    ? [{href, hrefLang: hreflang, type, title: linkTitle}]
                    : [],
            ),
            meta: meta.flatMap(({name, property, content}) =>
                typeof content === 'string' ? [{name: name?.toLowerCase(), property, content}] : [],
            ),
        },
        contentSecurityPolicies,
        extraMeta,
        extraLinks,
        direction: template.isRTL ? ('rtl' as const) : ('ltr' as const),
    };
}
