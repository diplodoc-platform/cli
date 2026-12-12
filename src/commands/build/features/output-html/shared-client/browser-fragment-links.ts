type FragmentLocation = Pick<URL, 'origin' | 'pathname' | 'search'>;

export function currentFragmentHref(
    target: FragmentLocation & Pick<URL, 'hash'>,
    current: FragmentLocation,
): string | undefined {
    if (
        !target.hash ||
        target.origin !== current.origin ||
        target.pathname !== current.pathname ||
        target.search === current.search
    ) {
        return undefined;
    }

    return current.pathname + current.search + target.hash;
}

export function refreshFragmentLinks(container: HTMLElement) {
    // A static file can qualify its path at build time. The request query is known only in the browser.
    for (const link of container.querySelectorAll<HTMLAnchorElement>(
        'a[data-cli-fragment][href]',
    )) {
        const href = currentFragmentHref(link, window.location);
        if (href !== undefined) {
            link.setAttribute('href', href);
        }
    }
}
