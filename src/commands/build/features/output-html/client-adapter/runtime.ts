import type * as StaticClient from '@diplodoc/client/static';
import type {Run} from '~/commands/build';

import {join} from 'node:path';

import {ASSETS_FOLDER} from '~/constants';

type Runtime = typeof StaticClient & {
    manifests: ReturnType<typeof StaticClient.createStaticManifests>;
};

export async function loadRuntime(run: Run): Promise<Runtime> {
    const renderer = require(join(__dirname, 'shared-client-server.js')) as typeof StaticClient;
    const source = await run.fs.readFile(
        join(ASSETS_FOLDER, 'shared-client-manifest.json'),
        'utf8',
    );
    const manifest: StaticClient.StaticManifest = JSON.parse(source);

    return {
        ...renderer,
        manifests: renderer.createStaticManifests(manifest, '_bundle/new-client/'),
    };
}
