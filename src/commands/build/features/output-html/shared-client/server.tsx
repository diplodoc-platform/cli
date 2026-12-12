import type {CliPage} from './types';

import {createServerRuntime, renderToStreamApplication} from '@diplodoc/client-next/server';

import {bootstrap, cliDocumentKey, cliRouting} from './application';

// Loaded by the CLI through this CSS-aware SSR build.
export {prepareStructuredPage} from '@diplodoc/client-next/ui';

export async function renderCliPage(page: CliPage): Promise<string> {
    const {manifest, ...document} = page.document;
    const runtime = createServerRuntime({
        manifest,
        request: new Request('https://static.invalid/article.html'),
    });
    runtime.transferredState.set(cliDocumentKey, document);

    const response = await renderToStreamApplication(bootstrap, {
        runtime,
        providers: [
            cliRouting.provideDataSource({load: async () => ({kind: 'page', data: page.data})}),
        ],
        createErrorResponse(error) {
            throw error;
        },
    });

    if (response.status !== 200) {
        throw new Error(`Static article rendering failed: HTTP ${response.status}`);
    }

    return response.text();
}
