import type {Manifest} from '@diplodoc/client';
import type {
    SearchOptions,
    StandardDocumentOptions,
    StandardFeatures,
    StandardNavigation,
} from '@diplodoc/client/standard';
import type {ArticlePageData} from '@diplodoc/client/ui';

export interface CliDocumentOptions
    extends Readonly<Omit<StandardDocumentOptions, 'htmlAttributes' | 'resources'>> {
    readonly features?: StandardFeatures;
    readonly watchPath?: string;
    readonly pdfPage?: boolean;
    readonly navigation?: StandardNavigation;
    readonly search?: SearchOptions;
    readonly searchPage?: boolean;
    readonly pageConstructor?: boolean;
    readonly direction: 'ltr' | 'rtl';
}

export interface CliPage {
    readonly nonce?: string;
    readonly staticContent?: boolean;
    readonly data?: ArticlePageData;
    readonly document: CliDocumentOptions & {readonly manifest: Manifest};
}
