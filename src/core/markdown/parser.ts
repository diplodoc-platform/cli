import type {MarkdownIt, StateInline, Token} from 'markdown-it';

import MarkdownItConstructor from 'markdown-it';

export type {StateCore} from '@diplodoc/transform/types';
export type {MarkdownIt, Token} from 'markdown-it';

export {MarkdownItConstructor};

export function observeInlineBackticks(
    md: MarkdownIt,
    observe: (state: StateInline, start: number, end: number, code: Token | undefined) => void,
): boolean {
    const rules: unknown = Reflect.get(md.inline.ruler, '__rules__');
    const nativeBackticks = Array.isArray(rules)
        ? rules.find((rule: {name?: string}) => rule.name === 'backticks')?.fn
        : undefined;

    if (typeof nativeBackticks !== 'function') {
        return false;
    }

    md.inline.ruler.at('backticks', (state, silent) => {
        const start = state.pos;
        const tokenCount = state.tokens.length;
        const matched: boolean = nativeBackticks(state, silent);
        if (matched && !silent) {
            const code = state.tokens.length > tokenCount ? state.tokens.at(-1) : undefined;
            observe(state, start, state.pos, code);
        }
        return matched;
    });
    return true;
}
