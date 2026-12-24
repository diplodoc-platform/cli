import type {LeadingPage} from '~/core/leading';

type LegacyLeadingPage = Omit<LeadingPage, 'links' | 'title'> & {
    title?: string;
    links?: unknown[];
    menu?: unknown;
    animated?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Resolve historical block names before the constructor selects its Markdown fields. */
export function normalizeConstructorBlocks(page: LeadingPage): LeadingPage {
    if (!Array.isArray(page.blocks)) {
        return page;
    }

    const blocks = page.blocks.map((block: unknown) => {
        if (isRecord(block)) {
            if (block.type === 'slider-new-block') {
                return {...block, type: 'slider-block'};
            }

            if (block.type === 'cards-layout-block') {
                return {...block, type: 'card-layout-block'};
            }
        }

        return block;
    });

    return {...page, blocks};
}

function link(value: unknown): unknown {
    if (!isRecord(value)) {
        return value;
    }

    const result: Record<string, unknown> = {
        ...value,
        ...(!('title' in value) && 'name' in value && {title: value.name}),
        ...(!('href' in value) && 'url' in value && {href: value.url}),
        ...(Array.isArray(value.links) && {links: value.links.map(link)}),
    };

    // An empty YAML field is null. Keep wrong non-empty types for Client validation.
    for (const key of ['description', 'href', 'target', 'imgSrc', 'links']) {
        if (result[key] === null) {
            delete result[key];
        }
    }

    return result;
}

// TOCs can reference YAML specifications or data examples. Their "links" may be
// records unrelated to navigation. Keep the document head and transfer no raw data.
function isDataDocument(data: LegacyLeadingPage) {
    const pageFields = [
        'title',
        'description',
        'nav',
        'blocks',
        'menu',
        'navigation',
        'fullScreen',
        'animated',
        'background',
        'html',
        'loadable',
    ];
    const linkFields = ['title', 'name', 'href', 'url', 'description', 'links', 'imgSrc', 'target'];

    return (
        !pageFields.some((key) => key in data) &&
        Array.isArray(data.links) &&
        data.links.every(
            (item) =>
                isRecord(item) &&
                Object.keys(item).length > 0 &&
                !linkFields.some((key) => key in item),
        )
    );
}

/** Normalize legacy YAML spelling only after the CLI has resolved publication URLs. */
export function prepareLeadingPage(data: LegacyLeadingPage, title?: string) {
    const {blocks, animated, nav, description, ...leading} = data;

    if ('blocks' in data && (!Array.isArray(blocks) || blocks.length)) {
        const {menu} = data;
        if (isRecord(menu) && menu.title === '' && Object.keys(menu).length === 1) {
            const page = {...data};
            delete page.menu;
            return page;
        }

        return data;
    }

    if (isDataDocument(data)) {
        return {title: title ?? '', links: []};
    }

    // When all blocks were excluded by conditions, keep the page heading and layout.
    return {
        ...leading,
        ...(animated !== undefined && (!blocks || typeof animated !== 'boolean') && {animated}),
        ...(description !== null && description !== undefined && {description}),
        title: data.title ?? title ?? nav?.title ?? '',
        links: Array.isArray(data.links) ? data.links.map(link) : (data.links ?? []),
    };
}
