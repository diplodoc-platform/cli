import {createBrowserRuntime} from '@diplodoc/client';
import {hydrateRoot} from 'react-dom/client';
import '@diplodoc/transform/runtime/base';
import '@diplodoc/transform/runtime/yfm-only';
import '@diplodoc/cut-extension/runtime';
// Bind tabs to the server-rendered controls before the first interaction.
import '@diplodoc/tabs-extension/runtime';

import './styles.css';
import {bootstrap, cliDocumentKey, cliRouting} from './application';
import {browserArticleCache} from './static-content';
import {watchEntry} from './watch';

const runtime = createBrowserRuntime({queryClient: browserArticleCache()});
const options = runtime.transferredState.get(cliDocumentKey);
if (options?.watchPath) {
    watchEntry(options.watchPath);
}

bootstrap({
    runtime,
    providers: options?.searchPage
        ? []
        : [
              cliRouting.provideDataSource({
                  load() {
                      throw new Error(
                          'Static CLI pages must hydrate their transferred data; no BFF is configured',
                      );
                  },
              }),
          ],
})
    .then(({element}) => hydrateRoot(document, element))
    .catch((error: unknown) => window.reportError(error));
