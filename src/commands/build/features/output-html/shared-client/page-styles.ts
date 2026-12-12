export interface PageStyleChunk {
    readonly file: string;
    readonly name?: string;
    readonly css?: readonly string[];
    readonly imports?: readonly string[];
    readonly dynamicImports?: readonly string[];
}

type PageKind = 'leading' | 'constructor';

// Preserve the entry cascade, then lazy article features, then the selected page renderer.
export function collectPageStyles(
    files: Readonly<Record<string, PageStyleChunk | undefined>>,
    entryKey: string,
    pageKind?: PageKind,
): string[] {
    const styles = new Set<string>();
    const visited = new Set<string>();
    const selectedRoots = new Set<string>();
    const aggregate = files['style.css'];
    if (aggregate) {
        styles.add(aggregate.file);
    }

    function collectRoots(roots: string[], includeSelected: boolean) {
        function visit(key: string) {
            const chunk = files[key];
            if (!chunk || visited.has(key)) {
                return;
            }

            // Mermaid creates the diagram after hydration. Its dynamic entry loads its own CSS.
            if (chunk.name === 'render-mermaid') {
                return;
            }

            if (chunk.name === 'leading-content' || chunk.name === 'constructor-content') {
                if (chunk.name !== `${pageKind}-content`) {
                    return;
                }
                if (!includeSelected) {
                    selectedRoots.add(key);
                    return;
                }
            }

            visited.add(key);
            for (const dependency of chunk.imports ?? []) {
                visit(dependency);
            }
            for (const css of chunk.css ?? []) {
                styles.add(css);
            }

            // Dynamic roots load after the static import graph, including the entry's own CSS.
            roots.push(...(chunk.dynamicImports ?? []));
        }

        for (const root of roots) {
            visit(root);
        }
    }

    collectRoots([entryKey], false);
    collectRoots([...selectedRoots], true);

    return [...styles];
}
