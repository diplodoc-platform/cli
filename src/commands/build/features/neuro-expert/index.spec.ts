import type {NeuroExpertConfig} from './index';

import {createHash} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {describe, expect, it, vi} from 'vitest';

import {getNeuroExpertCsp, getNeuroExpertScript, resolveByLang} from './utils';

vi.mock('~/commands/build', () => ({
    getEntryHooks: vi.fn(),
    getBuildHooks: vi.fn(),
}));

vi.mock('~/core/program', () => ({
    getHooks: vi.fn(),
}));

vi.mock('~/commands', () => ({
    getBuildHooks: vi.fn(),
}));

const NEURO_EXPERT_PARENT_ID = 'neuro-expert-widget';

function createNeuroExpertConfig(overrides: Partial<NeuroExpertConfig['neuroExpert']> = {}) {
    return {
        neuroExpert: {
            projectId: {
                ru: 'ru-project-id',
                en: 'en-project-id',
                default: 'default-project-id',
            },
            hasOutsideClick: true,
            parentId: NEURO_EXPERT_PARENT_ID,
            disabled: false,
            ...overrides,
        },
    };
}

describe('NeuroExpert utils', () => {
    describe('getNeuroExpertCsp', () => {
        const script = getNeuroExpertScript('project', {type: 'widget'});
        const digest = createHash('sha256').update(script).digest('base64');

        function rules(policy: Hash<string[]> = {}) {
            return getNeuroExpertCsp(script, {getCspSources: (name) => policy[name]});
        }

        it('should return correct CSP rules', () => {
            const csp = rules();

            expect(csp).toHaveLength(4);
            expect(csp).toEqual([
                {
                    'script-src': ["'self'", 'https://yastatic.net', `'sha256-${digest}'`],
                },
                {
                    'connect-src': [
                        "'self'",
                        'https://browserweb.s3.mdst.yandex.net',
                        'https://expert.yandex.ru',
                    ],
                },
                {
                    'frame-src': ['https://expert.yandex.ru'],
                },
                {
                    'font-src': ["'self'", 'https://yastatic.net', 'data:'],
                },
            ]);
        });

        it('authorizes only the generated script for the current page', () => {
            const search = getNeuroExpertScript('project', {type: 'search'});
            const csp = getNeuroExpertCsp(search, {getCspSources: () => undefined});
            const sources = csp.find((rule) => rule['script-src'])?.['script-src'];

            expect(sources).toContain(
                `'sha256-${createHash('sha256').update(search).digest('base64')}'`,
            );
            expect(sources).not.toContain(`'sha256-${digest}'`);
            expect(sources).not.toContain("'unsafe-inline'");
        });

        it('respects host nonces and explicit restrictions without adding a hash or self', () => {
            const csp = rules({
                'script-src': ["'nonce-example'"],
                'connect-src': ["'none'"],
                'font-src': ['https://fonts.example'],
                'child-src': ["'none'"],
            });
            expect(csp).toEqual([
                {'script-src': ['https://yastatic.net']},
                {'font-src': ['https://yastatic.net']},
            ]);
            expect(rules({'default-src': ["'none'"]})).toEqual([]);
        });

        it('should include script-src for yastatic.net', () => {
            const csp = rules();
            const scriptSrc = csp.find((rule) => rule['script-src']);

            expect(scriptSrc).toBeDefined();
            expect(scriptSrc?.['script-src']).toContain('https://yastatic.net');
        });

        it('should include connect-src for s3.mdst.yandex.net', () => {
            const csp = rules();
            const connectSrc = csp.find((rule) => rule['connect-src']);

            expect(connectSrc).toBeDefined();
            expect(connectSrc?.['connect-src']).toContain('https://browserweb.s3.mdst.yandex.net');
        });

        it('should include frame-src for expert.yandex.ru', () => {
            const csp = rules();
            const frameSrc = csp.find((rule) => rule['frame-src']);

            expect(frameSrc).toBeDefined();
            expect(frameSrc?.['frame-src']).toContain('https://expert.yandex.ru');
        });

        it('should include font-src for yastatic.net', () => {
            const csp = rules();
            const fontSrc = csp.find((rule) => rule['font-src']);

            expect(fontSrc).toBeDefined();
            expect(fontSrc?.['font-src']).toContain('https://yastatic.net');
        });
    });

    describe('getNeuroExpertScript', () => {
        it.each(['widget', 'search'] as const)(
            'starts %s once after hydration and preserves quoted values',
            (type) => {
                const projectId = 'docs"demo';
                const parentId = 'widget"label';
                const customLabel = 'Ask </script> about "docs"';
                const script = getNeuroExpertScript(projectId, {type, parentId}, customLabel);
                const nodes: {tag: string; src?: string; onload?: () => void}[] = [];
                const widgets = {appendChild: vi.fn()};
                const initNeuroexpert = vi.fn();
                const document = Object.assign(new EventTarget(), {
                    createElement: (tag: string) => ({
                        tag,
                        style: {},
                        setAttribute: vi.fn(),
                        addEventListener: vi.fn(),
                    }),
                    getElementById: (id: string) => (id === 'dc-widgets' ? widgets : null),
                    body: {appendChild: (node: {tag: string}) => nodes.push(node)},
                });

                expect(script).not.toContain('</script>');
                runInNewContext(script, {
                    document,
                    window: {initNeuroexpert, addEventListener: vi.fn()},
                });
                expect(nodes).toHaveLength(0);

                document.dispatchEvent(new Event('diplodoc:neuroexpert-ready'));
                document.dispatchEvent(new Event('diplodoc:neuroexpert-ready'));

                if (type === 'widget') {
                    expect(nodes.map(({tag}) => tag)).toEqual(['script']);
                    nodes[0].onload?.();
                    expect(widgets.appendChild).toHaveBeenCalledWith(
                        expect.objectContaining({id: parentId}),
                    );
                    expect(initNeuroexpert).toHaveBeenCalledWith({
                        projectId,
                        parentId,
                        customLabel,
                    });
                } else {
                    expect(nodes.map(({tag}) => tag)).toEqual(['iframe', 'script']);
                    expect(nodes[0].src).toBe(
                        `https://expert.yandex.ru/expert/projects/${projectId}/iframe`,
                    );
                    expect(initNeuroexpert).not.toHaveBeenCalled();
                }
            },
        );

        it('should generate script with correct projectId', () => {
            const projectId = 'test-project-id';
            const config = createNeuroExpertConfig({projectId: {default: projectId}});

            const script = getNeuroExpertScript(projectId, config.neuroExpert);

            expect(script).toContain('test-project-id');
            expect(script).toContain(
                'https://yastatic.net/s3/distribution/stardust/neuroexpert-widget/production/neuroexpert-widget.js',
            );
        });

        it('should include correct settings in script', () => {
            const projectId = 'test-project-id';
            const config = createNeuroExpertConfig({
                projectId: {default: projectId},
                hasOutsideClick: false,
                parentId: 'custom-parent-id',
            });

            const script = getNeuroExpertScript(projectId, config.neuroExpert);

            expect(script).toContain('"projectId":"test-project-id"');
            expect(script).toContain('"hasOutsideClick":false');
            expect(script).toContain('"parentId":"custom-parent-id"');
        });

        it('should create div element with correct id', () => {
            const projectId = 'test-project-id';
            const config = createNeuroExpertConfig({projectId: {default: projectId}});

            const script = getNeuroExpertScript(projectId, config.neuroExpert);

            expect(script).toContain(`neuroExpertDiv.id = "${NEURO_EXPERT_PARENT_ID}"`);
        });

        it('should create div element with correct className', () => {
            const projectId = 'test-project-id';
            const config = createNeuroExpertConfig({projectId: {default: projectId}});

            const script = getNeuroExpertScript(projectId, config.neuroExpert);

            expect(script).toContain('neuroExpertDiv.className = "dc-neuro-expert-widget"');
        });

        it('should call initNeuroexpert with settings', () => {
            const projectId = 'test-project-id';
            const config = createNeuroExpertConfig({projectId: {default: projectId}});

            const script = getNeuroExpertScript(projectId, config.neuroExpert);

            expect(script).toContain('window.initNeuroexpert(');
            expect(script).toMatch(
                /window\.initNeuroexpert\({.*"projectId":"test-project-id".*}\)/,
            );
        });

        it('should use custom parentId when provided', () => {
            const projectId = 'test-project-id';
            const customParentId = 'my-custom-widget';
            const config = createNeuroExpertConfig({
                projectId: {default: projectId},
                parentId: customParentId,
            });

            const script = getNeuroExpertScript(projectId, config.neuroExpert);

            expect(script).toContain(`neuroExpertDiv.id = "${customParentId}"`);
            expect(script).toContain(`"parentId":"${customParentId}"`);
        });

        it('should include customLabel in settings when provided', () => {
            const projectId = 'test-project-id';
            const config = createNeuroExpertConfig({projectId: {default: projectId}});

            const script = getNeuroExpertScript(projectId, config.neuroExpert, 'My Label');

            expect(script).toContain('"customLabel":"My Label"');
        });

        it('should not include customLabel in settings when not provided', () => {
            const projectId = 'test-project-id';
            const config = createNeuroExpertConfig({projectId: {default: projectId}});

            const script = getNeuroExpertScript(projectId, config.neuroExpert);

            expect(script).not.toContain('"customLabel"');
        });

        it('should not include customLabel in settings when undefined', () => {
            const projectId = 'test-project-id';
            const config = createNeuroExpertConfig({projectId: {default: projectId}});

            const script = getNeuroExpertScript(projectId, config.neuroExpert, undefined);

            expect(script).not.toContain('"customLabel"');
        });

        it('should generate search mode bootstrap script', () => {
            const projectId = 'test-project-id';
            const config = createNeuroExpertConfig({
                projectId: {default: projectId},
                type: 'search',
            });

            const script = getNeuroExpertScript(projectId, config.neuroExpert);

            expect(script).toContain(
                `neuroExpertPreload.src = "https://expert.yandex.ru/expert/projects/${projectId}/iframe"`,
            );
            expect(script).toContain('document.body.appendChild(neuroExpertPreload);');
            expect(script).not.toContain('window.initNeuroexpert(');
        });

        it('should include metrics script with metrikaIds', () => {
            const projectId = 'test-project-id';
            const config = createNeuroExpertConfig({projectId: {default: projectId}});

            const script = getNeuroExpertScript(
                projectId,
                config.neuroExpert,
                undefined,
                [111, 222],
            );

            expect(script).toContain('DOCS_NEUROEXPERT_ACTION');
            expect(script).toContain('[111,222]');
            expect(script).toContain('"widget"');
            expect(script).toContain('.toggle-button');
            expect(script).toContain('sendNeuroExpertGoal("open")');
            expect(script).toContain('"message-sent": "message"');
        });

        it('should include metrics script even without metrikaIds', () => {
            const projectId = 'test-project-id';
            const config = createNeuroExpertConfig({projectId: {default: projectId}});

            const script = getNeuroExpertScript(projectId, config.neuroExpert);

            expect(script).toContain('DOCS_NEUROEXPERT_ACTION');
            expect(script).toContain('.toggle-button');
            expect(script).toContain('[]');
        });

        it('should not include metrics script for search mode', () => {
            const projectId = 'test-project-id';
            const config = createNeuroExpertConfig({
                projectId: {default: projectId},
                type: 'search',
            });

            const script = getNeuroExpertScript(
                projectId,
                config.neuroExpert,
                undefined,
                [111, 222],
            );

            expect(script).not.toContain('DOCS_NEUROEXPERT_ACTION');
        });
    });

    describe('NeuroExpert config', () => {
        it('should handle disabled: false', () => {
            const config = createNeuroExpertConfig({disabled: false});

            expect(config.neuroExpert.disabled).toBe(false);
        });

        it('should handle disabled: true', () => {
            const config = createNeuroExpertConfig({disabled: true});

            expect(config.neuroExpert.disabled).toBe(true);
        });

        it('should handle locale configuration', () => {
            const config = createNeuroExpertConfig({
                projectId: {
                    ru: 'ru-project-id',
                    en: 'en-project-id',
                    default: 'default-project-id',
                },
            });

            expect(config.neuroExpert.projectId?.ru).toBe('ru-project-id');
            expect(config.neuroExpert.projectId?.en).toBe('en-project-id');
            expect(config.neuroExpert.projectId?.default).toBe('default-project-id');
        });

        it('should handle missing specific locale', () => {
            const config = createNeuroExpertConfig({
                projectId: {
                    default: 'default-project-id',
                },
            });

            expect(config.neuroExpert.projectId?.ru).toBeUndefined();
            expect(config.neuroExpert.projectId?.en).toBeUndefined();
            expect(config.neuroExpert.projectId?.default).toBe('default-project-id');
        });

        it('should handle missing default locale', () => {
            const config = createNeuroExpertConfig({
                projectId: {
                    ru: 'ru-project-id',
                    en: 'en-project-id',
                },
            });

            expect(config.neuroExpert.projectId?.default).toBeUndefined();
        });

        it('should handle customLabel per locale', () => {
            const config = createNeuroExpertConfig({
                customLabel: {
                    ru: 'Помощь',
                    en: 'Help',
                    default: 'Support',
                },
            });

            expect(config.neuroExpert.customLabel?.ru).toBe('Помощь');
            expect(config.neuroExpert.customLabel?.en).toBe('Help');
            expect(config.neuroExpert.customLabel?.default).toBe('Support');
        });

        it('should handle missing customLabel', () => {
            const config = createNeuroExpertConfig({customLabel: undefined});

            expect(config.neuroExpert.customLabel).toBeUndefined();
        });

        it('should handle missing projectId entirely', () => {
            const config = createNeuroExpertConfig({
                projectId: undefined,
            });

            expect(config.neuroExpert.projectId).toBeUndefined();
        });

        it('should be disabled when projectId is missing', () => {
            const config = createNeuroExpertConfig({
                projectId: undefined,
            });

            const shouldBeDisabled = config.neuroExpert.disabled || !config.neuroExpert.projectId;

            expect(shouldBeDisabled).toBe(true);
        });

        it('should handle empty projectId object', () => {
            const config = createNeuroExpertConfig({
                projectId: {},
            });

            expect(config.neuroExpert.projectId).toEqual({});
        });

        it('should use default hasOutsideClick value', () => {
            const config = createNeuroExpertConfig();

            expect(config.neuroExpert.hasOutsideClick).toBe(true);
        });

        it('should allow overriding hasOutsideClick', () => {
            const config = createNeuroExpertConfig({hasOutsideClick: false});

            expect(config.neuroExpert.hasOutsideClick).toBe(false);
        });

        it('should use default parentId value', () => {
            const config = createNeuroExpertConfig();

            expect(config.neuroExpert.parentId).toBe(NEURO_EXPERT_PARENT_ID);
        });

        it('should allow overriding parentId', () => {
            const customParentId = 'custom-widget-id';
            const config = createNeuroExpertConfig({parentId: customParentId});

            expect(config.neuroExpert.parentId).toBe(customParentId);
        });
    });

    describe('Locale Selection Logic', () => {
        it('should select correct locale from projectId', () => {
            const config = createNeuroExpertConfig({
                projectId: {
                    ru: 'ru-id',
                    en: 'en-id',
                    default: 'default-id',
                },
            });

            const ruProjectId =
                config.neuroExpert.projectId?.ru ??
                config.neuroExpert.projectId?.default ??
                undefined;

            expect(ruProjectId).toBe('ru-id');
        });

        it('should fall back to default locale when specific locale is missing', () => {
            const config = createNeuroExpertConfig({
                projectId: {
                    ru: 'ru-id',
                    default: 'default-id',
                },
            });

            const enProjectId =
                config.neuroExpert.projectId?.en ??
                config.neuroExpert.projectId?.default ??
                undefined;

            expect(enProjectId).toBe('default-id');
        });

        it('should return undefined when both specific and default locale are missing', () => {
            const config = createNeuroExpertConfig({
                projectId: {
                    ru: 'ru-id',
                },
            });

            const enProjectId =
                config.neuroExpert.projectId?.en ??
                config.neuroExpert.projectId?.default ??
                undefined;

            expect(enProjectId).toBeUndefined();
        });

        it('should return undefined when projectId is empty object', () => {
            const config = createNeuroExpertConfig({
                projectId: {},
            });

            const ruProjectId =
                config.neuroExpert.projectId?.ru ??
                config.neuroExpert.projectId?.default ??
                undefined;

            expect(ruProjectId).toBeUndefined();
        });
    });

    describe('customLabel Locale Selection Logic', () => {
        it('should select customLabel for specific locale', () => {
            const config = createNeuroExpertConfig({
                customLabel: {ru: 'Помощь', en: 'Help', default: 'Support'},
            });

            const label =
                config.neuroExpert.customLabel?.ru ??
                config.neuroExpert.customLabel?.default ??
                undefined;

            expect(label).toBe('Помощь');
        });

        it('should fall back to default customLabel when specific locale is missing', () => {
            const config = createNeuroExpertConfig({
                customLabel: {ru: 'Помощь', default: 'Support'},
            });

            const label =
                config.neuroExpert.customLabel?.en ??
                config.neuroExpert.customLabel?.default ??
                undefined;

            expect(label).toBe('Support');
        });

        it('should return undefined when customLabel is not set', () => {
            const config = createNeuroExpertConfig({customLabel: undefined});

            const label =
                config.neuroExpert.customLabel?.ru ??
                config.neuroExpert.customLabel?.default ??
                undefined;

            expect(label).toBeUndefined();
        });
    });

    describe('resolveByLang', () => {
        it('should return value for specific lang', () => {
            expect(resolveByLang({ru: 'Помощь', default: 'Support'}, 'ru')).toBe('Помощь');
        });

        it('should fall back to default when lang is missing', () => {
            expect(resolveByLang({ru: 'Помощь', default: 'Support'}, 'en')).toBe('Support');
        });

        it('should return undefined when both lang and default are missing', () => {
            expect(resolveByLang({ru: 'Помощь'}, 'en')).toBeUndefined();
        });

        it('should return undefined when map is undefined', () => {
            expect(resolveByLang(undefined, 'ru')).toBeUndefined();
        });
    });
});
