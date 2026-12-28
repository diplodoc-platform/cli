import {uniq} from 'lodash';
// Expands `{{variable}}` references inside a preset value through the same resolver that provided the value, so nested preset variables resolve recursively.
// References to unknown or non-string values are left as-is.
// Cyclic references stop at the first repeated name, and the recursion depth is capped to guard against deeply chained presets.
const VARIABLE_REFERENCE = /\{{\s*([A-Za-z0-9_][A-Za-z0-9_.-]*)\s*\}\}/g;
const MAX_VARIABLE_DEPTH = 10;

function expandVariables(
    value: string,
    resolve: Resolver,
    track: (path: RelativePath, scope: string, prefix: string) => void,
    path: RelativePath,
    prefix: string | undefined,
    seen: ReadonlySet<string> = new Set(),
    depth = 0,
): string {
    if (depth >= MAX_VARIABLE_DEPTH) {
        return value;
    }
    return value.replace(VARIABLE_REFERENCE, (match, name: string) => {
        if (seen.has(name)) {
            return match;
        }
        const {value: nested, scope} = resolve(name);
        if (typeof nested !== 'string') {
            return match;
        }
        track(path, scope as string, full(prefix, name));
        const next = new Set(seen);
        next.add(name);
        return expandVariables(nested, resolve, track, path, prefix, next, depth + 1);
    });
}

export type Scope = {
    scope: Hash;
    path: string;
};

type Resolver = (path: string) => {
    track: (path: RelativePath, scope: string, prefix: string) => void;
    missed: (path: RelativePath, prefix: string) => void;
    keys: () => string[];
} & (
    | {
          value: unknown;
          scope: string;
      }
    | {
          value?: undefined;
          scope?: undefined;
      }
);

export function proxy<T extends object>(path: RelativePath, resolve: Resolver, prefix?: string) {
    const proxied = new Proxy(
        {},
        {
            has: (_target, prop: string) => {
                const {value, scope, track, missed} = resolve(prop);

                if (value === undefined) {
                    missed(path, full(prefix, prop));
                    return false;
                }

                track(path, scope, full(prefix, prop));

                return true;
            },

            get: (_target, prop: string) => {
                // @ts-ignore
                if (typeof Object.prototype[prop] === 'function') {
                    // @ts-ignore
                    return Object.prototype[prop].bind(proxied);
                }

                const {value, scope, track, missed} = resolve(prop);

                if (value === undefined && typeof prop !== 'symbol') {
                    missed(path, full(prefix, prop));
                    return undefined;
                }

                if (typeof prop === 'symbol') {
                    return value;
                }

                track(path, scope as string, full(prefix, prop));

                if (value && typeof value === 'object' && !Array.isArray(value)) {
                    return proxy(
                        path,
                        (prop: string) => ({
                            value: (value as Hash)[prop],
                            scope,
                            track,
                            missed,
                            keys: () => Object.keys(value),
                        }),
                        full(prefix, prop),
                    );
                }
                if (typeof value === 'string') {
                    return expandVariables(value, resolve, track, path, prefix);
                }

                return value;
            },

            getOwnPropertyDescriptor: (_target, prop: string) => {
                const {value, scope, track, missed} = resolve(prop);

                if (value === undefined) {
                    missed(path, full(prefix, prop));
                    return undefined;
                }

                track(path, scope, full(prefix, prop));
                const expanded =
                    typeof value === 'string'
                ? expandVariables(value, resolve, track, path, prefix)
                    : value;

                return {configurable: true, enumerable: true, expanded};
            },

            ownKeys: () => {
                const {keys} = resolve(path);

                return uniq(keys());
            },
        },
    ) as T;

    return proxied;
}

function full(prefix: string | undefined, prop: string) {
    return prefix ? prefix + '.' + prop : prop;
}
