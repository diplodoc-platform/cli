import type {StaticFeatureOptions} from '@diplodoc/client/static';
import type {Toc} from '~/core/toc';
import type {NeuroExpertBase} from '../../neuro-expert';
import type {PageState} from '../../../services/entry/types';

import {resolveByLang} from '../../neuro-expert/utils';

function readAnalytics({analytics, router}: PageState): StaticFeatureOptions['analytics'] {
    const {gtm, metrika} = analytics ?? {};
    const counters = Array.isArray(metrika)
        ? metrika.flatMap((counter) => {
              if (!Number.isSafeInteger(counter?.id) || counter.id <= 0) {
                  return [];
              }

              const {id, params} = counter;
              return [{id, ...(params && typeof params === 'object' && {params})}];
          })
        : [];

    const hasGtm = typeof gtm?.id === 'string' && gtm.id.length > 0;
    if (!hasGtm && !counters.length) {
        return undefined;
    }

    return {
        ...(hasGtm && {
            gtm: {
                id: gtm.id,
                mode: gtm.mode === 'notification' ? 'notification' : 'base',
                pathname: router.pathname,
            },
        }),
        ...(counters.length && {metrika: counters}),
    };
}

function readPdf({data}: PageState): StaticFeatureOptions['pdf'] {
    const {pdfLink, pdfIconConfig} = data;
    if (typeof pdfLink !== 'string' || !pdfLink) {
        return undefined;
    }

    const {position, size, icon} = pdfIconConfig ?? {};
    return {
        href: pdfLink,
        ...(typeof position === 'string' && {position}),
        ...(typeof size === 'string' && {size}),
        ...(typeof icon === 'string' && {icon}),
    };
}

function readLabel({label}: Pick<Toc, 'label'>): StaticFeatureOptions['tocLabel'] {
    if (!label?.title) {
        return undefined;
    }

    const {title, description, theme} = label;
    return {title, description, theme};
}

function readNeuroExpert(
    state: PageState,
    config?: NeuroExpertBase,
): StaticFeatureOptions['neuroExpert'] {
    // The State hook already resolved the search project for the current language.
    if (state.neuroExpert?.projectId) {
        return {type: 'search', projectId: state.neuroExpert.projectId};
    }

    // The widget is initialized by the Page hook. Only its mount point belongs to the UI.
    const override = state.data.meta?.neuroExpert;
    const options = {...config, ...(override && typeof override === 'object' ? override : {})};
    if (
        options.type !== 'search' &&
        !options.disabled &&
        resolveByLang(options.projectId, state.lang)
    ) {
        return {type: 'widget'};
    }

    return undefined;
}

/** Only transfer the public options needed by the current document's controls. */
export function readCliHostFeatures(
    state: PageState,
    toc: Pick<Toc, 'label'>,
    neuroExpertConfig?: NeuroExpertBase,
): StaticFeatureOptions | undefined {
    const analytics = readAnalytics(state);
    const pdf = readPdf(state);
    const tocLabel = readLabel(toc);
    const neuroExpert = readNeuroExpert(state, neuroExpertConfig);
    const feedback =
        state.viewerInterface?.feedback !== false && state.feedback?.url
            ? {
                  url: state.feedback.url,
                  page: state.router.pathname,
                  ...(state.viewerInterface?.['feedback-comment'] === true && {showComment: true}),
                  ...(state.viewerInterface?.['feedback-aside'] === false && {showAside: false}),
              }
            : undefined;

    if (!analytics && !pdf && !tocLabel && !feedback && !neuroExpert) {
        return undefined;
    }

    return {
        ...(analytics && {analytics}),
        ...(pdf && {pdf}),
        ...(tocLabel && {tocLabel}),
        ...(feedback && {feedback}),
        ...(neuroExpert && {neuroExpert}),
    };
}
