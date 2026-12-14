import type {LeadingPage} from '~/core/leading';

type LegacyLeadingPage = Omit<LeadingPage, 'links' | 'title'> & {
    title?: string;
    links?: unknown[];
};

function link(value: unknown): unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return value;
    }

    return {
        ...value,
        ...(!('title' in value) && 'name' in value && {title: value.name}),
        ...(!('href' in value) && 'url' in value && {href: value.url}),
        ...('links' in value && Array.isArray(value.links) && {links: value.links.map(link)}),
    };
}

/** Normalize legacy YAML spelling only after the CLI has resolved publication URLs. */
export function prepareLeadingPage(data: LegacyLeadingPage, title?: string) {
    const {blocks, ...leading} = data;

    if ('blocks' in data && (!Array.isArray(blocks) || blocks.length)) {
        return data;
    }

    // When all blocks were excluded by conditions, keep the page heading and layout.
    return {
        ...leading,
        title: data.title ?? title ?? '',
        links: Array.isArray(data.links) ? data.links.map(link) : (data.links ?? []),
    };
}
