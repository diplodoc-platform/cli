import {parse} from 'node-html-parser';

interface Article {
    renderer: 'shared' | 'legacy';
    html: string;
    title: string;
    markdownHref?: string;
    meta: {script?: string[]; style?: string[]; noIndex?: boolean; robots?: string};
}

interface PageQuery {
    queryKey: string[];
    state: {
        data: {data: {article: Omit<Article, 'meta' | 'renderer'> & {metadata: Article['meta']}}};
    };
}

/** Read the HTML used by the browser and verify that the shared client also rendered it. */
export function readArticle(html: string): Article {
    const page = parse(html);

    if (page.querySelector('html[data-client-renderer="new-cli"]')) {
        const payload = page.querySelector('script#diplodoc-app-state')?.rawText;
        if (!payload) throw new Error('Missing shared client state');

        const queries: PageQuery[] = JSON.parse(payload)['application.queries'].queries;
        const query = queries.find(({queryKey}) => queryKey[1] === 'cli-article');
        const article = query?.state.data.data.article;
        const content = page.querySelectorAll('article > [data-article-content]');
        if (
            !article ||
            content.length !== 1 ||
            content[0].innerHTML !== parse(article.html).innerHTML
        ) {
            throw new Error('Rendered article does not match the shared client state');
        }

        return {...article, meta: article.metadata, renderer: 'shared'};
    }

    const encoded = page.querySelector('script#diplodoc-state')?.rawText;
    if (!encoded) throw new Error('Missing legacy CLI state');

    const state = JSON.parse(
        encoded.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
    );
    return {...state.data, renderer: 'legacy'};
}

/** The shared client exposes the indexing policy both in the HTML head and on hydration. */
export function hasNoIndex(html: string): boolean {
    const {meta, renderer} = readArticle(html);
    if (renderer === 'legacy') {
        return meta.noIndex === true;
    }

    const tags = parse(html).querySelectorAll('head meta[name="robots"]');
    if (tags.length > 1 || tags[0]?.getAttribute('content') !== meta.robots) {
        throw new Error('Robots metadata in the HTML head does not match the shared client state');
    }

    return meta.robots === 'noindex';
}
