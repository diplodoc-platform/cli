import {describe, expect, it} from 'vitest';

import {
    createYfmignoreMatcher,
    filterIgnoredFiles,
    loadYfmignore,
    parseYfmignore,
    toIgnoreGlobs,
} from './yfmignore';

const EXAMPLE = `
# ignore drafts and tmp
drafts/**
tmp/

# ignore images but keep logos
assets/images/**
!assets/images/logos/**
`;

describe('parseYfmignore', () => {
    it('skips blank lines and comments', () => {
        expect(parseYfmignore('\n# comment\n\n')).toEqual([]);
    });

    it('parses positive and negated patterns', () => {
        expect(parseYfmignore('drafts/**\n!assets/images/logos/**\n')).toEqual([
            {pattern: 'drafts/**', negate: false},
            {pattern: 'assets/images/logos/**', negate: true},
        ]);
    });

    it('strips trailing slashes from directory patterns', () => {
        expect(parseYfmignore('tmp/\n')).toEqual([{pattern: 'tmp', negate: false}]);
    });

    it('normalizes Windows separators and a leading ./', () => {
        expect(parseYfmignore('assets\\images\\**\n./drafts/**\n')).toEqual([
            {pattern: 'assets/images/**', negate: false},
            {pattern: 'drafts/**', negate: false},
        ]);
    });
});

describe('createYfmignoreMatcher', () => {
    const matcher = createYfmignoreMatcher(parseYfmignore(EXAMPLE));

    it('ignores files under an ignored directory', () => {
        expect(matcher.isIgnored('drafts/guide.md')).toBe(true);
        expect(matcher.isIgnored('drafts/nested/guide.md')).toBe(true);
    });

    it('ignores files under a trailing-slash directory pattern', () => {
        expect(matcher.isIgnored('tmp/file.md')).toBe(true);
        expect(matcher.isIgnored('en/tmp/file.md')).toBe(true);
    });

    it('ignores files under a globbed directory pattern', () => {
        expect(matcher.isIgnored('assets/images/photo.png')).toBe(true);
        expect(matcher.isIgnored('assets/images/nested/photo.png')).toBe(true);
    });

    it('re-includes negated paths: the last matching pattern wins', () => {
        expect(matcher.isIgnored('assets/images/logos/logo.png')).toBe(false);
        expect(matcher.isIgnored('assets/images/logos/nested/logo.png')).toBe(false);
    });

    it('keeps files that match no pattern', () => {
        expect(matcher.isIgnored('en/index.md')).toBe(false);
        expect(matcher.isIgnored('assets/logo.png')).toBe(false);
    });

    it('matches `*`, `?` and `[abc]` within a segment', () => {
        const patterns = parseYfmignore('*.tmp.md\nen/chapter-?.md\nfile-[abc].md\n');
        const scoped = createYfmignoreMatcher(patterns);
        expect(scoped.isIgnored('en/guide.tmp.md')).toBe(true);
        expect(scoped.isIgnored('en/guide.md')).toBe(false);
        expect(scoped.isIgnored('en/chapter-1.md')).toBe(true);
        expect(scoped.isIgnored('en/chapter-12.md')).toBe(false);
        expect(scoped.isIgnored('file-b.md')).toBe(true);
        expect(scoped.isIgnored('file-d.md')).toBe(false);
    });

    it('matches `**` across any number of segments, including zero', () => {
        const scoped = createYfmignoreMatcher(parseYfmignore('docs/**/draft.md\n'));
        expect(scoped.isIgnored('docs/draft.md')).toBe(true);
        expect(scoped.isIgnored('docs/a/b/draft.md')).toBe(true);
        expect(scoped.isIgnored('docs/a/b/final.md')).toBe(false);
    });

    it('ignores nothing when there are no patterns', () => {
        expect(createYfmignoreMatcher([]).isIgnored('en/index.md')).toBe(false);
    });
});

describe('filterIgnoredFiles', () => {
    it('drops ignored files and keeps the rest', () => {
        const files = [
            'en/index.md',
            'drafts/guide.md',
            'assets/images/logos/logo.png',
            'assets/images/photo.png',
        ];
        expect(filterIgnoredFiles(files, parseYfmignore(EXAMPLE))).toEqual([
            'en/index.md',
            'assets/images/logos/logo.png',
        ]);
    });
});

describe('toIgnoreGlobs', () => {
    it('converts patterns to globs for config.ignore', () => {
        expect(toIgnoreGlobs(parseYfmignore(EXAMPLE))).toEqual([
            'drafts/**',
            '**/tmp/**',
            'assets/images/**',
            '!assets/images/logos/**',
        ]);
    });

    it('converts basename file patterns to recursive globs', () => {
        expect(toIgnoreGlobs(parseYfmignore('*.tmp.md\n'))).toEqual(['**/*.tmp.md']);
    });
});

describe('loadYfmignore', () => {
    it('returns an empty list when the file is missing', () => {
        expect(loadYfmignore('/definitely/not/a/real/project/root')).toEqual([]);
        expect(loadYfmignore(undefined)).toEqual([]);
    });
});
