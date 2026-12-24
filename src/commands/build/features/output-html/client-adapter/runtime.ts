import type * as StaticClient from '@diplodoc/client/static';
import type {Run} from '~/commands/build';

import {join} from 'node:path';

import {ASSETS_FOLDER} from '~/constants';

type Runtime = Pick<typeof StaticClient, 'prepareStructuredPage' | 'isStandardNavigation'> &
    ReturnType<typeof StaticClient.createStaticRenderer>;

export async function loadRuntime(run: Run): Promise<Runtime> {
    const renderer = require(join(__dirname, 'shared-client-server.js')) as typeof StaticClient;
    const source = await run.fs.readFile(
        join(ASSETS_FOLDER, 'shared-client-manifest.json'),
        'utf8',
    );
    const manifest: StaticClient.StaticManifest = JSON.parse(source);

    return {
        ...renderer.createStaticRenderer(manifest, '_bundle/new-client/', {
            writeAsset: (path, content) => run.write(join(run.output, path), content),
        }),
        prepareStructuredPage: renderer.prepareStructuredPage,
        isStandardNavigation: renderer.isStandardNavigation,
    };
}
