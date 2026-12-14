import type {ArticlePageData} from '@diplodoc/client/ui';
import type {CliDocumentOptions} from './types';

import {
    type ApplicationBootstrap,
    createPageRouting,
    createTransferredStateKey,
} from '@diplodoc/client';
import {bootstrapStandardPage, bootstrapStandardSearchPage} from '@diplodoc/client/standard';
import {PageConstructorRuntime} from '@diplodoc/page-constructor-extension/react';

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

    const {
        search,
        searchPage,
        navigation,
        pageConstructor,
        features,
        watchPath: _watchPath,
        pdfPage,
        ...head
    } = options;
    const document = {
        ...head,
        scrollRestoration: 'browser' as const,
        htmlAttributes: {
            'data-client-renderer': 'new-cli',
            ...(pdfPage && {'data-pdf-page': 'true'}),
        },
    };

    if (searchPage && search) {
        return bootstrapStandardSearchPage({document, search, theme: staticReadingTheme}, context);
    }

    return bootstrapStandardPage(
        {
            routing: cliRouting,
            contentRuntime: pageConstructor ? PageConstructorRuntime : undefined,
            onContentMount: refreshFragmentLinks,
            shouldHandleLink: (url) =>
                url.pathname === window.location.pathname &&
                url.search === window.location.search &&
                Boolean(url.hash),
            features,
            navigation,
            search,
            searchHref: search?.link,
            theme: staticReadingTheme,
            document,
        },
        context,
    );
};
