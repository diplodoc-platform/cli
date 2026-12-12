interface SearchState {
    readonly enabled?: unknown;
    readonly provider?: unknown;
    readonly link?: unknown;
}

export function readLocalSearchHref(
    search: SearchState | undefined,
    lang: string,
    baseHref?: string,
): string | undefined {
    if (search?.enabled !== true || search.provider !== 'local') {
        return undefined;
    }

    // A native form resolves its action against <base>, including before hydration. An
    // explicitly absolute base has no known publication origin at static build time.
    if (
        baseHref &&
        (URL.canParse(baseHref) || baseHref.startsWith('//') || /[\\?#\s]/u.test(baseHref))
    ) {
        return undefined;
    }

    if (!/^[a-z0-9][a-z0-9_-]*$/iu.test(lang)) {
        return undefined;
    }

    const root = `_search/${lang}/`;
    return search.link === root || search.link === `${root}index.html` ? search.link : undefined;
}
