import type {Run} from '~/commands/build';
import type {Template} from '~/core/template';
import type {Toc} from '~/core/toc';
import type {MarkdownData, PageData, PageState} from '../../../services/entry/types';

import {VFile} from '~/core/utils';

import {getHooks as getEntryHooks} from '../../../services/entry';

import {getSharedClientRenderer} from './render';

/** Single-page and print documents are generated after the individual entries. */
export async function renderAggregate(
    run: Run,
    htmlPath: NormalizedPath,
    data: PageData<MarkdownData>,
    state: PageState,
    toc: Toc,
    template: Template,
    options: {singlePage: true} | {pdfPage: true},
) {
    const renderer = getSharedClientRenderer(run);
    if ('pdfPage' in options) {
        state.data.cssLink = await renderer.articleStylesheets();
    }

    return renderer.render(
        {
            type: 'md',
            path: htmlPath,
            content: new VFile(htmlPath, data.html),
            meta: data.meta,
            info: {...data, entryGraph: run.entry.relations, varsGraph: run.vars.relations},
        },
        state,
        toc,
        htmlPath,
        async () => {
            run.entry.prepareHead(template, state, toc);
            await getEntryHooks(run.entry).Page.promise(template);
            return template;
        },
        options,
    );
}
