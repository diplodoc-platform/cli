/** Subscribe to the same entry path that the builder invalidates on edits. */
export function watchEntry(path: string) {
    const url = new URL('http://localhost:3000/update');
    url.searchParams.set('page', path);

    const source = new EventSource(url);
    source.onmessage = ({data}) => {
        if (data === path) {
            source.close();
            window.location.reload();
        }
    };
}
