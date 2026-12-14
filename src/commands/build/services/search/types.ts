import type {EntryInfo} from '../../types';

export type SearchAppConfig = Hash;

export interface SearchProvider<TPath extends RelativePath = NormalizedPath> {
    add(path: TPath, lang: string, info: EntryInfo): Promise<void>;

    release(): Promise<void>;

    config(lang: string): SearchAppConfig | undefined;

    /**
     * Returns a script path relative to the published documentation root,
     * e.g. `_search/en/resources.js`, without a leading slash.
     * Client adds the script to the head of both entry and search pages.
     * Do not register it again in a Page hook.
     */
    resourcesLink?(lang: string): string;
}
