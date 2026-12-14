import type {Template} from '~/core/template';
import type {NeuroExpertBase} from '.';

import {createHash} from 'node:crypto';
import dedent from 'ts-dedent';

export function getNeuroExpertCsp(
    script: string,
    template: Pick<Template, 'getCspSources'>,
): Hash<string[]>[] {
    const resources = {
        'script-src': ['https://yastatic.net'],
        'connect-src': ['https://browserweb.s3.mdst.yandex.net', 'https://expert.yandex.ru'],
        'frame-src': ['https://expert.yandex.ru'],
        'font-src': ['https://yastatic.net'],
    };

    return Object.entries(resources).flatMap(([directive, sources]) => {
        const explicit = template.getCspSources(directive);
        const inherited =
            directive === 'frame-src' ? template.getCspSources('child-src') : undefined;
        const existing = explicit ?? inherited ?? template.getCspSources('default-src');
        if (existing && (!existing.length || existing.includes("'none'"))) {
            return [];
        }

        // A feature-only policy must still allow the publication's own bundles, fonts
        // and requests. Leave explicit host restrictions and nonce requirements intact.
        if (!explicit && (existing?.includes("'self'") ?? directive !== 'frame-src')) {
            sources.unshift("'self'");
        }

        // The standard stylesheet includes a WOFF2 font as a data URL.
        if (!existing && directive === 'font-src') {
            sources.push('data:');
        }

        if (!existing && directive === 'script-src') {
            const digest = createHash('sha256').update(script).digest('base64');
            sources.push(`'sha256-${digest}'`);
        }

        return [{[directive]: sources}];
    });
}

export function resolveByLang(
    map: Record<string, string> | undefined,
    lang: string,
): string | undefined {
    return map?.[lang] ?? map?.default ?? undefined;
}

// Quote host values as JavaScript data without leaving an HTML closing tag in an inline script.
function inlineJson(value: unknown): string {
    return JSON.stringify(value).replaceAll('<', '\\u003c');
}

export function getNeuroExpertScript(
    projectId: string,
    neuroExpert: NeuroExpertBase,
    customLabel?: string,
    metrikaIds?: number[],
): string {
    const settings = {
        projectId,
        hasOutsideClick: neuroExpert.hasOutsideClick,
        parentId: neuroExpert.parentId ?? 'neuro-expert-widget',
        customLabel,
    };

    const init =
        neuroExpert.type === 'search'
            ? dedent`
            const neuroExpertPreload = document.createElement("iframe");
            neuroExpertPreload.src = ${inlineJson('https://expert.yandex.ru/expert/projects/' + projectId + '/iframe')};
            neuroExpertPreload.loading = "eager";
            neuroExpertPreload.style.display = "none";
            neuroExpertPreload.setAttribute("aria-hidden", "true");
            document.body.appendChild(neuroExpertPreload);
        `
            : dedent`
            const widgets = document.getElementById("dc-widgets");
            if (!widgets) return;

            const neuroExpertDiv = document.createElement("div");
            neuroExpertDiv.id = ${inlineJson(settings.parentId)};
            neuroExpertDiv.className = "dc-neuro-expert-widget";

            neuroExpertScript.onload = () => {
                widgets.appendChild(neuroExpertDiv);
                window.initNeuroexpert(${inlineJson(settings)});
            };

            ${getNeuroExpertMetricsScript(metrikaIds)}
        `;

    // React hydrates the entire document. Wait for the client's committed widget portal
    // or search controls before appending anything among the server-rendered scripts.
    return dedent`
        document.addEventListener("diplodoc:neuroexpert-ready", () => {
            const neuroExpertScript = document.createElement('script');
            neuroExpertScript.type = "module";
            neuroExpertScript.src = "https://yastatic.net/s3/distribution/stardust/neuroexpert-widget/production/neuroexpert-widget.js";

            ${init}

            document.body.appendChild(neuroExpertScript);
        }, {once: true});
    `;
}

function getNeuroExpertMetricsScript(metrikaIds?: number[]): string {
    const idsJson = inlineJson(metrikaIds ?? []);

    return dedent`
        (function() {
            var neuroExpertMetrikaIds = ${idsJson};
            var neuroExpertInitType = "widget";
            var iframeActionMap = {
                "message-sent": "message"
            };

            function sendNeuroExpertGoal(action) {
                if (typeof ym === "undefined" || !neuroExpertMetrikaIds.length) {
                    return;
                }

                var params = {
                    action: action,
                    initType: neuroExpertInitType
                };

                for (var i = 0; i < neuroExpertMetrikaIds.length; i++) {
                    ym(neuroExpertMetrikaIds[i], "reachGoal", "DOCS_NEUROEXPERT_ACTION", params);
                }
            }

            neuroExpertDiv.addEventListener("click", function(e) {
                if (e.target.closest(".toggle-button")) {
                    requestAnimationFrame(function() {
                        var widgetPanel = neuroExpertDiv.querySelector(".widget");
                        if (widgetPanel && widgetPanel.classList.contains("visible")) {
                            sendNeuroExpertGoal("open");
                        }
                    });
                }
            });

            window.addEventListener("message", function(event) {
                if (event.origin !== "https://expert.yandex.ru") {
                    return;
                }

                var action = iframeActionMap[event.data && event.data.type];

                if (action) {
                    sendNeuroExpertGoal(action);
                }
            });
        })();
    `;
}
