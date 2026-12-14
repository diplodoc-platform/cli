import type {Run} from '~/commands/build';
import type * as SharedServer from './server';

import {join} from 'node:path';

import {ASSETS_FOLDER} from '~/constants';

import {createCliManifest} from './assets';

export const browserManifest = 'shared-client-manifest.json';

export async function loadRuntime(run: Run) {
    const renderer = require(join(__dirname, 'shared-client-server.js')) as typeof SharedServer;
    const chunks = await run.fs.readFile(join(ASSETS_FOLDER, browserManifest), 'utf8');
    const manifest: Parameters<typeof createCliManifest>[0] = JSON.parse(chunks);

    return {
        ...renderer,
        manifests: {
            article: createCliManifest(manifest),
            leading: createCliManifest(manifest, 'leading'),
            constructor: createCliManifest(manifest, 'constructor'),
        },
    };
}
