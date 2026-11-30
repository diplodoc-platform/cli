import {readFileSync, realpathSync, statSync} from 'node:fs';
import {dirname, isAbsolute, relative, resolve, sep} from 'node:path';
import {DEFAULT_SCHEMA, Type, load} from 'js-yaml';

export function parseYamlWithIncludes(
    content: string,
    path: string,
    directory: string,
    onInclude?: (relativePath: string) => void,
) {
    // Ordinary YAML has no explicit tags. Keep the default parser for that common case.
    if (!content.includes('!')) {
        return {data: load(content, {filename: path}), hasIncludes: false};
    }

    let hasIncludes = false;
    let root: string | undefined;

    function parse(source: string, file: string, parents: string[]): unknown {
        const include = new Type('!include', {
            kind: 'scalar',
            resolve: (name) => typeof name === 'string' && Boolean(name.trim()),
            construct(name: string) {
                hasIncludes = true;
                if (isAbsolute(name)) {
                    throw new Error(`Expected a relative !include path in ${file}: ${name}`);
                }

                // Resolve symlinks before checking the directory boundary and cycles.
                root ??= realpathSync(directory);
                const requested = resolve(dirname(file), name);
                // Watch the written path even when the fragment is temporarily absent.
                onInclude?.(relative(directory, requested));
                const target = realpathSync(requested);
                const subpath = relative(root, target);
                if (subpath === '..' || subpath.startsWith('..' + sep) || isAbsolute(subpath)) {
                    throw new Error(`!include outside the project directory: ${target}`);
                }

                if (target !== requested) {
                    onInclude?.(subpath);
                }

                const chain = [...parents, realpathSync(file)];
                if (chain.includes(target)) {
                    throw new Error(`Circular !include: ${[...chain, target].join(' -> ')}`);
                }
                if (!statSync(target).isFile()) {
                    throw new Error(`Expected a file for !include: ${target}`);
                }

                // js-yaml constructs tags synchronously, including values used by YAML merges.
                return parse(readFileSync(target, 'utf8'), target, chain);
            },
        });

        return load(source, {filename: file, schema: DEFAULT_SCHEMA.extend([include])});
    }

    const data = parse(content, path, []);

    return {data, hasIncludes};
}
