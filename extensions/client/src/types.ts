import type {Manifest} from '@diplodoc/client-next';
import type {ArticlePageData} from '@diplodoc/client-next/ui';

export interface CliDocumentOptions {
    readonly localSearchHref?: string;
    readonly baseHref: string;
    readonly lang: string;
    readonly direction: 'ltr' | 'rtl';
    readonly manifest: Manifest;
    readonly contentSecurityPolicies?: readonly string[];
}

export interface CliPage {
    readonly data: ArticlePageData;
    readonly document: CliDocumentOptions;
}
