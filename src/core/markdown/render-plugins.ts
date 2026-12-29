import type {MarkdownIt} from 'markdown-it';

import {colorPlugin} from '@diplodoc/color-extension';
import {createNotesPlugin} from '@diplodoc/notes-extension/plugin';
import {transform as createCut} from '@diplodoc/cut-extension';
import {transform as createTabs} from '@diplodoc/tabs-extension';
import {noTranslate} from '@diplodoc/translation';
import {bold} from 'chalk';

export const notes = createNotesPlugin(bold, undefined, {directiveSyntax: 'enabled'});
export const cut = createCut({bundle: false, directiveSyntax: 'enabled'});
export const tabs = createTabs({
    bundle: false,
    directiveSyntax: 'enabled',
    features: {
        enabledVariants: {radio: true, regular: true, dropdown: true, accordion: true},
    },
});

export function createNoTranslatePlugin() {
    return noTranslate({mode: 'render'});
}

export function createColorPlugin() {
    return (md: MarkdownIt) => colorPlugin(md, {inline: true});
}
