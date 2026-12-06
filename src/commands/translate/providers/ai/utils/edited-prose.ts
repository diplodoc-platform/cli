import type {SeedHint} from './cache';

/** Words in prose, excluding literal code, addresses and placeholder attributes. */
function proseText(text: string): string {
    return text
        .replace(/<g\b[^>]*ctype="code(?:_inline)?"[^>]*>[\s\S]*?<\/g>/g, ' ')
        .replace(
            /<x\b[^>]*ctype="code_open"[^>]*\/>[\s\S]*?(?:<x\b[^>]*ctype="code_close"[^>]*\/>|$)/g,
            ' ',
        )
        .replace(/(`+)[\s\S]*?\1/g, ' ')
        .replace(/(?:https?:\/\/|mailto:)[^\s<>]+/g, ' ')
        .replace(/<[^>]*>/g, ' ');
}

function proseWords(text: string): string[] {
    return (
        proseText(text)
            .toLowerCase()
            .match(/[\p{L}\p{M}]+/gu) || []
    );
}

/** Whether source-script characters occur in prose rather than protected data. */
export function hasSourceProse(text: string, marker: RegExp | null): boolean {
    return Boolean(marker && proseWords(text).some((word) => marker.test(word)));
}

/** Detect copied new prose, not old localized names or protected literal text. */
export function hasCopiedEdit(
    source: string,
    translation: string,
    hint: SeedHint | undefined,
    marker: RegExp | null,
    allowed: string[] = [],
): boolean {
    if (!hint || !marker) {
        return false;
    }
    const existing = new Set(proseWords([hint.source, hint.translation, ...allowed].join(' ')));
    const additions = new Set(
        proseWords(source).filter((word) => marker.test(word) && !existing.has(word)),
    );
    return proseWords(translation).some((word) => additions.has(word));
}

/** Detect source-script prose in a model answer while preserving explicit spellings and acronyms. */
export function hasResidualSourceProse(
    source: string,
    target: string,
    marker: RegExp | null,
    allowed: string[],
): boolean {
    if (!marker || !marker.test(target)) {
        return false;
    }
    const withoutLabels = (text: string) =>
        proseText(text).replace(/«[^»\n]+»|“[^”\n]+”|"[^"\n]+"/g, ' ');
    const scriptWord = new RegExp('(?:' + marker.source + ')+', 'gu');
    const words = (text: string) => withoutLabels(text).match(scriptWord) || [];
    const originals = new Set(words(source).map((word) => word.toLowerCase()));
    const spellings = new Set(allowed.flatMap(words).map((word) => word.toLowerCase()));
    const prose = withoutLabels(target);

    return Array.from(prose.matchAll(scriptWord)).some((match) => {
        const word = match[0];
        // Uncased scripts, acronyms, mixed-case technical abbreviations and
        // repeated-character number formats are not evidence of untranslated prose.
        if (!/^\p{Lu}?\p{Ll}+$/u.test(word) || spellings.has(word.toLowerCase())) {
            return false;
        }
        // A word can change inflection and still be embedded in target-script prose.
        const adjacent =
            prose.slice(Math.max(0, match.index - 1), match.index) +
            prose.slice(match.index + word.length, match.index + word.length + 1);
        return (
            originals.has(word.toLowerCase()) ||
            Array.from(adjacent).some((char) => /\p{L}/u.test(char) && !marker.test(char))
        );
    });
}
