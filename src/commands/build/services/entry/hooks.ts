import type {Template} from '~/core/template';
import type {Toc} from '~/core/toc';
import type {VFile} from '~/core/utils';
import type {EntryData, MarkdownData, PageData, PageState} from './types';

import {AsyncSeriesBailHook, AsyncSeriesHook} from 'tapable';

import {generateHooksAccess} from '~/core/utils';

export function hooks(name: string) {
    return {
        /** Render an already assembled single-page or print document without dumping its entries again. */
        Aggregate: new AsyncSeriesBailHook<
            [
                NormalizedPath,
                PageData<MarkdownData>,
                PageState,
                Toc,
                Template,
                {singlePage: true} | {pdfPage: true},
            ],
            string | undefined
        >(['path', 'data', 'state', 'toc', 'template', 'options'], `${name}.Aggregate`),
        State: new AsyncSeriesHook<[PageState]>(['state'], `${name}.State`),
        Page: new AsyncSeriesHook<[Template]>(['template'], `${name}.Page`),
        Dump: new AsyncSeriesHook<[VFile<EntryData>]>(['vfile'], `${name}.Dump`),
    };
}

const [getHooks, withHooks] = generateHooksAccess('Entry', hooks);

export {getHooks, withHooks};
