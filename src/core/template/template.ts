import type {Alternate} from '~/core/meta';

import {uniqBy} from 'lodash';
import MarkdownIt from 'markdown-it';
import {dedent} from 'ts-dedent';
import {getCSP} from 'csp-header';

import {
    bounded,
    get,
    getDepth,
    getDepthPath,
    normalizePath,
    resolveAbsoluteHref,
} from '~/core/utils';

import {compareAlternates, getFaviconType} from './utils';

enum ScriptPosition {
    Leading = 'leading',
    State = 'state',
    Trailing = 'trailing',
}

enum StylePosition {
    Leading = 'leading',
    Trailing = 'trailing',
}

type PositionInfo = {
    position: `${StylePosition}` | `${ScriptPosition}`;
};

type StyleInfo = PositionInfo & {
    value: string;
    inline: boolean;
    attrs: Hash<string | undefined>;
};

type ScriptInfo = PositionInfo & {
    value: string;
    inline: boolean;
    attrs: Hash<string | undefined>;
};

const RTL_LANGS = [
    'ar',
    'arc',
    'ckb',
    'dv',
    'fa',
    'ha',
    'he',
    'khw',
    'ks',
    'ps',
    'sd',
    'ur',
    'uz_AF',
    'yi',
];
const {escapeHtml} = new MarkdownIt().utils;

/**
 * Template builder for creating HTML pages programmatically.
 *
 * Supports flexible composition of HTML documents with metadata, styles, scripts,
 * CSP headers, and other elements. Uses builder pattern with method chaining.
 *
 * @example
 * ```typescript
 * const template = new Template('/docs/index.html', 'en');
 * template
 *     .setTitle('My Documentation')
 *     .addStyle('/assets/styles.css')
 *     .addBody('<div>Content</div>');
 * const html = template.dump();
 * ```
 */
export class Template {
    /** Whether the template's language is right-to-left (RTL) */
    get isRTL() {
        return RTL_LANGS.includes(this.lang);
    }

    /** Normalized path of the page (used for calculating base href) */
    readonly path: NormalizedPath;

    /** Language code for the page (e.g., 'en', 'ru', 'ar') */
    readonly lang: string;

    private signs: symbol[] = [];

    private title = '';

    private csp: Hash<string[]> = {};

    private cspDisabled = false;

    private meta: Hash[] = [];

    private styles: StyleInfo[] = [];

    private scripts: ScriptInfo[] = [];

    private body: string[] = [];

    private bodyClass: string[] = ['g-root', 'g-root_theme_light'];

    private faviconSrc = '';

    private canonical = '';

    private baseHref?: string;

    private alternates: Alternate[] = [];

    private tags: string[] = [];

    /**
     * Creates a new Template instance.
     *
     * @param path - Relative path of the page (will be normalized)
     * @param lang - Language code for the page
     * @param signs - Optional array of symbols for template identification/classification
     */
    constructor(path: RelativePath, lang: string, signs: symbol[] = []) {
        this.path = normalizePath(path);
        this.lang = lang;
        this.signs = signs;
    }

    /**
     * Checks if the template has a specific sign.
     *
     * @param sign - Symbol to check
     * @returns `true` if template has the sign
     */
    is(sign: symbol) {
        return this.signs.includes(sign);
    }

    /**
     * Escapes HTML entities in a string.
     *
     * @param string - String to escape
     * @returns Escaped string with HTML entities
     */
    escape(string: string) {
        return string.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    /**
     * Unescapes HTML entities in a string.
     *
     * IMPORTANT: This method should be serializable.
     *
     * @param string - String with HTML entities
     * @returns Unescaped string
     */
    unescape(string: string) {
        // IMPORTANT: This method should be serializable
        return string.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    }

    /**
     * Sets the page title (overwrites previous value).
     *
     * @param title - Page title text
     * @returns Template instance for method chaining
     */
    @bounded setTitle(title: string) {
        this.title = title;

        return this;
    }

    /**
     * Adds a meta tag (can be called multiple times).
     *
     * @param props - Hash of meta tag attributes (e.g., `{name: 'description', content: '...'}`)
     * @returns Template instance for method chaining
     */
    @bounded addMeta(props: Hash) {
        this.meta.push(props);

        return this;
    }

    /**
     * Adds a CSS style (can be called multiple times).
     *
     * @param style - CSS file path or inline CSS content
     * @param options - Style options (position, inline, attrs) or legacy number parameter
     * @param options.position - Position in HTML: 'leading' (in head) or 'trailing' (end of body). Default: 'leading'
     * @param options.inline - Whether style is inline. Default: false
     * @param options.attrs - Additional HTML attributes
     * @returns Template instance for method chaining
     */
    @bounded addStyle(style: string, options: Partial<StyleInfo> | number = {}) {
        if (typeof options === 'number') {
            options = {};
        }

        options = {
            position: StylePosition.Leading,
            inline: false,
            attrs: {},
            ...options,
        };

        this.styles.push({
            ...(options as StyleInfo),
            value: style,
        });

        return this;
    }

    /**
     * Adds a JavaScript script (can be called multiple times).
     *
     * @param script - JS file path or inline JS content
     * @param options - Script options (position, inline, attrs) or legacy number parameter
     * @param options.position - Position in HTML: 'leading' (in head), 'state' (after body opening), or 'trailing' (end of body). Default: 'trailing'
     * @param options.inline - Whether script is inline. Default: false
     * @param options.attrs - Additional HTML attributes
     * @returns Template instance for method chaining
     */
    @bounded addScript(script: string, options: Partial<ScriptInfo> | number = {}) {
        if (typeof options === 'number') {
            options = {};
        }

        options = {
            position: StylePosition.Trailing,
            inline: false,
            attrs: {},
            ...options,
        };

        this.scripts.push({
            ...(options as ScriptInfo),
            value: script,
        });

        return this;
    }

    /**
     * Adds content to the body (can be called multiple times, content is concatenated).
     *
     * @param body - HTML body content
     * @returns Template instance for method chaining
     */
    @bounded addBody(body: string) {
        this.body.push(body);

        return this;
    }

    /**
     * Adds CSS classes to the body tag (can be called multiple times).
     *
     * @param classes - CSS class names to add
     * @returns Template instance for method chaining
     */
    @bounded addBodyClass(...classes: string[]) {
        this.bodyClass.push(...classes);

        return this;
    }

    /**
     * Disables CSP injection for this template.
     * When disabled, all addCsp() calls become no-ops.
     *
     * @param disabled - Whether to disable CSP
     * @returns Template instance for method chaining
     */
    @bounded setCspDisabled(disabled: boolean) {
        this.cspDisabled = disabled;

        return this;
    }

    /**
     * Merges CSP (Content Security Policy) directives (can be called multiple times).
     * No-op when setCspDisabled(true) has been called.
     *
     * @param rules - CSP directives hash (e.g., `{'script-src': ["'self'", "'nonce-abc'"]}`)
     * @returns Template instance for method chaining
     */
    @bounded addCsp(rules: Hash<string[]>) {
        if (this.cspDisabled) {
            return;
        }

        for (const [key, records] of Object.entries(rules)) {
            this.csp[key] = this.csp[key] || [];
            this.csp[key].push(...records);
        }
    }

    /**
     * Sets the favicon source URL (overwrites previous value).
     *
     * @param faviconSrc - Favicon file path or URL
     * @returns Template instance for method chaining
     */
    @bounded setFaviconSrc(faviconSrc: string) {
        this.faviconSrc = faviconSrc;

        return this;
    }

    /**
     * Sets the canonical URL (overwrites previous value).
     *
     * @param canonical - Canonical link URL
     * @returns Template instance for method chaining
     */
    @bounded setCanonical(canonical: string) {
        this.canonical = canonical;

        return this;
    }

    /**
     * Overrides the base URL used by relative links in the generated page.
     *
     * @param baseHref - Absolute base URL, including its trailing slash
     * @returns Template instance for method chaining
     */
    @bounded setBaseHref(baseHref: string | undefined) {
        this.baseHref = baseHref;

        return this;
    }

    /**
     * Adds alternate language links (can be called multiple times, duplicates are removed).
     *
     * @param alternates - Array of alternate link objects with href and hreflang
     * @returns Template instance for method chaining
     */
    @bounded addAlternates(alternates: Alternate[]) {
        this.alternates = uniqBy(this.alternates.concat(alternates), get('href'));

        return this;
    }

    /**
     * Sets page tags (overwrites previous value).
     *
     * @param tags - Page tags
     * @returns Template instance for method chaining
     */
    @bounded setTags(tags: string[]) {
        this.tags = tags.filter((tag) => !tag.startsWith('_')).map(escapeHtml);

        return this;
    }

    getCspSources(directive: string): readonly string[] | undefined {
        return this.csp[directive];
    }

    getScriptNonce() {
        return nonce(this.csp, 'script-src');
    }

    getScripts() {
        return this.scripts.map((script) => ({...script, nonce: nonce(this.csp, 'script-src')}));
    }

    /** Collect the document data after page hooks, without serializing an HTML shell. */
    getHead() {
        const {title, meta, faviconSrc, alternates, baseHref} = this;
        const links = alternates
            .map((item) => ({
                ...item,
                href: resolveAbsoluteHref(item.href, baseHref),
            }))
            .sort(compareAlternates);

        return {
            title,
            canonical: this.canonical || undefined,
            meta: [...meta],
            links,
            favicon: faviconSrc
                ? {rel: 'icon', href: faviconSrc, type: getFaviconType(faviconSrc)}
                : undefined,
            policy: Object.keys(this.csp).length ? getCSP({directives: this.csp}) : undefined,
        };
    }

    /**
     * Generates the final HTML string from the template.
     *
     * Calculates base href, formats all metadata, styles, scripts, and body content
     * into a complete HTML document. Automatically handles RTL languages and CSP nonces.
     *
     * @returns Complete HTML document as string
     */
    dump() {
        const {lang, title, styles, scripts, body, bodyClass, faviconSrc, canonical, tags} = this;
        const base = this.baseHref || getDepthPath(getDepth(this.path) - 1);
        const {links, favicon, policy} = this.getHead();
        const metadata = [
            ...tags.map((tag) => ({property: 'article:tag', content: tag})),
            ...this.meta,
        ];

        // ts-dedent re-indents every line of a multi-line interpolation,
        // which corrupts whitespace-significant content (e.g. <pre><code> blocks) inside body
        // insert body via a placeholder so its newlines stay untouched
        const BODY = '\x00BODY\x00';

        return dedent`
            <!DOCTYPE html>
            <html lang="${lang}" dir="${this.isRTL ? 'rtl' : 'ltr'}">
                <head>
                    <meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1.0">
                    <base href="${base}" />
                    <title>${title}</title>
                    ${canonical ? `<link rel="canonical" href="${canonical}">` : ''}
                    ${links.map(alternate).join('\n')}
                    ${metadata.map(meta).join('\n')}
                    ${policy ? meta({'http-equiv': 'Content-Security-Policy', content: policy}) : ''}
                    <style type="text/css">html, body {min-height:100vh; height:100vh;}</style>
                    ${faviconSrc && `<link rel="icon" type="${favicon?.type}" href="${faviconSrc}">`}
                    ${leading(scripts).map(script(this.csp)).join('\n')}
                    ${leading(styles).map(style(this.csp)).join('\n')}
                </head>
                <body class="${bodyClass.join(' ')}">
                    ${BODY}
                    ${state(scripts).map(script(this.csp)).join('\n')}
                    ${trailing(scripts).map(script(this.csp)).join('\n')}
                    ${trailing(styles).map(style(this.csp)).join('\n')}
                </body>
            </html>
        `.replace(BODY, () => body.join('\n') || `<div id="root"></div>`);
    }
}

function leading<T extends PositionInfo>(array: T[]) {
    return array.filter(({position}) => position === 'leading');
}

function state<T extends PositionInfo>(array: T[]) {
    return array.filter(({position}) => position === 'state');
}

function trailing<T extends PositionInfo>(array: T[]) {
    return array.filter(({position}) => position === 'trailing');
}

function meta(record: Hash<string>) {
    return `<meta ${attributes(record)}>`;
}

function alternate({href, rel = 'alternate', hreflang, type, title}: Alternate) {
    return `<link ${attributes({rel, href, hreflang, type, title})} />`;
}

function style(csp: Hash<string[]> | undefined) {
    return function ({value, inline, attrs}: StyleInfo) {
        if (inline) {
            return dedent`
                <style ${attributes({...attrs, nonce: nonce(csp, 'style-src')})}>
                    ${value}
                </style>
            `;
        }

        return `<link ${attributes({
            ...attrs,
            type: 'text/css',
            rel: 'stylesheet',
            href: value,
            nonce: nonce(csp, 'style-src'),
        })}/>`;
    };
}

function script(csp: Hash<string[]> | undefined) {
    return function ({value, inline, attrs}: StyleInfo) {
        if (inline) {
            return dedent`
                <script ${attributes({
                    type: 'application/javascript',
                    ...attrs,
                    nonce: nonce(csp, 'script-src'),
                })}>
                    ${value}
                </script>
            `;
        }

        return `<script ${attributes({
            type: 'application/javascript',
            defer: '',
            ...attrs,
            src: value,
            nonce: nonce(csp, 'script-src'),
        })}></script>`;
    };
}

function nonce(csp: Hash<string[]> | undefined, scope: string): string | undefined {
    if (!csp || !csp[scope]) {
        return;
    }

    for (const rule of csp[scope]) {
        const match = /^(?:nonce=([a-zA-Z0-9+/_-]+=*)|'nonce-([a-zA-Z0-9+/_-]+=*)')$/u.exec(rule);
        if (match) {
            return match[1] ?? match[2];
        }
    }

    return undefined;
}

function attributes(attrs: Hash<string | undefined>) {
    return Object.keys(attrs)
        .reduce((acc, key) => {
            const value = attrs[key];

            if (value === '') {
                acc += ` ${key}`;
            } else if (value !== undefined) {
                acc += ` ${key}="${value}"`;
            }

            return acc;
        }, '')
        .trim();
}
