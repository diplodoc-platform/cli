import type {IncludeMode} from './loader';

// TODO: move to global types
export type YfmString = string & {
    __interpolable: true;
};

export type Filter = {
    when?: string | boolean;
};

export type TextFilter = {
    text: string;
} & Filter;

export type RawTocLabel = {
    title: string;
    description?: string;
    theme?: string;
} & Filter;

export type WithItems<Item> = {
    items?: Item[];
};

export type PageAudience = 'agent' | 'common';

export type TocLlmsConfig = {
    description?: string;
    details?: string;
    url?: string;
};

export type RawToc = {
    visibility?: 'agent';
    path: NormalizedPath;
    noIndex?: boolean;
    llms?: TocLlmsConfig;
    pdf?: {
        startPages?: string[];
        endPages?: string[];
    };
    title?: YfmString | TextFilter[];
    label?: YfmString | TextFilter[] | RawTocLabel | RawTocLabel[];
    stage?: string;
    href?: YfmString & (RelativePath | URIString);
    navigation?: boolean | YfmString | Navigation;
    items?: RawTocItem[];
};

export type NavigationHeaderItem = Filter & {
    text?: string;
    type?: string;
    url?: string;
    [key: string]: unknown;
};

export type NavigationFooterMenuItem = {
    text: string;
    url?: string;
    target?: string;
};

export type NavigationFooter = {
    withDivider?: boolean;
    view?: 'normal' | 'clear';
    moreButtonTitle?: string;
    copyright?: string;
    logo?: string | object;
    logoWrapperClassName?: string;
    menuItems: NavigationFooterMenuItem[];
};

export type Navigation = {
    logo?: object;
    header?: {
        leftItems?: NavigationHeaderItem[];
        rightItems?: NavigationHeaderItem[];
    };
    footer?: NavigationFooter;
};

export type SearchGroup = true | {title: string};

export type RawTocItem = Filter & {
    searchGroup?: SearchGroup;
    visibility?: 'agent';
    hidden?: boolean;
    noIndex?: boolean;
    items?: RawTocItem[];
} & (RawEntryTocItem | RawNamedTocItem | RawIncludeTocItem);

export type RawEntryTocItem = {
    name?: YfmString;
    href: YfmString & (RelativePath | URIString);
};

export type RawNamedTocItem = {
    name: YfmString;
    href?: YfmString & (RelativePath | URIString);
};

type RawIncludeTocItem = {
    name?: YfmString;
    include: TocInclude;
};

export type TocInclude = {
    mode?: IncludeMode;
    path: RelativePath;
    includers?: Includer[];
};

export type Includer<T extends Hash = Hash> = {
    name: string;
} & T;

export type IncluderOptions<T extends Hash = Hash> = {
    /**
     * Relative to run.input include path
     */
    path: RelativePath;
} & T;

export type IncludeInfo = {
    from: NormalizedPath;
    mode: IncludeMode;
    content?: RawToc;
    base?: NormalizedPath | undefined;
};

export type Toc = {
    visibility?: 'agent';
    path: NormalizedPath;
    noIndex?: boolean;
    llms?: TocLlmsConfig;
    pdf?: {
        startPages?: string[];
        endPages?: string[];
    };
    id: string;
    title?: string;
    label?: {
        title: string;
        description?: string;
        theme?: string;
    };
    stage?: string;
    href?: NormalizedPath;
    navigation?: boolean | Navigation;
    items?: TocItem[];
};

export type TocItem = (NamedTocItem | EntryTocItem) & {
    searchGroup?: SearchGroup;
    labeled?: boolean;
    hidden?: boolean;
    noIndex?: boolean;
    visibility?: 'agent';
} & {
    id: string;
    items?: TocItem[];
};

export type EntryTocItem = {
    name: string;
    href: NormalizedPath;
    'restricted-access'?: string[];
    hidden?: boolean;
};

export type NamedTocItem = {
    name: string;
    href?: NormalizedPath;
    'restricted-access'?: string[];
};

export type GraphTocData = {type: 'toc'; data: Toc | undefined | Promise<Toc | undefined>};

type GraphTocIncludeData = {type: 'source'; data: undefined};

type GraphTocGeneratorData = {type: 'generator'; data: undefined};

type GraphEntryData = {type: 'entry'; data: unknown};

export type GraphData = GraphTocData | GraphTocIncludeData | GraphTocGeneratorData | GraphEntryData;
