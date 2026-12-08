import {afterEach, describe, expect, it, vi} from 'vitest';

import {restoreTheme} from './reading-theme';

function storage(initial: Record<string, string> = {}) {
    const values = new Map(Object.entries(initial));
    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
    };
}

describe('static CLI reading theme', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('leaves defaults and unrelated preferences alone', () => {
        const localStorage = storage({theme: 'dark', 'diplodoc:reading-theme': 'system'});
        const sessionStorage = storage();
        vi.stubGlobal('window', {localStorage, sessionStorage});

        expect(restoreTheme()).toBe('light');
        expect(sessionStorage.getItem('theme')).toBeNull();
        expect(localStorage.getItem('theme')).toBe('dark');
        expect(localStorage.getItem('diplodoc:reading-theme')).toBe('system');
    });

    it('restores a legacy choice, reconciles other tabs, and picks up rollback edits', () => {
        const localStorage = storage({theme: 'unrelated'});
        const sessionStorage = storage({theme: 'dark'});
        vi.stubGlobal('window', {localStorage, sessionStorage});

        expect(restoreTheme()).toBe('dark');
        expect(localStorage.getItem('diplodoc:reading-theme')).toBe('dark');

        localStorage.setItem('diplodoc:reading-theme', 'light');
        expect(restoreTheme()).toBe('light');
        expect(sessionStorage.getItem('theme')).toBe('light');

        sessionStorage.setItem('theme', 'dark');
        expect(restoreTheme()).toBe('dark');
        expect(localStorage.getItem('diplodoc:reading-theme')).toBe('dark');
        expect(localStorage.getItem('theme')).toBe('unrelated');
    });

    it('uses the available storage when the other is denied', () => {
        const window = {
            get localStorage(): Storage {
                throw new Error('Storage access denied');
            },
            sessionStorage: storage({theme: 'dark'}),
        };
        vi.stubGlobal('window', window);

        expect(restoreTheme()).toBe('dark');
        expect(restoreTheme()).toBe('dark');

        vi.stubGlobal('window', {
            localStorage: storage({'diplodoc:reading-theme': 'dark'}),
            get sessionStorage(): Storage {
                throw new Error('Storage access denied');
            },
        });
        expect(restoreTheme()).toBe('dark');
    });
});
