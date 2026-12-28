import type {PageState} from '../../../services/entry/types';

import {describe, expect, it} from 'vitest';

import {readCliHostFeatures} from './host-features';

function page(features: Hash = {}, data: Hash = {}) {
    return {
        lang: 'ru',
        router: {pathname: 'ru/guide'},
        data: {meta: {}, ...data},
        ...features,
    } as PageState;
}

describe('standard client features', () => {
    it('does not transfer unrelated configuration to the browser', () => {
        const state = page({
            analytics: {gtm: {}, metrika: [null, {}, {id: 0}, {id: 'bad'}]},
            private: true,
        });
        expect(readCliHostFeatures(state, {})).toBeUndefined();
    });

    it('keeps only per-page public analytics settings and the original pathname', () => {
        const analytics = {
            gtm: {id: 'GTM-XYZ', mode: 'notification', secret: 'private'},
            metrika: [{id: 42, params: {trackLinks: true}, extra: 'private'}, {id: 84}],
        };

        expect(readCliHostFeatures(page({analytics}), {})).toEqual({
            analytics: {
                gtm: {id: 'GTM-XYZ', mode: 'notification', pathname: 'ru/guide'},
                metrika: [{id: 42, params: {trackLinks: true}}, {id: 84}],
            },
        });
    });

    it('passes feedback only when enabled by the host', () => {
        const feedback = {url: '/feedback'};
        const enabled = page({feedback, viewerInterface: {'feedback-comment': true}});
        const disabled = page({feedback, viewerInterface: {feedback: false}});

        expect(readCliHostFeatures(enabled, {})).toEqual({
            feedback: {url: '/feedback', page: 'ru/guide', showComment: true},
        });
        expect(readCliHostFeatures(disabled, {})).toBeUndefined();
        const footerOnly = page({feedback, viewerInterface: {'feedback-aside': false}});
        expect(readCliHostFeatures(footerOnly, {})).toEqual({
            feedback: {url: '/feedback', page: 'ru/guide', showAside: false},
        });
    });

    it('forwards PDF settings and labels even when the reader hides the TOC', () => {
        const label = {title: 'Preview', description: 'Limited access', theme: 'info'};
        const pdfLink = 'guide.pdf';
        const pdfIconConfig = {position: 'header', size: 'M', icon: '_assets/guide.svg'};
        const hidden = {viewerInterface: {toc: false}};

        expect(readCliHostFeatures(page({}, {pdfLink}), {label})).toEqual({
            pdf: {href: pdfLink},
            tocLabel: label,
        });
        expect(readCliHostFeatures(page(hidden, {pdfLink}), {label})).toEqual({
            pdf: {href: pdfLink},
            tocLabel: label,
        });
        expect(readCliHostFeatures(page(hidden, {pdfLink, pdfIconConfig}), {label})).toEqual({
            pdf: {href: pdfLink, ...pdfIconConfig},
            tocLabel: label,
        });
    });

    it('leaves display defaults and validation to Client and forwards only public fields', () => {
        const pdfIconConfig = {position: 'aside', size: 'XL', icon: 'file.svg', private: true};
        const label = {title: 'Preview', theme: 'custom', private: true};
        const state = page({}, {pdfLink: 'guide.pdf', pdfIconConfig});

        expect(readCliHostFeatures(state, {label})).toEqual({
            pdf: {href: 'guide.pdf', position: 'aside', size: 'XL', icon: 'file.svg'},
            tocLabel: {title: 'Preview', theme: 'custom'},
        });
    });

    it('uses the State hook project for search and creates only the active widget mount', () => {
        const widget = {projectId: {ru: 'my-project'}};
        const search = page({neuroExpert: {projectId: 'search-project'}});
        const disabled = page({}, {meta: {neuroExpert: {disabled: true}}});

        expect(readCliHostFeatures(search, {}, widget)).toEqual({
            neuroExpert: {type: 'search', projectId: 'search-project'},
        });
        expect(readCliHostFeatures(page(), {}, widget)).toEqual({
            neuroExpert: {type: 'widget'},
        });
        expect(readCliHostFeatures(disabled, {}, widget)).toBeUndefined();
        expect(readCliHostFeatures(page({lang: 'en'}), {}, widget)).toBeUndefined();
    });
});
