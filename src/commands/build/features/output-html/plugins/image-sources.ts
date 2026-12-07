import type {StateCore, Token} from '~/core/markdown/parser';
import type {MarkdownItPluginCb} from '@diplodoc/transform/types';

import {filterTokens} from '~/core/utils';

type ImageSource = {file: NormalizedPath; line: number; src: string};

type Options = {path: NormalizedPath};

export function getImageSources(tokens: Token[]): ImageSource[] {
    return tokens.flatMap((token) => (token.meta?.imageSources as ImageSource[] | undefined) || []);
}

export default ((md, {path}) => {
    const lineOffsets = new WeakMap<Token, number>();
    // Inline image tokens have no source map of their own.
    const rules: unknown = Reflect.get(md.inline.ruler, '__rules__');
    const parseImage: Parameters<typeof md.inline.ruler.at>[1] | undefined = Array.isArray(rules)
        ? rules.find((rule: {name: string}) => rule.name === 'image')?.fn
        : undefined;

    if (parseImage) {
        md.inline.ruler.at('image', (state, silent) => {
            const start = state.pos;
            const matched = parseImage(state, silent);
            const image = state.tokens.at(-1);
            if (matched && !silent && image?.type === 'image') {
                lineOffsets.set(image, state.src.slice(0, start).split('\n').length - 1);
            }

            return matched;
        });
    }

    const collect = (state: StateCore) => {
        filterTokens(state.tokens, 'inline', (inline, {commented}) => {
            if (commented || !inline.children) {
                return;
            }

            const sources: ImageSource[] = [];
            filterTokens(inline.children, 'image', (image, {commented}) => {
                if (commented || image.attrGet('yfm_patched')) {
                    return;
                }

                const file = (state.env.path as NormalizedPath | undefined) || path;
                const line = (inline.map?.[0] ?? 0) + (lineOffsets.get(image) ?? 0) + 1;
                const src = image.attrGet('src');
                if (src) {
                    sources.push({file, line, src: String(src)});
                }
            });

            if (sources.length) {
                inline.meta = {...inline.meta, imageSources: sources};
            }
        });
    };

    try {
        md.core.ruler.before('images', 'image_sources', collect);
    } catch {
        md.core.ruler.after('inline', 'image_sources', collect);
    }
}) as MarkdownItPluginCb<Options>;
