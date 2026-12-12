import assets from '@diplodoc/cli/manifest';

// Query timestamps describe this build, not a difference in the generated content.
export function normalizeQueryTimes(html: string): string {
    return html.replace(/<script[^>]+id="diplodoc-app-state"[^>]*>[^<]*<\/script>/g, (state) =>
        state.replace(/("(?:dataUpdatedAt|dehydratedAt)":)\d{13}\b/g, (_, key) => key + '0'),
    );
}

export function platformless(text: string): string {
    let index = 1;

    return (
        hashless(normalizeQueryTimes(text))
            .replace(/id="inline-code-id-[a-zA-Z0-9]{8}"/g, () => `id="inline-code-id-${index++}"`)
            .replace(/\r\n/g, '\n')
            // Fix for XML equiv-text attributes in Windows - handle various patterns
            .replace(/equiv-text="[\r\n]+&#10;"/g, 'equiv-text="&#10;"')
            .replace(/equiv-text="[\r\n]+&amp;#10;"/g, 'equiv-text="&amp;#10;"')
            // Also normalize any other attributes that might have line ending issues
            .replace(/(ctype|id)="[\r\n]+(.*?)"/g, '$1="$2"')
            .replace(/\w{8}-\w{4}-\w{4}-\w{4}-\w{12}/g, 'UUID')
            .replace(
                /(content"?[:=]{1}[" ]{1}Diplodoc.*? )v\d+\.\d+\.\d+(?:-[\w-]+(?:\.[\w-]+)*)?/g,
                `$1vDIPLODOC-VERSION`,
            )
            .replace(
                /(aria-controls=\\":term_element\\" tabindex=\\"\d\\" id=\\")[a-zA-Z0-9]{1,10}/g,
                `$1vTERM-ID`,
            )
            .replace(/(\\(?![/"'])){1,2}/g, '/')
            .replace(
                /id=\\"inline-code-id-[a-zA-Z0-9]{8}\\"/g,
                () => `id="inline-code-id-${index++}"`,
            )
    );
}

export function hashless(text: string): string {
    return text
        .replace(/(_bundle\/new-client\/shared-client-[\w.-]+)-[\w-]{8}\./g, '$1-hash.')
        .replace(/-[a-z0-9]{12,16}\./g, '-hash.')
        .replace(/(rnd|svg)-[a-z0-9]{3,8}__/g, 'rnd-hash__')
        .replace(/(\/|\\)[a-z0-9]{12,16}-(index|registry|resources)\./g, '/hash-$2.');
}

/**
 * Replaces hashed bundle filenames from the client manifest with stable labels
 * and sorts bundle references to normalize platform-dependent ordering.
 *
 * Examples: "app-3ff8bc0b40bc2914.js" → "app-js",
 *           "vendor-00121562c7b7d3b5.rtl.css" → "vendor-rtl-css",
 *           "976-40cbc1d2518eb8ea.js" → "chunk-js" (numeric webpack chunk ID).
 */
// Matches a dynamic client chunk reference: a numeric (webpack/rspack id) base
// with a content hash, e.g. `_bundle/572-d105b8fc819aff93.rtl.css`,
// `_bundle/189-ab12cd34ef56.js`.
const DYNAMIC_CHUNK = String.raw`_bundle\/\d+-[a-f0-9]{12,16}(?:\.[a-z0-9]+)*\.[a-z0-9]+`;

/**
 * Removes dynamic (numeric-id) client chunks from both the file list and any
 * references inside content.
 *
 * These chunks are an internal detail of the client bundler: their count,
 * extensions and even existence change between `@diplodoc/client` releases
 * (e.g. 5.7.11 → 5.7.13 added `572-*.css` / `572-*.rtl.css`). Asserting them
 * makes snapshots depend on the exact client version, so a floating
 * `npm install` (Arcadia) diverges from a locked `npm ci` (GitHub). Stripping
 * them keeps snapshots stable across client patch releases while still
 * asserting the named bundles (app/vendor/search/extensions).
 */
function stripDynamicChunks(text: string): string {
    // Fast path. Besides being cheaper, this guard is essential: `bundleless` is
    // also applied to binary asset content (fonts, images), and the punctuation
    // cleanup below would otherwise corrupt random `,,`/`[,`/`,]` byte sequences.
    // Binary content never contains a literal `_bundle/<id>-<hash>` reference.
    if (!new RegExp(DYNAMIC_CHUNK).test(text)) {
        return text;
    }

    // <script ... src="_bundle/572-hash.js"></script>
    text = text.replace(
        new RegExp(`<script\\b[^>]*?${DYNAMIC_CHUNK}[^>]*?>\\s*<\\/script>`, 'g'),
        '',
    );
    // <link ... href="_bundle/572-hash.css" ...>
    text = text.replace(new RegExp(`<link\\b[^>]*?${DYNAMIC_CHUNK}[^>]*?\\/?>`, 'g'), '');
    // JSON/array string element: "_bundle/572-hash.css" (optionally escaped as \"...\").
    text = text.replace(new RegExp(`\\\\?"${DYNAMIC_CHUNK}\\\\?",?`, 'g'), '');
    // Any remaining bare reference (e.g. a file-list entry that is exactly the chunk).
    text = text.replace(new RegExp(DYNAMIC_CHUNK, 'g'), '');
    // Tidy up array punctuation left behind by removed elements.
    return text
        .replace(/\[\s*,/g, '[')
        .replace(/,\s*\]/g, ']')
        .replace(/,\s*,/g, ',');
}

export function bundleless(text: string): string {
    // On Windows the CLI may emit `_bundle\file` or JSON-escaped `_bundle\\/file`.
    // Collapse any mix of backslashes and forward slashes after `_bundle` into `/`.
    text = text.replace(/_bundle[/\\]+/g, '_bundle/');

    // Drop nondeterministic dynamic chunks before mapping named bundles.
    text = stripDynamicChunks(text);

    for (const entry of Object.values(assets)) {
        for (const files of Object.values(entry)) {
            for (const filename of files) {
                const match = filename.match(
                    /^([a-z0-9]+)-[a-f0-9]{12,16}((?:\.[a-z]+)*)\.([a-z]+)$/,
                );
                if (!match) continue;

                const [, rawBase, suffixes, ext] = match;
                // Numeric (dynamic) chunks are handled by stripDynamicChunks above.
                if (/^\d+$/.test(rawBase)) continue;

                const suffixPart = suffixes.replace(/\./g, '-').slice(1); // ".rtl" → "rtl"
                const label = suffixPart ? `${rawBase}-${suffixPart}-${ext}` : `${rawBase}-${ext}`;
                const escapedSuffixes = suffixes.replace(/\./g, '\\.');
                const pattern = new RegExp(
                    `${rawBase}-[a-f0-9]{12,16}${escapedSuffixes}\\.${ext}`,
                    'g',
                );
                text = text.replace(pattern, label);
            }
        }
    }

    return sortBundleTokens(text);
}

/**
 * Sorts contiguous runs of `_bundle/` references so snapshots stay stable
 * regardless of manifest ordering or platform.
 *
 * Pass 1 (line-level): sorts groups of consecutive lines containing `_bundle/`
 * — handles HTML `<link>` / `<script>` tags on separate lines.
 *
 * Pass 2 (inline): sorts groups of `_bundle/` tokens on the same line separated
 * only by punctuation — handles JSON arrays like `"cssLink":["_bundle/b","_bundle/a"]`.
 */
function sortBundleTokens(text: string): string {
    const bundleRe = /_bundle\/[a-z0-9][-a-z0-9]*/;

    // --- Pass 1: line-level sort ---
    const lines = text.split('\n');
    let i = 0;
    while (i < lines.length) {
        if (!bundleRe.test(lines[i])) {
            i++;
            continue;
        }
        const start = i;
        while (i < lines.length && bundleRe.test(lines[i])) {
            i++;
        }
        if (i - start < 2) continue;

        const slice = lines.slice(start, i);
        const sorted = [...slice].sort((a, b) => {
            const ka = a.match(bundleRe)?.[0] ?? '';
            const kb = b.match(bundleRe)?.[0] ?? '';
            if (ka < kb) {
                return -1;
            }
            if (ka > kb) {
                return 1;
            }
            return 0;
        });
        for (let j = 0; j < sorted.length; j++) {
            lines[start + j] = sorted[j];
        }
    }
    text = lines.join('\n');

    // --- Pass 2: inline sort (JSON arrays, etc.) ---
    const tokenRe = /_bundle\/[a-z0-9][-a-z0-9]*/g;
    const hits: {start: number; end: number; value: string}[] = [];
    let m;
    while ((m = tokenRe.exec(text)) !== null) {
        hits.push({start: m.index, end: m.index + m[0].length, value: m[0]});
    }
    if (hits.length < 2) return text;

    // Gap between two tokens is "glue" when it contains no alphanumeric chars
    // (ignoring `_bundle` substrings that may appear in the gap).
    const isGlue = (gap: string) => !/[a-zA-Z0-9]/.test(gap.replace(/_bundle/g, ''));

    // Group consecutive same-line tokens into runs.
    const runs: number[][] = [[0]];
    for (let idx = 1; idx < hits.length; idx++) {
        const gap = text.slice(hits[idx - 1].end, hits[idx].start);
        if (!gap.includes('\n') && isGlue(gap)) {
            runs[runs.length - 1].push(idx);
        } else {
            runs.push([idx]);
        }
    }

    // Sort each run with 2+ tokens, rewriting from the end to preserve offsets.
    for (let r = runs.length - 1; r >= 0; r--) {
        const run = runs[r];
        if (run.length < 2) continue;

        const values = run.map((idx) => hits[idx].value);
        const sorted = [...values].sort();
        if (values.every((v, idx) => v === sorted[idx])) continue;

        for (let k = run.length - 1; k >= 0; k--) {
            const {start: s, end: e} = hits[run[k]];
            text = text.slice(0, s) + sorted[k] + text.slice(e);
        }
    }

    return text;
}
