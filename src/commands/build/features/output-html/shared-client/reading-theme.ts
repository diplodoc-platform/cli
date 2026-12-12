import type {ReadingTheme} from '@diplodoc/client-next/ui';

type StaticTheme = Extract<ReadingTheme, 'light' | 'dark'>;
type StorageArea = 'localStorage' | 'sessionStorage';

const PREFERENCE = 'diplodoc:reading-theme';
const LEGACY_THEME = 'theme';
// The legacy CLI writes only sessionStorage.theme. Remember what this host last mirrored
// so an old tab cannot overwrite a newer choice from another tab just by reloading.
const LAST_MIRRORED = 'diplodoc:mirrored-reading-theme';

function isStaticTheme(value: unknown): value is StaticTheme {
    return value === 'light' || value === 'dark';
}

function getStorage(area: StorageArea): Storage {
    return area === 'localStorage' ? window.localStorage : window.sessionStorage;
}

function read(area: StorageArea, key: string): StaticTheme | undefined {
    try {
        const value = getStorage(area).getItem(key);
        return isStaticTheme(value) ? value : undefined;
    } catch {
        return undefined;
    }
}

function write(area: StorageArea, key: string, value: string) {
    try {
        getStorage(area).setItem(key, value);
        return true;
    } catch {
        // Static sites may run with either storage area disabled.
        return false;
    }
}

function saveTheme(value: ReadingTheme) {
    if (!isStaticTheme(value)) {
        return;
    }

    const persisted = write('localStorage', PREFERENCE, value);
    if (write('sessionStorage', LEGACY_THEME, value)) {
        write('sessionStorage', LAST_MIRRORED, persisted ? value : '');
    }
}

function restoreTheme(): StaticTheme {
    const saved = read('localStorage', PREFERENCE);
    const legacy = read('sessionStorage', LEGACY_THEME);
    const mirrored = read('sessionStorage', LAST_MIRRORED);

    if (legacy && legacy !== mirrored) {
        if (saved === legacy || write('localStorage', PREFERENCE, legacy)) {
            write('sessionStorage', LAST_MIRRORED, legacy);
        }
        return legacy;
    }

    if (saved && saved !== legacy && write('sessionStorage', LEGACY_THEME, saved)) {
        write('sessionStorage', LAST_MIRRORED, saved);
    }

    return saved ?? legacy ?? 'light';
}

/** Static publications share the reader's preference with pages rendered by the legacy client. */
export const staticReadingTheme = {
    initial: 'light',
    available: ['light', 'dark'],
    restore: restoreTheme,
    save: saveTheme,
} as const;
