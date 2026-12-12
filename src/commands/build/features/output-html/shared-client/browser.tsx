import {createBrowserRuntime} from '@diplodoc/client-next';
import {hydrateRoot} from 'react-dom/client';

import './styles.css';
import {bootstrap, cliRouting} from './application';

const runtime = createBrowserRuntime();
bootstrap({
    runtime,
    providers: [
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
