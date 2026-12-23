import type {Toc, TocItem} from '@diplodoc/cli/lib/toc';

import {createHash} from 'node:crypto';
import {dirname, join} from 'node:path';

import {isExternalHref, normalizePath} from '@diplodoc/cli/lib/utils';

type Group = {value: string; title: string; section?: string};

// Walk the resolved tree so conditions, includes and rebased links follow the TOC.
// A page has a single registry entry. The first grouped occurrence owns it.
export function collectSearchGroups(tocs: Toc[]) {
    const pages = new Map<string, string>();
    const groups = new Map<string, Group>();

    for (const toc of tocs) {
        const visit = (items: TocItem[] = [], parent?: string, section?: string) => {
            for (const item of items) {
                let group = parent;
                const marker = item.searchGroup;

                if (marker !== undefined) {
                    const name = marker === true ? item.name : marker?.title;
                    if (typeof name !== 'string' || !name.trim()) {
                        throw new Error(
                            `Invalid searchGroup in ${toc.path}: provide a name or searchGroup.title`,
                        );
                    }

                    const title = name.trim();
                    // Keep deep links stable when unrelated products are disabled.
                    const key = JSON.stringify([toc.path, section, title]);
                    group = createHash('sha256').update(key).digest('hex').slice(0, 12);
                    groups.set(group, {value: group, title, section});
                }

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
