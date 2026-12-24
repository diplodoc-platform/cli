import type {LoaderContext} from '../loader';
import type {AssetInfo, Location} from '../types';

import {join} from 'node:path';
import {sortedIndex, sortedLastIndex} from 'lodash';

import {fs, normalizePath, rebasePath} from '~/core/utils';

import {
    filterRanges,
    findDefs,
    findFileBlocks,
    findHtmlDownloadLinks,
    findIncludedBlockRanges,
    findLinksInfo,
    findPcImages,
} from '../utils';

import {findAssetCodeRanges} from './resolve-code';

function fixUnreachableLink(path: RelativePath, loaderContext: LoaderContext) {
    let newPath = path;
    const pathnameParts = normalizePath(path).split('/');
    const relativePartsCount = pathnameParts.filter((part: string) => part === '..').length;
    let includedFilePath;

    for (let i = 0; i <= relativePartsCount; i++) {
        try {
            includedFilePath = normalizePath(
                join(loaderContext.input, pathnameParts.slice(i).join('/')),
            );
            fs.realpathSync(includedFilePath);
            if (i > 0) {
                newPath = normalizePath(pathnameParts.slice(i).join('/'));
                loaderContext.logger.error(`Path was fixed from ${path} 
                        to ${newPath}`);
            }
            return newPath;
        } catch {
            if (i === relativePartsCount - 1) {
                return newPath;
            } else {
                continue;
            }
        }
    }
    return newPath;
}

function getSize(
    path: RelativePath,
    loaderContext: LoaderContext,
    assetSizes: Map<RelativePath, number>,
) {
    if (path === null) {
        return 0;
    }
    if (assetSizes.has(path)) {
        return assetSizes.get(path) as number;
    }

    try {
        const fixedPath = fixUnreachableLink(path, loaderContext);
        const fullPath = loaderContext.fullPath(fixedPath);
        const size = fs.statSync(fullPath).size;
        assetSizes.set(path, size);
        return size;
    } catch {
        assetSizes.set(path, 0);
        return 0;
    }
}

function excludeCodeRanges(
    content: string,
    candidates: AssetInfo[],
    ranges: Location[],
    pageConstructorImages: Set<AssetInfo>,
): AssetInfo[] {
    if (!ranges.length) {
        return candidates;
    }

    const starts: number[] = [];
    const furthestEnds: number[] = [];
    let furthestEnd = -1;

    // Keep the furthest end up to each start, including for overlapping ranges.
    for (const [start, end] of ranges.sort(([left], [right]) => left - right)) {
        furthestEnd = Math.max(furthestEnd, end);
        starts.push(start);
        furthestEnds.push(furthestEnd);
    }

    const directiveMarkers = new Map<number, number>();
    return candidates.filter((candidate) => {
        const [start, end] = candidate.location;
        let checkedStart = start;
        const isConstructorImage = pageConstructorImages.has(candidate);
        if (isConstructorImage) {
            // These assets cover the whole directive. Use the opening marker after
            // its indentation so an example in a real card cannot hide that card's images.
            const marker = directiveMarkers.get(start) ?? content.indexOf(':::', start);
            directiveMarkers.set(start, marker);
            checkedStart = marker;
        }
        const limit = isConstructorImage
            ? sortedLastIndex(starts, checkedStart)
            : sortedIndex(starts, end);
        const index = limit - 1;
        return index < 0 || furthestEnds[index] < checkedStart;
    });
}

export function resolveAssets(this: LoaderContext, content: string) {
    const assets: AssetInfo[] = [];
    const assetSizes = new Map<RelativePath, number>();

    const included = findIncludedBlockRanges(content);
    const exclude = [
        ...this.api.deps.get().map(({location}) => location),
        ...this.api.comments.get(),
        ...included,
    ];

    const pageConstructorImages = new Set(findPcImages(content));
    const candidates = filterRanges(exclude, [
        ...findDefs(content),
        ...findLinksInfo(content),
        ...pageConstructorImages,
        ...findFileBlocks(content),
        ...findHtmlDownloadLinks(content),
    ]);
    const codeRanges = candidates.length
        ? findAssetCodeRanges(content, this.options, included.length > 0)
        : [];

    for (const info of excludeCodeRanges(content, candidates, codeRanges, pageConstructorImages)) {
        try {
            if (info.path !== null && !info.path?.startsWith('*') && !info.path?.includes('%')) {
                info.path = rebasePath(this.path, decodeURIComponent(info.path) as RelativePath);
            }

            let size = 0;
            if (
                ['def', 'image'].includes(info.type) &&
                (info.subtype === 'image' || info.subtype === 'gallery')
            ) {
                size = getSize(info.path, this, assetSizes);
            }

            assets.push({...info, size});
        } catch (error) {
            this.logger.warn(`Error processing asset from ${this.path} to ${info.path}: ${error}`);
        }
    }

    this.api.assets.set([...assets]);

    return content;
}
