import {normalizePath} from '@diplodoc/cli/lib/utils';

export function parsePathChange(rawLine: string) {
    // Keep the accepted status and pathname syntax shared with the full history parser.
    const match = rawLine.trim().match(/^([ADMRT])\s+([^\s]+)(?:\s+([^\s]+))?$/);
    if (!match) {
        return undefined;
    }
    const [, status, from, to] = match;
    if (!isUsefulPath(from) || (to && !isUsefulPath(to))) {
        return undefined;
    }

    return {status, from: normalizePath(from), to: normalizePath(to || '')};
}

export function isUsefulPath(path: string) {
    return path.endsWith('.md') || path.endsWith('.yaml');
}

// null records a deletion and is distinct from a path that has not been found yet.
export type MTimeEffects = Map<NormalizedPath, number | null>;

export class MTimeLog {
    readonly effects: MTimeEffects = new Map();

    private commit = '';

    private header = false;

    private mtime = 0;

    private currentEffects: MTimeEffects = new Map();

    private initialCommit?: string;

    private paths?: ReadonlySet<NormalizedPath>;

    constructor(initialCommit?: string, paths?: ReadonlySet<NormalizedPath>) {
        this.initialCommit = initialCommit;
        this.paths = paths;
    }

    // Once the latest effect for every path is known, older commits cannot alter the result.
    read(line: string): boolean {
        if (line.startsWith('commit ')) {
            this.finishCommit();
            if (
                (this.initialCommit && this.commit.startsWith(this.initialCommit)) ||
                this.effects.size === this.paths?.size
            ) {
                return true;
            }
            this.commit = line.slice(7).trim();
            this.header = true;
            this.mtime = 0;
        } else if (this.commit && this.header) {
            if (line.startsWith('date:')) {
                this.mtime = Math.floor(Date.parse(line.slice(5).trim()) / 1000) || 0;
            } else if (!line.trim()) {
                this.header = false;
            }
        } else if (this.commit && /^[ADMR]\s+/.test(line)) {
            const change = parsePathChange(line);
            if (change) {
                this.apply(change);
            }
        }

        return false;
    }

    finishCommit() {
        // Apply a complete commit in its original status order. Within a commit the last
        // effect wins. Across commits the first effect wins because the log is newest first.
        for (const [path, value] of this.currentEffects) {
            this.effects.set(path, value);
        }
        this.currentEffects.clear();
    }

    private apply({status, from, to}: NonNullable<ReturnType<typeof parsePathChange>>) {
        if (status === 'R' && this.mtime) {
            this.set(to, this.mtime);
        }
        if (status === 'D' || status === 'R') {
            this.set(from, null);
        } else if (this.mtime) {
            this.set(from, this.mtime);
        }
    }

    private set(path: NormalizedPath, value: number | null) {
        if (!this.effects.has(path) && (!this.paths || this.paths.has(path))) {
            this.currentEffects.set(path, value);
        }
    }
}
