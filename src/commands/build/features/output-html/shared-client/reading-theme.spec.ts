import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {restoreTheme, useStaticReadingTheme} from './reading-theme';

const preference = 'diplodoc:reading-theme';
const mirrored = 'diplodoc:mirrored-reading-theme';

function storage(initial: Record<string, string> = {}) {
    const values = new Map(Object.entries(initial));

    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem(key: string, value: string) {
            values.set(key, value);
        },
    };
}

function unavailable(): never {
    throw new Error('Storage access denied');
}

type ThemeControl = ReturnType<typeof useStaticReadingTheme>;

function renderThemeControl(): ThemeControl {
    let control: ThemeControl | undefined;

    function Probe() {
        control = useStaticReadingTheme();
        return null;
    }

    renderToStaticMarkup(createElement(Probe));
    if (!control) {
        throw new Error('Reading theme control did not render');
    }

    return control;
}

afterEach(() => vi.unstubAllGlobals());

describe('static reading theme', () => {
    it('keeps the initial render light and restores the saved theme for legacy pages', () => {
        const sessionStorage = storage();
        vi.stubGlobal('window', {localStorage: storage({[preference]: 'dark'}), sessionStorage});

        expect(renderThemeControl().value).toBe('light');
        expect(sessionStorage.getItem('theme')).toBeNull();

        expect(restoreTheme()).toBe('dark');
        expect(sessionStorage.getItem('theme')).toBe('dark');
        expect(sessionStorage.getItem(mirrored)).toBe('dark');
    });

    it('imports a legacy change, then honors a newer preference from another tab', () => {
        const localStorage = storage({[preference]: 'light'});
        const sessionStorage = storage({theme: 'dark', [mirrored]: 'light'});
        vi.stubGlobal('window', {localStorage, sessionStorage});

        expect(restoreTheme()).toBe('dark');
        expect(localStorage.getItem(preference)).toBe('dark');
        expect(sessionStorage.getItem(mirrored)).toBe('dark');

        localStorage.setItem(preference, 'light');

        expect(restoreTheme()).toBe('light');
        expect(sessionStorage.getItem('theme')).toBe('light');
        expect(sessionStorage.getItem(mirrored)).toBe('light');
    });

    it('persists a supported selection in both stores and ignores system mode', () => {
        const localStorage = storage();
        const sessionStorage = storage();
        vi.stubGlobal('window', {localStorage, sessionStorage});

        const control = renderThemeControl();
        expect(control.options).toEqual(['light', 'dark']);

        control.onChange('dark');
        control.onChange('system');

        expect(localStorage.getItem(preference)).toBe('dark');
        expect(sessionStorage.getItem('theme')).toBe('dark');
        expect(sessionStorage.getItem(mirrored)).toBe('dark');
    });

    it('keeps a session-only choice until local storage accepts writes again', () => {
        const localStorage = storage({[preference]: 'light'});
        const sessionStorage = storage({theme: 'light', [mirrored]: 'light'});
        vi.stubGlobal('window', {localStorage, sessionStorage});

        const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation(unavailable);
        renderThemeControl().onChange('dark');

        expect(restoreTheme()).toBe('dark');
        expect(localStorage.getItem(preference)).toBe('light');
        expect(sessionStorage.getItem(mirrored)).not.toBe('dark');

        blocked.mockRestore();

        expect(restoreTheme()).toBe('dark');
        expect(localStorage.getItem(preference)).toBe('dark');
        expect(sessionStorage.getItem(mirrored)).toBe('dark');
    });

    it('uses the saved preference with session storage disabled', () => {
        const localStorage = storage({[preference]: 'dark'});
        vi.stubGlobal('window', {
            localStorage,
            get sessionStorage() {
                return unavailable();
            },
        });

        expect(restoreTheme()).toBe('dark');
        renderThemeControl().onChange('light');
        expect(localStorage.getItem(preference)).toBe('light');
    });

    it('retains the last tab preference when local storage is unavailable', () => {
        vi.stubGlobal('window', {
            get localStorage() {
                return unavailable();
            },
            sessionStorage: storage({theme: 'dark', [mirrored]: 'dark'}),
        });

        expect(restoreTheme()).toBe('dark');
    });

    it('falls back to light when both stores are blocked', () => {
        vi.stubGlobal('window', {
            get localStorage() {
                return unavailable();
            },
            get sessionStorage() {
                return unavailable();
            },
        });

        expect(restoreTheme()).toBe('light');
        expect(() => renderThemeControl().onChange('dark')).not.toThrow();
    });

    it('ignores unsupported values in both stores', () => {
        vi.stubGlobal('window', {
            localStorage: storage({[preference]: 'system'}),
            sessionStorage: storage({theme: 'unknown'}),
        });

        expect(restoreTheme()).toBe('light');
    });
});
