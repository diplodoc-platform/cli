import type {ArticlePageData} from '@diplodoc/client-next/ui';
import type {CliDocumentOptions} from './types';

import {
    type ApplicationBootstrap,
    createPageRouting,
    createTransferredStateKey,
} from '@diplodoc/client-next';
import {bootstrapStandardPage} from '@diplodoc/client-next/standard';

import {refreshFragmentLinks} from './browser-fragment-links';
import {staticReadingTheme} from './reading-theme';

export const cliDocumentKey = createTransferredStateKey<CliDocumentOptions>('cli.document');

// Each generated HTML is a complete document and owns an isolated transferred QueryClient.
// Native links load the next HTML; there is no remote page-data source or SPA cache to share.
export const cliRouting = createPageRouting<{document: 'current'}, ArticlePageData>({
    id: 'cli-article',
    path: '*',
    resolveRequest: () => ({document: 'current'}),
});

export const bootstrap: ApplicationBootstrap = (context) => {
    const options = context.runtime.transferredState.get(cliDocumentKey);
    if (!options) {
        throw new Error('Static CLI document configuration was not transferred');
    }

    const {localSearchHref, ...document} = options;

    return bootstrapStandardPage(
        {
            routing: cliRouting,
            onContentMount: refreshFragmentLinks,
            shouldHandleLink: (url) =>
                url.pathname === window.location.pathname &&
                url.search === window.location.search &&
                Boolean(url.hash),
            searchHref: localSearchHref,
            theme: staticReadingTheme,
            document: {
                ...document,
                htmlAttributes: {'data-client-renderer': 'new-cli'},
            },
        },
        context,
    );
};
