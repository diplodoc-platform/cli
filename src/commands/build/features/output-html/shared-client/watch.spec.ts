import {afterEach, describe, expect, it, vi} from 'vitest';

import {watchEntry} from './watch';

describe('CLI watch preview', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('sends an encoded entry path and reloads only when that same entry changes', () => {
        const path = "ru/a & b's.md";
        const reload = vi.fn();
        const close = vi.fn();
        const connection = {onmessage: vi.fn(), close};
        const eventSource = vi.fn((_url: URL) => connection);
        vi.stubGlobal('EventSource', eventSource);
        vi.stubGlobal('window', {location: {reload}});

        watchEntry(path);

        const [url] = eventSource.mock.calls[0];
        expect(url.origin).toBe('http://localhost:3000');
        expect(url.pathname).toBe('/update');
        expect(url.searchParams.get('page')).toBe(path);

        connection.onmessage({data: 'other.md'});
        expect(reload).not.toHaveBeenCalled();
        connection.onmessage({data: path});
        expect(close).toHaveBeenCalledOnce();
        expect(reload).toHaveBeenCalledOnce();
    });
});
