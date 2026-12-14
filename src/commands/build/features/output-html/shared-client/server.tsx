import type {CliPage} from './types';

import {createServerRuntime, renderToStreamApplication} from '@diplodoc/client/server';

import {bootstrap, cliDocumentKey, cliRouting} from './application';
import {staticArticleCache} from './static-content';

// Loaded by the CLI through this CSS-aware SSR build.
export {isStandardNavigation} from '@diplodoc/client/standard';
export {prepareStructuredPage} from '@diplodoc/client/ui';

export async function renderCliPage(page: CliPage): Promise<string> {
    const {manifest, ...document} = page.document;
    const {data} = page;
    const runtime = createServerRuntime({
        transferRouterState: true,
        queryClient:
            page.staticContent && data && !data.structuredPage
                ? staticArticleCache(data)
                : undefined,
        manifest,
        request: new Request('https://static.invalid/article.html'),
    });
    runtime.transferredState.set(cliDocumentKey, document);

    const response = await renderToStreamApplication(bootstrap, {
        runtime,
        nonce: page.nonce,
        providers: data
            ? [cliRouting.provideDataSource({load: async () => ({kind: 'page', data})})]
            : [],
        createErrorResponse(error) {
            throw error;
        },
    });

    if (response.status !== 200) {
        throw new Error(`Static page rendering failed: HTTP ${response.status}`);
    }

    return response.text();
}
