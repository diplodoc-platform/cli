import type {CliDocumentOptions} from './types';

import {
    type ApplicationBootstrap,
    bootstrapApplication,
    createPageRouting,
    createTransferredStateKey,
} from '@diplodoc/client-next';
import {StructuredPageContent} from '@diplodoc/client-next/structured-page';
import {loadArticleGallery} from '@diplodoc/client-next/gallery';
import {
    App,
    type ApplicationDocumentProps,
    type ArticlePageData,
    ArticleRoute,
    type RootProviderProps,
    provideApplicationDocument,
    provideRootProvider,
} from '@diplodoc/client-next/ui';

import {refreshFragmentLinks} from './browser-fragment-links';
import {LocalSearchForm} from './local-search-form';
import {useStaticReadingTheme} from './reading-theme';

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
    const {baseHref, direction, lang, manifest, contentSecurityPolicies, extraMeta, extraLinks} =
        options;
    const uiLanguage = lang === 'ru' ? 'ru' : 'en';
    const labels =
        uiLanguage === 'ru'
            ? {tocLabel: 'Документация', miniTocLabel: 'Навигация по статье'}
            : {tocLabel: 'Documentation', miniTocLabel: 'Article navigation'};

    const {localSearchHref} = options;

    function Application() {
        return (
            <App>
                {localSearchHref && <LocalSearchForm href={localSearchHref} lang={uiLanguage} />}
                <ArticleRoute
                    structuredPageContent={StructuredPageContent}
                    loadGallery={loadArticleGallery}
                    routing={cliRouting}
                    onContentMount={refreshFragmentLinks}
                    {...labels}
                    shouldHandleLink={(url) =>
                        url.pathname === window.location.pathname &&
                        url.search === window.location.search &&
                        Boolean(url.hash)
                    }
                />
            </App>
        );
    }

    function Document({Html, Body, HeadMetadata, children}: ApplicationDocumentProps) {
        return (
            <Html lang={lang} dir={direction} data-client-renderer="new-cli">
                <head>
                    <meta charSet="utf-8" />
                    {contentSecurityPolicies?.map((policy, index) => (
                        <meta key={index} httpEquiv="Content-Security-Policy" content={policy} />
                    ))}
                    <base href={baseHref} />
                    <meta name="viewport" content="width=device-width, initial-scale=1" />
                    {extraMeta?.map((meta, index) => (
                        <meta key={index} {...meta} />
                    ))}
                    {extraLinks?.map((link, index) => (
                        <link key={index} {...link} />
                    ))}
                    {manifest.preload.map((link, index) => (
                        <link key={index} {...link} />
                    ))}
                    {manifest.styles.map((link, index) => (
                        <link key={index} {...link} />
                    ))}
                    {manifest.headScripts.map((script, index) => (
                        <script key={index} {...script} />
                    ))}
                    <HeadMetadata />
                </head>
                <Body>{children}</Body>
            </Html>
        );
    }

    function RootProvider({CoreProvider, children}: RootProviderProps) {
        const readingTheme = useStaticReadingTheme();

        return (
            <CoreProvider
                lang={uiLanguage}
                direction={direction}
                theme={readingTheme.value}
                readingTheme={readingTheme}
            >
                {children}
            </CoreProvider>
        );
    }

    return bootstrapApplication(
        Application,
        {
            providers: [provideApplicationDocument(Document), provideRootProvider(RootProvider)],
        },
        context,
    );
};
