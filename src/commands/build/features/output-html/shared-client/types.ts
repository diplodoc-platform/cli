import type {Manifest} from '@diplodoc/client-next';
import type {StandardDocumentOptions} from '@diplodoc/client-next/standard';
import type {ArticlePageData} from '@diplodoc/client-next/ui';

export interface CliDocumentOptions
    extends Readonly<Omit<StandardDocumentOptions, 'htmlAttributes' | 'resources'>> {
    readonly localSearchHref?: string;
    readonly direction: 'ltr' | 'rtl';
}

export interface CliPage {
    readonly data: ArticlePageData;
    readonly document: CliDocumentOptions & {readonly manifest: Manifest};
}
