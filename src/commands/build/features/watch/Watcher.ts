import type {Run} from '~/commands/build';
import type {FSWatcher} from 'chokidar';

import {isAbsolute, relative, sep} from 'node:path';
import chokidar from 'chokidar';

import {Defer, normalizePath} from '~/core/utils';

type Event = {
    type: 'add' | 'unlink' | 'change';
    file: NormalizedPath;
};

/**
 * Returns true when `path` is `dir` itself or lives inside it.
 * Used to keep the build output (which lives inside the watched input
 * directory in the usual `-i . -o ./output` setup) out of watch events:
 * every rebuild writes output files there, and feeding those writes back
 * into the watcher copies them into the staging input, triggers another
 * rebuild and another browser reload, forever.
 */
export function isInsideDir(dir: string, path: string) {
    const rel = relative(dir, path);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export class Watcher {
    readonly events: AsyncIterable<Event>;

    private watcher: FSWatcher;

    constructor(run: Run) {
        this.watcher = chokidar.watch(run.originalInput, {
            ignoreInitial: true,
            // Ignore the whole output directory: its files (including the
            // atomic-write `*.tmp.<timestamp>.<random>` files, which vanish
            // on rename and used to surface as ENOENT errors from Run.copy)
            // are build artifacts, not sources.
            ignored: (path: string) => isInsideDir(run.output, path),
        });

        let event = new Defer<Event | null>();
        let wait = new Defer<void>();

        const queue: Event[] = [];

        let busy = false;
        async function unqueue(item: Event) {
            queue.push(item);
            if (busy) {
                return;
            }
            busy = true;
            while (queue.length) {
                event.resolve(queue.shift() as Event);
                await wait.promise;
            }
            busy = false;
        }

        // @ts-ignore
        this.watcher.on('all', (type: Event['type'], path: AbsolutePath) => {
            const file = normalizePath(relative(run.originalInput, path));
            unqueue({type, file});
        });

        this.events = (async function* () {
            let value: Event | null = null;

            // eslint-disable-next-line no-cond-assign
            while ((value = await event.promise)) {
                event = new Defer<Event | null>();

                yield value;

                wait.resolve();
                wait = new Defer();
            }
        })();
    }
}
