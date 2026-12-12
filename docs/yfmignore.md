# `.yfmignore`

A `.yfmignore` file in the project root lists the files and directories the
CLI should skip while parsing, validating, building and indexing. It is
useful for drafts, temporary files, large asset folders and generated
content that should not be processed or reported as missing.

When there is no `.yfmignore` file, the behaviour does not change.

## Example

```text
# ignore drafts and tmp
drafts/**
tmp/**

# ignore images but keep logos
assets/images/**
!assets/images/logos/**
```

## Syntax

- One pattern per line. Blank lines are ignored.
- Lines starting with `#` are comments.
- `*` matches any characters except `/`.
- `**` matches any number of path segments, for example `docs/**/draft.md`
  matches both `docs/draft.md` and `docs/a/b/draft.md`.
- `?` matches a single character, for example `chapter-?.md`.
- `[abc]` and `[a-z]` match a single character from a set or a range.
- A pattern ending with `/`, for example `tmp/`, ignores the whole directory.
- A pattern without `/`, for example `*.tmp.md`, matches a file or directory
  name at any depth.
- A pattern starting with `!` re-includes a previously ignored path. The last
  matching pattern wins, so `!assets/images/logos/**` after
  `assets/images/**` keeps the logos.
- Patterns are resolved relative to the project root: the directory of the
  `.yfm` configuration file, or the build input directory. Windows-style `\`
  separators are normalized to `/`.

## How it interacts with `--ignore`

Patterns from `.yfmignore` are added to the `--ignore` / `ignore`
configuration of the build command (see `src/commands/build/config.ts`).
Both lists apply together: a file is skipped when it matches either list.
Negated patterns are also passed through to the `glob` ignore list, and the
matcher in `src/core/ignore/yfmignore.ts` (`createYfmignoreMatcher`) is the
reference implementation for negation semantics.

## Implementation

- `src/core/ignore/yfmignore.ts` — `parseYfmignore`, `createYfmignoreMatcher`,
  `filterIgnoredFiles`, `loadYfmignore` and `toIgnoreGlobs`.
- `src/core/ignore/yfmignore.spec.ts` — unit tests (run with `npm run test`).
