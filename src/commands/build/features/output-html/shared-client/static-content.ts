import type {ArticlePageData} from '@diplodoc/client/ui';

import {createQueryClient} from '@diplodoc/client';

export function staticArticleCache(page: ArticlePageData) {
    const client = createQueryClient();

    client.setDefaultOptions({
        ...client.getDefaultOptions(),
        dehydrate: {
            serializeData(result: unknown) {
                if (!isRecord(result) || result.kind !== 'page' || result.data !== page) {
                    return result;
                }

                // Both the title markup and the body are already inside the article element.
                // Keep the live page intact until the server has finished rendering it.
                const {html: _html, headingHtml: _headingHtml, ...article} = page.article;
                return {...result, staticContent: true, data: {...page, article}};
            },
        },
    });

    return client;
}

interface StaticArticle {
    staticContent: true;
    data: {article: {id: string}};
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object';
}

function isStaticArticle(result: unknown): result is StaticArticle {
    return (
        isRecord(result) &&
        result.kind === 'page' &&
        result.staticContent === true &&
        isRecord(result.data) &&
        isRecord(result.data.article) &&
        typeof result.data.article.id === 'string'
    );
}

export function browserArticleCache() {
    const client = createQueryClient();

    client.setDefaultOptions({
        ...client.getDefaultOptions(),
        hydrate: {
            deserializeData(result: unknown) {
                if (!isStaticArticle(result)) {
                    return result;
                }

                const {staticContent: _staticContent, data, ...rest} = result;
                const body = document.querySelector('article > [data-article-content]');
                if (!body || body.getAttribute('data-article-id') !== data.article.id) {
                    throw new Error('Static CLI article does not match the rendered document');
                }

                return {
                    ...rest,
                    data: {...data, article: {...data.article, html: body.innerHTML}},
                };
            },
        },
    });

    return client;
}
