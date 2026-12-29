/**
 * Localized text: either a single string used for every language,
 * or a map of language codes to strings.
 */
export type LocalizedText = string | Record<string, string>;

export type SearchPageMetaConfig = {
    title?: LocalizedText;
    description?: LocalizedText;
};

export type SearchPageMeta = {
    title: string;
    description?: string;
};

function localize(value: unknown, lang: string): string | undefined {
    if (typeof value === 'string' && value) {
        return value;
    }

    if (value && typeof value === 'object') {
        const byLang = (value as Record<string, unknown>)[lang];
        if (typeof byLang === 'string' && byLang) {
            return byLang;
        }

        const fallback = (value as Record<string, unknown>).en;
        if (typeof fallback === 'string' && fallback) {
            return fallback;
        }
    }

    return undefined;
}

/**
 * Resolves the title and description of the generated search page for a language.
 * A plain string is used for every language, a map is resolved by language code
 * (falling back to the `en` text), and anything else falls back to the built-in
 * defaults (`Search` / `Поиск` for the title, no description).
 */
export function resolveSearchPageMeta(config: unknown, lang: string): SearchPageMeta {
    const search = (config && typeof config === 'object' ? config : {}) as Record<
        string,
        unknown
    >;

    return {
        title: localize(search.title, lang) ?? (lang === 'ru' ? 'Поиск' : 'Search'),
        description: localize(search.description, lang),
    };
}
