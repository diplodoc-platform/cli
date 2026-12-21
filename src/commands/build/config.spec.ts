import type {BuildArgs, BuildConfig} from './types';

import {describe, expect, it, vi} from 'vitest';

import {normalize, normalizeBaseHref, resolveAiConfig} from './config';

const config = (ai?: {openapiCompanions?: boolean | 'md'}) => ({ai}) as unknown as BuildConfig;
const args = (value?: unknown) =>
    (value === undefined ? {} : {aiOpenapiCompanions: value}) as unknown as BuildArgs;

describe('normalize', () => {
    it('handles dots in directory paths without changing file patterns', () => {
        const result = normalize(
            {
                ...config(),
                allow: ['./ru/', 'v1.0/', 'v1.0/toc.yaml'],
                ignore: ['./ru', 'v1.0/draft', '**/*.yaml'],
            },
            args(),
        );

        expect(result.allow).toEqual(['./ru/**', 'v1.0/**', 'v1.0/toc.yaml']);
        expect(result.ignore).toEqual(['./ru/**', 'v1.0/draft/**', '**/*.yaml']);
    });

    it('warns once for each matching pattern after normalization', () => {
        const warn = vi.fn();

        normalize(
            {
                ...config(),
                allow: ['ru/', 'ru/aaa/*', 'ru/aaa/*', 'draft'],
                ignore: ['ru/draft/', 'ru/aaa/*', 'draft/'],
            },
            args(),
            warn,
        );

        expect(warn).toHaveBeenCalledTimes(2);
        expect(warn).toHaveBeenCalledWith(
            'Pattern "ru/aaa/*" is specified in both allow and ignore. Ignore takes precedence.',
        );
        expect(warn).toHaveBeenCalledWith(
            'Pattern "draft" is specified in both allow and ignore. Ignore takes precedence.',
        );
    });
});

describe('resolveAiConfig', () => {
    it('keeps the .yfm value when the CLI flag is not passed', () => {
        expect(resolveAiConfig(config({openapiCompanions: false}), args())).toEqual({
            openapiCompanions: false,
        });
        expect(resolveAiConfig(config({openapiCompanions: true}), args())).toEqual({
            openapiCompanions: true,
        });
        expect(resolveAiConfig(config({openapiCompanions: 'md'}), args())).toEqual({
            openapiCompanions: 'md',
        });
    });

    it('leaves the value undefined when neither flag nor config is set (extension applies default)', () => {
        expect(resolveAiConfig(config(), args())).toEqual({openapiCompanions: undefined});
    });

    it('lets an explicit CLI flag override the .yfm value', () => {
        // --ai-openapi-companions over `false`
        expect(resolveAiConfig(config({openapiCompanions: false}), args(true))).toEqual({
            openapiCompanions: true,
        });
        // --no-ai-openapi-companions over `true`
        expect(resolveAiConfig(config({openapiCompanions: true}), args(false))).toEqual({
            openapiCompanions: false,
        });
        // --no-ai-openapi-companions over `'md'`
        expect(resolveAiConfig(config({openapiCompanions: 'md'}), args(false))).toEqual({
            openapiCompanions: false,
        });
    });
});

describe('normalizeBaseHref', () => {
    it('returns undefined for a missing or empty value', () => {
        expect(normalizeBaseHref(undefined)).toBeUndefined();
        expect(normalizeBaseHref(null)).toBeUndefined();
        expect(normalizeBaseHref('')).toBeUndefined();
    });

    it('appends a trailing slash when missing', () => {
        expect(normalizeBaseHref('https://example.com/docs')).toBe('https://example.com/docs/');
    });

    it('preserves an existing trailing slash', () => {
        expect(normalizeBaseHref('https://example.com/docs/')).toBe('https://example.com/docs/');
    });
});
