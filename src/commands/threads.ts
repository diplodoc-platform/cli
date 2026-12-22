import type {PageLogLevel} from './build/run';
import type {LogConsumer, LogRecord} from '~/core/logger';
import type {WorkerOptions} from 'worker_threads';

import os from 'node:os';
import {isMainThread} from 'node:worker_threads';
import {get, omit} from 'lodash';
import pmap from 'p-map';
// @ts-ignore
import {Pool, Worker, registerSerializer, spawn} from 'threads';
// @ts-ignore
import {Observable, Subject} from 'threads/observable';
// @ts-ignore
import {expose} from 'threads/worker';

import {Defer, Graph, all, console, race, wait} from '~/core/utils';
import {Program, parse} from '~/commands';
import {LogLevel} from '~/core/logger';

let pool: Pool;
let program: Program;
let threads: Defer<ThreadAPI>[] = [];
let argv: string[] = [];

const MAX_TASKS_PER_WORKER = 50;

// Page diagnostics are merged by the owning build, across all workers.
type ThreadLog = LogRecord | {pageDiagnostic: {level: PageLogLevel; message: string}};
const workerLog = isMainThread ? undefined : new Subject<ThreadLog>();

function pageSender(level: PageLogLevel) {
    return workerLog
        ? (message: string) => workerLog.next({pageDiagnostic: {level, message}})
        : undefined;
}

export const sendPageDeprecation = pageSender(LogLevel.DEPRECATION);
export const sendPageInfo = pageSender(LogLevel.INFO);

type ThreadAPI = {
    init(argv: string[]): Promise<Subject<LogRecord>>;
    call(method: string, args: unknown[]): Promise<unknown>;
    logger(): Observable<ThreadLog>;
};

function writer(subject: Subject<ThreadLog>, level: string) {
    return function (...msgs: string[]) {
        subject.next({level, message: msgs.join(' ')});
    };
}

registerSerializer({
    deserialize(message: unknown, defaultHandler: Function) {
        if (isError(message)) {
            return Object.assign(new Error(message.message), omit(message, '__type'));
        }
        if (Graph.is(message)) {
            return Graph.deserialize(message);
        } else if (Array.isArray(message)) {
            return defaultHandler(
                message.map((item: unknown) => {
                    if (Graph.is(item)) {
                        return Graph.deserialize(item);
                    }

                    return item;
                }),
            );
        } else if (isObject(message)) {
            const graphs = Object.entries(message).filter(([, value]) => Graph.is(value));
            const parsed = Object.fromEntries(
                graphs.map(([key, value]) => [key, Graph.deserialize(value)]),
            );

            return defaultHandler({
                ...message,
                ...parsed,
            });
        } else {
            return defaultHandler(message);
        }
    },
    serialize(message: unknown, defaultHandler: Function) {
        if (isError(message)) {
            return defaultHandler({
                ...message,
                message: message.message,
                stack: message.stack,
                __type: '$$Error',
            });
        } else if (message instanceof Graph) {
            return defaultHandler(message.serialize());
        } else if (Array.isArray(message)) {
            return defaultHandler(
                message.map((item: unknown) => {
                    if (item instanceof Graph) {
                        return item.serialize();
                    }

                    return item;
                }),
            );
        } else if (isObject(message)) {
            const graphs = Object.entries(message).filter(([, value]) => value instanceof Graph);
            const serialized = Object.fromEntries(
                graphs.map(([key, value]) => [key, value.serialize()]),
            );

            return defaultHandler({
                ...message,
                ...serialized,
            });
        } else {
            return defaultHandler(message);
        }
    },
});

if (workerLog) {
    const subject = workerLog;
    const logger = {
        [Symbol.for(LogLevel.INFO)]: writer(subject, LogLevel.INFO),
        [Symbol.for(LogLevel.WARN)]: writer(subject, LogLevel.WARN),
        [Symbol.for(LogLevel.DEPRECATION)]: writer(subject, LogLevel.DEPRECATION),
        [Symbol.for(LogLevel.ERROR)]: writer(subject, LogLevel.ERROR),
    } as LogConsumer;

    expose({
        async init(argv: string[]) {
            const args = parse(argv);

            program = new Program();
            program.logger.pipe(logger);

            await program.init(args);
            await program.parse(argv);
        },
        async call(call: string, args: unknown[]) {
            const method = get(program, call);
            return method(...args);
        },
        logger() {
            return Observable.from(subject);
        },
    });
}

export async function init(_program: Program, runargv: string[]) {
    let {jobs, workerMaxOldSpace} = parse(runargv);

    if (jobs === true) {
        jobs = os.cpus().length - 1;
    }

    jobs = Number(jobs);
    workerMaxOldSpace = Number(workerMaxOldSpace);

    if (jobs <= 1) {
        return;
    }

    console.log(`Init ${jobs} processing threads`);

    program = _program;
    argv = runargv;
    threads = Array(jobs)
        .fill(true)
        .map(() => new Defer());

    if (isMainThread) {
        let index = 0;
        // eslint-disable-next-line new-cap
        pool = Pool(
            async () => {
                const defer = threads[index++];

                const workerOptions: WorkerOptions = {};
                if (workerMaxOldSpace > 0) {
                    workerOptions.resourceLimits = {
                        maxOldGenerationSizeMb: workerMaxOldSpace,
                    };
                }

                const thread = await spawn<ThreadAPI>(new Worker('./index', workerOptions));

                defer.resolve(thread);

                return thread;
            },
            {size: jobs, concurrency: MAX_TASKS_PER_WORKER},
        );
    }
}

export async function setup(pageLog?: Record<PageLogLevel, (message: string) => void>) {
    if (!threads.length) {
        return;
    }

    console.log('Wait for threads setup');

    const reset = wait(30000, () => {
        console.log('Threads setup timed out');
        threads.length = 0;
    });

    await race([
        all(
            threads.map(async (defer) => {
                const thread = await defer.promise;

                await thread.init(argv);

                const records = thread.logger();
                program.logger.subscribe({
                    subscribe: (receive) =>
                        records.subscribe((record: ThreadLog) => {
                            if ('pageDiagnostic' in record) {
                                const {level, message} = record.pageDiagnostic;
                                (pageLog ?? program.logger)[level](message);
                            } else {
                                receive(record);
                            }
                        }),
                });
            }),
        ).then(reset.skip),
        reset,
    ]);
}

export async function terminate(force = false) {
    if (!pool) {
        return;
    }

    await pool.terminate(force);
}

/** Keep two passes over the same items on the same workers. */
export async function concurrentlyWithAffinity<T>(
    items: T[],
    concurrency: number,
    iterator: (item: T, workerIndex?: number) => Promise<void>,
) {
    if (!pool || !threads.length || !items.length) {
        await pmap(items, (item) => iterator(item), {concurrency});
        return;
    }

    const count = Math.min(threads.length, items.length, concurrency);
    const partitions = Array.from({length: count}, () => [] as T[]);
    items.forEach((item, index) => partitions[index % count].push(item));

    await all(
        partitions.map((items, workerIndex) =>
            pmap(items, (item) => iterator(item, workerIndex), {
                concurrency: Math.min(MAX_TASKS_PER_WORKER, Math.floor(concurrency / count)),
            }),
        ),
    );
}

/** An optional argument position supplies a worker index assigned by concurrentlyWithAffinity. */
export function threaded(call: string, affinityArgument?: number) {
    return function (_originalMethod: unknown, context: ClassMethodDecoratorContext) {
        const methodName = context.name;

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        context.addInitializer(function (this: any) {
            const method = this[methodName];

            if (isMainThread) {
                this[methodName] = function (...args: unknown[]) {
                    if (pool && threads.length) {
                        const workerIndex =
                            affinityArgument === undefined ? undefined : args[affinityArgument];
                        if (typeof workerIndex === 'number') {
                            return threads[workerIndex].promise.then((thread) =>
                                thread.call(call, args),
                            );
                        }
                        return pool.queue((thread: ThreadAPI) => {
                            return thread.call(call, args);
                        });
                    } else {
                        return method.call(this, ...args);
                    }
                };
            } else {
                this[methodName] = method.bind(this);
            }
        });
    };
}

export function multicast(call: string) {
    return function (_originalMethod: unknown, context: ClassMethodDecoratorContext) {
        const methodName = context.name;

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        context.addInitializer(function (this: any) {
            const method = this[methodName];

            if (isMainThread) {
                this[methodName] = function (...args: unknown[]) {
                    if (pool && threads.length) {
                        return all(
                            threads.map(async (defer) => {
                                const thread = await defer.promise;

                                await thread.call(call, args);
                            }),
                        );
                    } else {
                        return method.call(this, ...args);
                    }
                };
            } else {
                this[methodName] = method.bind(this);
            }
        });
    };
}

function isObject(data: unknown): data is Object {
    return Boolean(data && typeof data === 'object');
}

function isError(data: unknown): data is Error {
    if (data instanceof Error) {
        return true;
    }
    return Boolean(
        data && typeof data === 'object' && '__type' in data && data.__type === '$$Error',
    );
}
