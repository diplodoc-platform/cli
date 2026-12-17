import type {Meta} from '~/core/meta';
import type {Toc} from '~/core/toc';
import type {Contributor, VcsServiceConfig} from '~/core/vcs';
import type {PageState} from '../../../services/entry/types';

import {Stage} from '~/constants';
import {own} from '~/core/utils';

type PublicPerson = Partial<Pick<Contributor, 'name' | 'login' | 'url' | 'avatar'>>;
export type BylineConfig = Pick<VcsServiceConfig, 'authors' | 'contributors' | 'vcsPath'>;

// These optional source fields are absent from Client rc.7's declarations.
export type ArticleByline = {
    author?: PublicPerson;
    contributors?: PublicPerson[];
    editHref?: string;
};

function publicHref(value: unknown) {
    if (
        typeof value !== 'string' ||
        !/^(?:https?:\/\/|\/)[^/]/iu.test(value) ||
        /[\s\\\p{Cc}]/u.test(value) ||
        !URL.canParse(value, 'https://static.invalid/')
    ) {
        return undefined;
    }

    const url = new URL(value, 'https://static.invalid/');
    if (url.username || url.password) return undefined;
    const fragment = new URLSearchParams(url.hash.slice(1));
    for (const key of [...url.searchParams.keys(), ...fragment.keys()]) {
        if (
            /token|secret|password|signature|credential|api[-_]?key|^(?:auth|sig|key)$/iu.test(key)
        ) {
            return undefined;
        }
    }

    return value;
}

function publicPerson(person?: Contributor): PublicPerson | undefined {
    if (!person || typeof person !== 'object') return undefined;
    const name = typeof person.name === 'string' ? person.name.trim() : undefined;
    const login = typeof person.login === 'string' ? person.login.trim() : undefined;
    if (!name && !login) return undefined;

    const url = publicHref(person.url);
    const avatar = publicHref(person.avatar);
    return {
        ...(name ? {name} : {login}),
        ...(url && {url}),
        ...(avatar && {avatar}),
    };
}

function showCredit(option: BylineConfig['authors']) {
    return option?.enabled || option?.usePrepared;
}

function editable(page: Toc | Meta) {
    return (
        !(own(page, 'editable') && page.editable === false) &&
        page.stage !== Stage.PREVIEW &&
        page.stage !== Stage.TECH_PREVIEW
    );
}

/** Project the final entry State hook data onto the public static article contract. */
export function readArticleByline(
    {data, viewerInterface}: PageState,
    toc: Toc,
    config: BylineConfig,
): ArticleByline {
    if (data.leading) return {};

    const {meta} = data;
    const result: ArticleByline = {};
    if (!data.hideContributors && viewerInterface?.contributors !== false) {
        const author = showCredit(config.authors) && publicPerson(meta.author);
        if (author) result.author = author;

        if (showCredit(config.contributors) && Array.isArray(meta.contributors)) {
            const contributors = meta.contributors
                .map(publicPerson)
                .filter((person) => person !== undefined);
            if (contributors.length) result.contributors = contributors;
        }
    }

    // Only the host can resolve a public edit destination. Never derive it from a source path.
    if (
        config.vcsPath?.enabled &&
        viewerInterface?.edit !== false &&
        !data.hideEditControl &&
        !data.fullScreen &&
        !data.singlePage &&
        (data.vcsType === 'github' || data.vcsType === 'arcanum') &&
        editable(meta) &&
        editable(toc)
    ) {
        const href = publicHref(data.vcsUrl);
        if (href) result.editHref = href;
    }

    return result;
}
