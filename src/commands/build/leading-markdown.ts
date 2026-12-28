import type {BlocksConfig, TransformerRaw} from '@gravity-ui/page-constructor/server';
import type {LeadingPage} from '~/core/leading';

import {config, contentTransformer, yfmTransformer} from '@gravity-ui/page-constructor/server';

type Language = Parameters<TransformerRaw>[0];

/** Use the constructor's own parsers to select only the fields authored in Markdown. */
export function transformLeadingMarkdown(
    leading: LeadingPage,
    lang: Language,
    transform: TransformerRaw,
) {
    if (!Array.isArray(leading.blocks)) {
        return leading;
    }

    const customConfig: BlocksConfig = {};
    for (const [key, rules] of Object.entries(config)) {
        const list = Array.isArray(rules) ? rules : [rules];
        const mapped = list.map((rule) =>
            rule.transformer === yfmTransformer ? {...rule, transformer: transform} : rule,
        );
        customConfig[key] = Array.isArray(rules) ? mapped : mapped[0];
    }

    const {blocks} = contentTransformer({
        content: {blocks: leading.blocks},
        options: {lang, customConfig},
    });

    return {...leading, blocks};
}

export function getLeadingMarkdown(leading: LeadingPage, lang: Language) {
    const strings = new Set<string>();
    transformLeadingMarkdown(leading, lang, (_lang, value) => {
        strings.add(value);
        return value;
    });

    return [...strings];
}
