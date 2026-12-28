import type {Toc, TocItem} from '@diplodoc/cli/lib/toc';

import {createHash} from 'node:crypto';
import {dirname, join} from 'node:path';

import {isExternalHref, normalizePath} from '@diplodoc/cli/lib/utils';

type Group = {value: string; title: string};

// Walk the resolved tree so conditions, includes and rebased links follow the TOC.
// A page has a single registry entry. The first grouped occurrence owns it.
export function collectSearchGroups(tocs: Toc[]) {
    const pages = new Map<string, string>();
    const groups = new Map<string, Group>();

    for (const toc of tocs) {
        const visit = (items: TocItem[] = [], parent?: string, section?: string) => {
            for (const item of items) {
                const ownGroup = resolveGroup(item, toc.path, section);
                if (ownGroup) {
                    groups.set(ownGroup.value, ownGroup);
                }

                const group = ownGroup?.value ?? parent;
                if (group && item.href && !isExternalHref(item.href)) {
                    const path = normalizePath(join(dirname(toc.path), item.href));
                    if (!pages.has(path)) {
                        pages.set(path, group);
                    }
                }

                if (item.items) {
                    visit(item.items, group, item.labeled ? item.name : section);
                }
            }
        };

        visit(toc.items);
    }

    return {pages, groups: [...groups.values()]};
}

function resolveGroup(item: TocItem, tocPath: string, section?: string): Group | undefined {
    const marker = item.searchGroup;
    if (marker === undefined) {
        return undefined;
    }

    const name = marker === true ? item.name : marker?.title;
    if (typeof name !== 'string' || !name.trim()) {
        throw new Error(`Invalid searchGroup in ${tocPath}: provide a name or searchGroup.title`);
    }

    // Keep deep links stable when unrelated products are disabled.
    const title = name.trim();
    const key = JSON.stringify([tocPath, section, title]);
    const value = createHash('sha256').update(key).digest('hex').slice(0, 12);

    return {value, title};
}
