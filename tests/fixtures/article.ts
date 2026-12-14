import {parse} from 'node-html-parser';

interface Article {
    html: string;
    headingHtml?: string;
    title: string;
    markdownHref?: string;
    meta: {script?: string[]; style?: string[]; noIndex?: boolean; robots?: string};
}

interface PageQuery {
    queryKey: string[];
    state: {
        data: {
            staticContent?: boolean;
            data: {article: Omit<Article, 'meta' | 'renderer'> & {metadata: Article['meta']}};
        };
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
        if (!article || content.length !== 1) {
            throw new Error('Expected exactly one shared article and its transferred state');
        }

        const expected = article.headingHtml
            ? `<h1 class="dc-doc-page__title">${article.headingHtml}</h1>\n${article.html}`
            : article.html;
        if (query?.state.data.staticContent) {
            if ('html' in article || 'headingHtml' in article) {
                throw new Error('Static article content must not be duplicated in the state');
            }
        } else if (content[0].innerHTML !== parse(expected).innerHTML) {
            throw new Error('Rendered article does not match the shared client state');
        }

        return {...article, html: content[0].innerHTML, meta: article.metadata};
    }

    throw new Error('Expected the v6 renderer');
}

/** The shared client exposes the indexing policy both in the HTML head and on hydration. */
export function hasNoIndex(html: string): boolean {
    const {meta} = readArticle(html);
    const tags = parse(html).querySelectorAll('head meta[name="robots"]');
    if (tags.length > 1 || tags[0]?.getAttribute('content') !== meta.robots) {
        throw new Error('Robots metadata in the HTML head does not match the shared client state');
    }

    return meta.robots === 'noindex';
}
