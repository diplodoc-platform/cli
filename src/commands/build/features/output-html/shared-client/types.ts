import type {Manifest} from '@diplodoc/client-next';
import type {ArticlePageData} from '@diplodoc/client-next/ui';
import type {LinkHTMLAttributes, MetaHTMLAttributes} from 'react';

export interface CliDocumentOptions {
    readonly localSearchHref?: string;
    readonly baseHref: string;
    readonly lang: string;
    readonly direction: 'ltr' | 'rtl';
    readonly manifest: Manifest;
    readonly contentSecurityPolicies?: readonly string[];
    readonly extraMeta?: readonly Pick<
        MetaHTMLAttributes<HTMLMetaElement>,
        'name' | 'property' | 'httpEquiv' | 'content'
    >[];
    readonly extraLinks?: readonly Pick<
        LinkHTMLAttributes<HTMLLinkElement>,
        'rel' | 'href' | 'type'
    >[];
}

export interface CliPage {
    readonly data: ArticlePageData;
    readonly document: CliDocumentOptions;
}
