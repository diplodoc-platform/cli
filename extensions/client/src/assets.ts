import type {Manifest} from '@diplodoc/client-next';

import {type PageStyleChunk, collectPageStyles} from './page-styles';

type ClientChunk = PageStyleChunk & {readonly isEntry?: boolean};

export function createCliManifest(
    chunks: Readonly<Record<string, ClientChunk>>,
    pageKind?: 'leading' | 'constructor',
): Manifest {
    const entry = Object.entries(chunks).find(
        ([, chunk]) => chunk.isEntry && chunk.file.endsWith('.js'),
    );
    if (!entry) {
        throw new Error('new-client-cli: browser manifest has no entry');
    }
    const [entryKey, entryChunk] = entry;

    function assetUrl(file: string): string {
        if (file.startsWith('/') || file.split('/').includes('..') || /[?#\\]/u.test(file)) {
            throw new Error('new-client-cli: invalid browser asset path');
        }
        return `_bundle/new-client/${file}`;
    }

    const scriptSrc = assetUrl(entryChunk.file);
    const styles = collectPageStyles(chunks, entryKey, pageKind).map((file) => ({
        rel: 'stylesheet',
        href: assetUrl(file),
    }));
    if (!styles.length) {
        throw new Error('new-client-cli: browser manifest has no stylesheet');
    }

    return {
        styles,
        // React hoists modulepreload before <base>. Keep relative chunks with the ESM
        // loader instead, so deep/prefixed publications resolve against their module URL.
        preload: [],
        headScripts: [],
        bodyScripts: [{type: 'module', src: scriptSrc}],
    };
}
