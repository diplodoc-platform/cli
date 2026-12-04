import type {Logger} from '~/core/logger';
import type {CodeMode, VarsResolver} from '../../utils';
import type {TranslateConfig} from '~/commands/translate';
import type {AITranslationConfig} from './index';
import type {CompletionResult, LLMClient} from './clients/types';
import type {MarkupRepair} from './utils';
import type {SeedHint} from './utils/cache';
import type {JudgePair} from './judge';
import type {TargetStat, TranslateReportJudge} from '../../report';

import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {dirname, extname, join, resolve} from 'node:path';
import {asyncify, eachLimit, eachSeries} from 'async';

import {LogLevel} from '~/core/logger';
import {isFenceClose, matchFenceOpen} from '~/core/utils';

import {
    TranslateError,
    applyConditions,
    compose,
    languageRepath,
    loadTranslationUnits,
} from '../../utils';
import {
    isTableTitleFallback,
    isTableTitleUnit,
    tableTitleFallback,
    tableTitleIssue,
} from '../../utils/table-title';
import {isCodeUnit} from '../../utils/unit-context';
import {TranslateLogger} from '../../logger';
import {
    RunReport,
    createTargetStat,
    reportError,
    reportExtractWarning,
    scoreDistribution,
} from '../../report';

import {
    Defer,
    LLMAuthError,
    LLMResponseError,
    RateGate,
    SeedStore,
    TranslationStore,
    backoff,
    bytes,
    cacheFingerprint,
    estimateTokens,
    fallbackClientConfig,
    hasLinkProse,
    keepsMarkup,
    keepsPlaceholders,
    maskAddresses,
    renumberMemory,
    seedFilePath,
    stripAddedMarkup,
    unmaskAddresses,
} from './utils';
import {
    DEFAULT_SYSTEM_PROMPT,
    DEFAULT_USER_PROMPT,
    buildMessages,
    renderMemoryEntry,
    splitFragments,
} from './prompts';
import {untranslatedMarker} from './utils/script';
import {hasCopiedEdit, hasResidualSourceProse, hasSourceProse} from './utils/edited-prose';
import {keepsLiteralCode, maskLiteralCode, unmaskLiteralCode} from './utils/literal-code';
import {markupStructureIssue} from './utils/markup-structure';
import {repairInlineSpacing} from './utils/inline-spacing';
import {documentFingerprint} from './utils/cache';
import {keepsProtectedCopy} from './utils/protected-copy';
import {localizedUrls, restoreLocalizedUrls, revertedUrls} from './utils/links';
import {addsBracketedProtectedLabel, protectedLinkLabelIds} from './utils/seed';
import {restoreFragments} from './utils/skeleton';
import {judgeTranslations} from './judge';

export {untranslatedMarker};

const SOURCE_PREVIEW_LIMIT = 80;

const onFatalError = () => {
    process.exit(1);
};

export type ClientFactory = (config: AITranslationConfig) => LLMClient;

export class Provider {
    readonly logger: TranslateLogger;

    private readonly clientFactory: ClientFactory;

    private report?: RunReport;

    private skippedFiles = 0;

    constructor(clientFactory: ClientFactory, config: TranslateConfig) {
        this.clientFactory = clientFactory;
        this.logger = new TranslateLogger(config);
    }

    pipe(logger: Logger) {
        this.logger.pipe(logger);
    }

    async skip(skipped: [string, string][]) {
        this.skippedFiles = skipped.length;
        this.logger.skipped(skipped);
    }

    async translate(files: string[], config: AITranslationConfig) {
        const client = this.clientFactory(config);
        const fallbackClient = config.fallbackModel
            ? this.clientFactory(fallbackClientConfig(config))
            : undefined;
        const {input, output, source, target: targets, vars, dryRun, maxConcurrency} = config;
        // The run resolves presets per file; a config without a run (tests,
        // direct calls) falls back to the flat vars.
        const varsFor = config.varsFor ?? (() => vars);

        this.report = RunReport.start(config, files.length, this.skippedFiles);

        try {
            for (const target of targets) {
                const cache = new Map<string, Defer>();
                const stat = createTargetStat();
                const store = makeStore(client, config, source.language, target.language);

                stat.cacheEnabled = Boolean(store);
                store?.load();

                const translate = makeTranslator({
                    client,
                    fallbackClient,
                    config,
                    sourceLanguage: source.language,
                    targetLanguage: target.language,
                    cache,
                    store,
                    stat,
                    logger: this.logger,
                });

                const pairs: JudgePair[] = [];
                const collect = config.judge && !dryRun ? makeJudgeCollector(pairs) : undefined;

                const processFile = makeProcessor({
                    input,
                    output,
                    sourceLanguage: source.language,
                    targetLanguage: target.language,
                    varsFor,
                    code: config.code,
                    translate,
                    store,
                    stat,
                    logger: this.logger,
                    onTranslated: collect,
                });

                await this.processFiles({
                    files,
                    maxConcurrency,
                    dryRun,
                    store,
                    processFile,
                    stat,
                    target: target.language,
                });

                store?.flush();

                this.logger.stat(
                    `requests: ${stat.requests} input-tokens: ${stat.inputTokens} ` +
                        `output-tokens: ${stat.outputTokens} bytes: ${stat.bytes} ` +
                        `cached-units: ${stat.cached} untranslated-units: ${stat.untranslated}` +
                        (fallbackClient ? ` fallback-requests: ${stat.fallbackRequests}` : '') +
                        (stat.markupStripped
                            ? ` added-markup-stripped: ${stat.markupStripped}`
                            : '') +
                        (stat.markupRetried
                            ? ` damaged-markup-retried: ${stat.markupRetried}` +
                              ` damaged-markup-kept: ${stat.markupDamaged}`
                            : '') +
                        (stat.untranslatedRetried
                            ? ` untranslated-retried: ${stat.untranslatedRetried}` +
                              ` untranslated-kept: ${stat.untranslatedKept}`
                            : '') +
                        (stat.memoryHints ? ` memory-hints: ${stat.memoryHints}` : '') +
                        (stat.fragmentsRestored
                            ? ` restored-fragments: ${stat.fragmentsRestored}`
                            : ''),
                );

                const judge = pairs.length
                    ? await this.judge(pairs, config, source.language, target.language)
                    : undefined;

                this.report.addTarget(target.language, stat, judge);
            }

            this.report.close(this.logger);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } catch (error: any) {
            if (error instanceof TranslateError) {
                this.logger.topic(LogLevel.ERROR, error.code)(error.message);
            } else {
                this.logger.error(error);
            }
            this.report.addError(reportError(error));
            this.report.close(this.logger, 'failed');
            process.exit(1);
        }
    }

    /**
     * Runs files through the processor with bounded concurrency. Files
     * that fail with transient errors (rate limits, 5xx) are queued and
     * retried in one final sweep after the main pass, when the endpoint
     * has usually recovered; the unit cache makes the sweep cheap.
     */
    private async processFiles(params: {
        files: string[];
        maxConcurrency: number;
        dryRun: boolean;
        store?: TranslationStore;
        processFile: (file: string) => Promise<FileWarning[]>;
        stat: TargetStat;
        target: string;
    }) {
        const {files, maxConcurrency, dryRun, store, processFile, stat, target} = params;
        const failed: string[] = [];

        const run = async (file: string, finalPass: boolean) => {
            try {
                this.logger.translate(file);
                const warnings = await processFile(file);
                // Flush after every file to keep progress on crashes.
                store?.flush();
                stat.filesTranslated++;
                this.reportFileWarnings(file, warnings, stat, target);
                if (!dryRun) {
                    this.logger.translated(file);
                }
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
            } catch (error: any) {
                // Transient errors exhaust their retry budget under load,
                // but the endpoint usually recovers by the end of the run -
                // queue the file for one final sweep.
                if (!finalPass && error?.retryable === true) {
                    failed.push(file);
                    stat.filesRetried++;
                    this.logger.warn(
                        file,
                        `${error.message}; the file will be retried after the main pass.`,
                    );
                    return;
                }
                this.reportFileError(file, error, stat, target);
            }
        };

        await eachLimit(
            files,
            maxConcurrency,
            asyncify((file: string) => run(file, false)),
        );

        if (failed.length) {
            this.logger.info(
                `Retrying ${failed.length} file(s) that failed with transient errors.`,
            );
            await eachLimit(
                failed,
                maxConcurrency,
                asyncify((file: string) => run(file, true)),
            );
        }
    }

    /** Parts of a written file the engine left untranslated make the file partial. */
    private reportFileWarnings(
        file: string,
        warnings: FileWarning[],
        stat: TargetStat,
        target: string,
    ) {
        if (warnings.length) {
            stat.filesPartial++;
        }

        for (const warning of warnings) {
            const location = {target, path: file};
            if (typeof warning === 'string') {
                this.logger.warn(file, warning);
                this.report?.addError(reportExtractWarning(warning, location));
            } else {
                this.report?.addError(reportError(warning, location));
            }
        }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private reportFileError(file: string, error: any, stat: TargetStat, target: string) {
        stat.filesFailed++;
        this.report?.addError(reportError(error, {target, path: file}));

        if (error instanceof TranslateError) {
            this.logger.error(file, `${error.message}`, error.code);
            if (error.fatal) {
                this.report?.close(this.logger, 'failed');
                onFatalError();
            }
        } else {
            this.logger.error(file, error.message);
        }
    }

    /**
     * Scores translated units with the judge model and writes a quality
     * report next to the translated files. Best-effort: judge failures
     * never fail the translation run.
     */
    private async judge(
        pairs: JudgePair[],
        config: AITranslationConfig,
        sourceLanguage: string,
        targetLanguage: string,
    ): Promise<TranslateReportJudge> {
        const client = this.clientFactory(
            config.judgeModel ? {...config, model: config.judgeModel} : config,
        );

        const {verdicts, skippedBatches, skippedPairs} = await judgeTranslations({
            client,
            pairs,
            sourceLanguage,
            targetLanguage,
            maxBatchTokens: config.maxBatchTokens,
            maxOutputTokens: config.maxOutputTokens,
            maxConcurrency: config.maxConcurrency,
            retry: config.retry,
            rateLimitRetry: config.rateLimitRetry,
            logger: this.logger,
        });

        const threshold = config.judgeThreshold;
        const low = verdicts
            .filter((verdict) => verdict.score < threshold)
            .sort((a, b) => a.score - b.score);
        const average = verdicts.length
            ? Math.round(
                  (verdicts.reduce((sum, {score}) => sum + score, 0) / verdicts.length) * 10,
              ) / 10
            : 0;

        for (const verdict of low) {
            const preview =
                verdict.source.length > SOURCE_PREVIEW_LIMIT
                    ? verdict.source.slice(0, SOURCE_PREVIEW_LIMIT) + '...'
                    : verdict.source;
            this.logger.warn(
                verdict.path,
                `Translation quality ${verdict.score}/100: ${preview}` +
                    (verdict.issue ? ` (${verdict.issue})` : ''),
            );
        }

        const report = join(resolve(config.output), `translate-quality.${targetLanguage}.json`);
        await writeFile(
            report,
            JSON.stringify(
                {
                    model: config.judgeModel || config.model,
                    threshold,
                    scored: verdicts.length,
                    skipped: {batches: skippedBatches, pairs: skippedPairs},
                    averageScore: average,
                    low: low.length,
                    segments: low,
                },
                null,
                2,
            ),
        );

        this.logger.stat(
            `judge: ${verdicts.length} units scored, average score ${average}/100, ` +
                `${low.length} below threshold ${threshold}` +
                (skippedPairs ? `, ${skippedPairs} pair(s) unscored` : '') +
                ` (${report})`,
        );

        return {
            model: config.judgeModel || config.model,
            threshold,
            scored: verdicts.length,
            averageScore: average,
            belowThreshold: low.length,
            unscored: skippedPairs,
            distribution: scoreDistribution(verdicts.map((verdict) => verdict.score)),
        };
    }
}

type ProcessorParams = {
    input: string;
    output: string;
    sourceLanguage: string;
    targetLanguage: string;
    varsFor: VarsResolver;
    code: CodeMode;
    translate: Translate;
    /** Seed memory of the files: localized skeleton fragments and links. */
    store?: TranslationStore;
    stat?: TargetStat;
    logger?: Pick<TranslateLogger, 'info' | 'warn' | 'error'>;
    onTranslated?: (path: string, units: string[], parts: string[]) => void;
};

type FileWarning = string | TranslateError;

type Translate = (
    path: string,
    texts: string[],
    context?: DocContext,
    warnings?: FileWarning[],
    protectedLabels?: ReadonlySet<number>,
) => Promise<string[]>;

export type DocContext = {
    title?: string;
    /** Original indexes proven to be whole source-owned inline code. */
    literalUnitIds?: ReadonlySet<number>;
};

const SOURCE_OPEN = '<source';
const SOURCE_CLOSE = '</source>';

type UnitWrapper = {
    open: string;
    text: string;
    close: string;
};

/**
 * Units produced by extract are wrapped in an XLIFF `<source>` element.
 * The wrapper is transport framing for compose, not translatable content:
 * it is stripped before prompting and restored on the translated text,
 * so composing does not depend on the model echoing XML back.
 */
export function unwrapUnit(unit: string): UnitWrapper {
    const trimmed = unit.trim();

    if (trimmed.startsWith(SOURCE_OPEN) && trimmed.endsWith(SOURCE_CLOSE)) {
        const open = trimmed.indexOf('>');
        if (open !== -1) {
            return {
                open: trimmed.slice(0, open + 1),
                text: trimmed.slice(open + 1, -SOURCE_CLOSE.length),
                close: SOURCE_CLOSE,
            };
        }
    }

    return {open: '', text: unit, close: ''};
}

function markupIssueForUnit(source: string, translation: string): string | undefined {
    return isCodeUnit(source) || isTableTitleUnit(source)
        ? undefined
        : markupStructureIssue(unwrapUnit(source).text, unwrapUnit(translation).text);
}

/**
 * Extracts a human-readable document title to use as translation context:
 * the first H1 for markdown, the `title` field for yaml documents.
 */
export function extractTitle(data: unknown): string | undefined {
    if (typeof data === 'string') {
        for (const line of data.split('\n')) {
            const trimmed = line.trim();
            if (trimmed.startsWith('# ') || trimmed.startsWith('#\t')) {
                return trimmed.slice(2).trim();
            }
        }
        return undefined;
    }

    if (data && typeof data === 'object') {
        const title = (data as {title?: unknown}).title;
        if (typeof title === 'string') {
            return title;
        }
    }

    return undefined;
}

function describeDocument(path: string, context?: DocContext): string {
    return context?.title ? `document "${context.title}" (file ${path})` : `file ${path}`;
}

/**
 * Collects source/translation pairs for the judge. Units the model left
 * untranslated are not scored: identity output is a miss, not a translation.
 */
function makeJudgeCollector(pairs: JudgePair[]) {
    return (path: string, units: string[], parts: string[]) => {
        units.forEach((unit, index) => {
            if (parts[index] === undefined || parts[index] === unit) {
                return;
            }
            pairs.push({
                path,
                source: unwrapUnit(unit).text,
                translation: unwrapUnit(parts[index]).text,
            });
        });
    };
}

function makeProcessor(params: ProcessorParams) {
    const {
        input,
        output,
        sourceLanguage,
        targetLanguage,
        varsFor,
        code,
        translate,
        store,
        stat,
        logger,
        onTranslated,
    } = params;
    const inputRoot = resolve(input);
    const outputRoot = resolve(output);
    const languages = [sourceLanguage, targetLanguage];

    /** Returns the parts of the file the engine left untranslated, one line each. */
    return async function (path: string): Promise<FileWarning[]> {
        const ext = extname(path);
        if (!['.yaml', '.md'].includes(ext)) {
            return [];
        }

        const inputPath = join(inputRoot, path);
        const outputPath = languageRepath({inputRoot, outputRoot, sourceLanguage, targetLanguage});

        const vars = varsFor(path);
        if (store && ext === '.md') {
            const source = await readFile(inputPath, 'utf8');
            const fingerprint = documentFingerprint(source, vars, code);
            const approved = store.copiedDocument(path, fingerprint);
            if (approved && preservesProtectedText(source, approved.target)) {
                const destination = outputPath(inputPath);
                await mkdir(dirname(destination), {recursive: true});
                await writeFile(destination, approved.target);
                if (stat) {
                    stat.cached += approved.units;
                    stat.unitsTotal += approved.units;
                    stat.sourceChars += approved.sourceChars;
                }
                return [];
            }
        }

        const {
            content,
            units,
            skeleton,
            schemas,
            ajvOptions,
            warnings: extractWarnings,
            tableTitles = [],
            literalUnitIds,
        } = await loadTranslationUnits({
            log: logger,
            inputRoot,
            inputPath,
            path,
            sourceLanguage,
            targetLanguage,
            vars,
            code,
        });

        if (!content.data || !units.length) {
            await content.dump(outputPath);
            return extractWarnings;
        }

        const warnings: FileWarning[] = [...extractWarnings];
        const translated = await translate(
            path,
            units,
            {title: extractTitle(content.data), literalUnitIds},
            warnings,
            store && protectedLinkLabelIds(skeleton),
        );
        // Model/cache answers retain source addresses for validation and
        // cross-file reuse. Localization belongs to this file's composition.
        const localized = localizedUrls(store?.memory(path) || [], languages);
        const parts = translated.map((part) => restoreLocalizedUrls(part, localized));
        restoreTableTitles(path, units, parts, tableTitles, warnings);

        onTranslated?.(path, units, parts);

        const composed = keepLocalized(path, skeleton, units, parts);

        content.set(compose(composed, parts, {useSource: true, schemas, ajvOptions}));
        await content.dump(outputPath);

        return warnings;

        function preservesProtectedText(source: string, target: string): boolean {
            const evaluate = (text: string) =>
                Object.keys(vars).length ? applyConditions(text, vars, path) : text;
            return (
                !source.includes('no-translate') ||
                keepsProtectedCopy(evaluate(source), evaluate(target))
            );
        }
    };

    function restoreTableTitles(
        path: string,
        units: string[],
        parts: string[],
        tableTitles: number[][],
        warnings: FileWarning[],
    ) {
        for (const ids of tableTitles) {
            if (ids.some((id) => isTableTitleFallback(parts[id]))) {
                for (const id of ids) {
                    parts[id] = units[id];
                }
                const warning =
                    'Keeping the original wide-table title: its translation remained incompatible with YFM after a retry.';
                logger?.warn(path, warning);
                warnings.push(warning);
            }
        }
    }

    /**
     * The output is composed from the source skeleton, so what the
     * translator localized outside the units would come back from the
     * source. The code blocks, heading ids and link destinations the seed
     * recorded for the file are put back where the source did not change
     * them; what could
     * not be kept, and links that point to a source address again, are
     * reported per file for the reviewer.
     */
    function keepLocalized<T>(path: string, skeleton: T, units: string[], parts: string[]): T {
        if (!store) {
            return skeleton;
        }

        const reverted = revertedUrls(parts, localizedUrls(store.memory(path), languages));
        if (reverted.length) {
            const [[url, localized]] = reverted;
            logger?.warn(
                path,
                `Existing translation localized ${plural(reverted.length, 'link')} ` +
                    `the output takes from the source again, e.g. ${url} instead of ${localized}.`,
            );
        }

        if (typeof skeleton !== 'string') {
            return skeleton;
        }

        const restored = restoreFragments(skeleton, units, store.fragments(path));
        if (stat) {
            stat.fragmentsRestored += restored.restored;
        }

        const {code: blocks, line: lines} = restored.dropped;
        if (blocks || lines) {
            const dropped = [
                blocks ? plural(blocks, 'code block') : '',
                lines ? `heading ids or link addresses in ${plural(lines, 'line')}` : '',
            ].filter(Boolean);
            logger?.warn(
                path,
                `Existing translation localized ${dropped.join(' and ')} ` +
                    'the source has changed since; the output takes them from the source.',
            );
        }

        return restored.skeleton as T;
    }
}

function plural(count: number, noun: string): string {
    return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

type TranslatorParams = {
    client: LLMClient;
    /** Client for --fallback-model, tried after the primary retries are exhausted. */
    fallbackClient?: LLMClient;
    config: AITranslationConfig;
    sourceLanguage: string;
    targetLanguage: string;
    cache: Map<string, Defer>;
    store?: TranslationStore;
    stat: TargetStat;
    logger: TranslateLogger;
};

class FragmentCountError extends LLMResponseError {}

function splitBatchReply(text: string, count: number): string[] {
    const parts = splitFragments(text);

    // Models sometimes emit stray edge delimiters (e.g. a lone separator
    // for a fragment they decided to keep as is) - empty edge parts are
    // framing noise, not translations.
    while (parts.length > count && parts[parts.length - 1] === '') {
        parts.pop();
    }
    while (parts.length > count && parts[0] === '') {
        parts.shift();
    }

    if (parts.length !== count) {
        throw new FragmentCountError(
            `Expected ${count} fragments in LLM response, got ${parts.length}`,
        );
    }

    return parts;
}

type RetryPart = string | FragmentCountError | LLMAuthError | undefined;
function matchesHostLabel(name: string, host: string): boolean {
    if (!/^[a-z]+$/i.test(name)) return false;
    const label = name.toLowerCase();
    return host
        .toLowerCase()
        .split('.')
        .slice(0, -1)
        .some(
            (part) =>
                part === label ||
                (part.length >= 3 && label.length === part.length + 1 && label.endsWith(part)),
        );
}

type RequestModel = 'primary' | 'fallback';

const unitIssueMessages = {
    LLM_RESPONSE_ERROR: 'kept the source text after an invalid response fragment count',
    UNTRANSLATED_UNITS: 'remained untranslated after model retries',
    OVERSIZED_UNITS: 'exceeded the maximum batch size and kept the source text',
} as const;

type UnitIssue = keyof typeof unitIssueMessages;

/**
 * Creates a persistent translation store when --cache-dir is configured.
 * The fingerprint covers everything that affects the output, so changing
 * the model, prompts or glossary safely resets the cache.
 */
export function makeStore(
    client: LLMClient,
    config: AITranslationConfig,
    sourceLanguage: string,
    targetLanguage: string,
): TranslationStore | undefined {
    if (!config.cacheDir) {
        return undefined;
    }

    // One file per model: switching models must not wipe another model's cache.
    const model = config.model.replace(/[^\w.-]+/g, '-');
    const file = join(
        config.cacheDir,
        `${client.name}.${model}.${sourceLanguage}-${targetLanguage}.json`,
    );
    // Built-in prompts are part of the fingerprint too: when a CLI update
    // changes them, stored translations are stale and must not be served.
    const fingerprint = cacheFingerprint({
        // Old generated answers may contain copied edits or translated code.
        // Approved repository translations use the separately versioned seed.
        validationPolicy: 3,
        provider: client.name,
        model: config.model,
        source: sourceLanguage,
        target: targetLanguage,
        promptMode: config.promptMode,
        systemPrompt: config.systemPrompt,
        userPrompt: config.userPrompt,
        defaultSystemPrompt: DEFAULT_SYSTEM_PROMPT,
        defaultUserPrompt: DEFAULT_USER_PROMPT,
        glossaryPairs: config.glossaryPairs,
        // Only when configured, so existing caches survive the CLI update.
        ...(config.contextFiles?.length ? {contextFiles: config.contextFiles} : {}),
    });

    // Seeds derived from existing target files (see `yfm translate seed`)
    // are provider-agnostic and survive fingerprint changes by design.
    const seeds = new SeedStore(seedFilePath(config.cacheDir, sourceLanguage, targetLanguage));
    seeds.load();

    return new TranslationStore(file, fingerprint, seeds);
}

/**
 * Models occasionally wrap the whole response in a markdown code fence.
 * The fence is never part of the translation.
 *
 * Only a wrapper counts: the first line has to open a fence and the last
 * one has to close it. The model picks the flavour and the length itself
 * (a longer run when the payload contains fences of its own), so both
 * lines go through the shared CommonMark matchers.
 */
function stripFence(text: string): string {
    const body = text.trim();
    const firstBreak = body.indexOf('\n');

    if (firstBreak === -1) {
        return text;
    }

    const fence = matchFenceOpen(body.slice(0, firstBreak));

    if (!fence) {
        return text;
    }

    const rest = body.slice(firstBreak + 1);
    const lastBreak = rest.lastIndexOf('\n');

    if (!isFenceClose(rest.slice(lastBreak + 1).trimStart(), fence.markup)) {
        return text;
    }

    return rest.slice(0, lastBreak + 1).trim();
}

/**
 * Normalizes a translation cached by older CLI versions, which stored raw
 * model responses: strips markdown fences, converts a `<target>` echo into
 * the canonical `<source>` wrapper and restores a stripped wrapper.
 *
 * Returns the unit text unchanged when the cached value is not a
 * translation at all (the model echoed the source back) - callers treat
 * that as a cache miss so the unit gets retried.
 */
export function normalizeCached(unit: string, stored: string): string {
    let result = stripFence(stored.trim());

    if (unit.includes(SOURCE_OPEN)) {
        const target = result.match(/^<target(?:\s[^>]*)?>([\s\S]*)<\/target>$/);
        if (target) {
            result = target[1].trim();
        }

        if (!result.includes(SOURCE_OPEN)) {
            result = `<source xml:space="preserve">${result}</source>`;
        }
    }

    return result;
}

export type CachedRepair = MarkupRepair & {
    /** The stored value with its wrapper normalized, markup untouched. */
    normalized: string;
};

/**
 * Prepares a cached translation for reuse: normalizes the wrapper and cuts
 * markup added around the fragment. Cache entries are also seeded from
 * files already in the repository, so a defect merged once would otherwise
 * be replayed by every next run.
 *
 * The markup repair stays out of the store on purpose. Only the wrapper
 * normalization is worth writing back; a repaired value written back would
 * be repaired again next run, from a different starting point, and the
 * output file would drift between runs of the same input.
 */
export function healCached(unit: string, stored: string): CachedRepair {
    const normalized = normalizeCached(unit, stored);
    if (isCodeUnit(unit) || isTableTitleUnit(unit)) {
        return {text: normalized, normalized, stripped: 0};
    }
    const {open, text, close} = unwrapUnit(normalized);
    const source = unwrapUnit(unit).text;
    const repair = stripAddedMarkup(source, text);

    // There is no retry on this path, so a repair that would leave markup
    // which cannot be composed has nowhere to go: keep the cached value.
    if (repair.stripped && keepsMarkup(source, text) && !keepsMarkup(source, repair.text)) {
        return {text: normalized, normalized, stripped: 0};
    }

    return {text: open + repair.text + close, normalized, stripped: repair.stripped};
}

export function makeTranslator(params: TranslatorParams): Translate {
    const {
        client,
        fallbackClient,
        config,
        sourceLanguage,
        targetLanguage,
        cache,
        store,
        stat,
        logger,
    } = params;
    const {
        systemPrompt,
        userPrompt,
        promptMode,
        glossaryPairs,
        contextFiles,
        temperature,
        maxOutputTokens,
        maxBatchTokens,
        maxConcurrency,
        retry,
        rateLimitRetry,
        dryRun,
        memoryHints = true,
    } = config;

    const schedule = scheduler(maxConcurrency);
    // One gate per translator: a 429 from any request pauses all of them
    // until the rate limit window elapses. The fallback model has its own
    // quota, so its requests must not hold on the primary rate limit window.
    const gate = new RateGate();
    const fallbackGate = new RateGate();
    // The clients drop `temperature` when the model refuses it. Running at a
    // different temperature than configured must not go unnoticed, but it is
    // worth saying once per target, not once per request.
    let temperatureWarned = false;
    const marker = untranslatedMarker(sourceLanguage, targetLanguage);
    const allowedSpellings = glossaryPairs.map((pair) => pair.translatedText);
    const copiedEdit = (fragment: string, part: string, hint?: SeedHint) =>
        hasCopiedEdit(fragment, part, hint, marker, allowedSpellings);
    const refusedTranslation = (fragment: string, part: string | undefined, hint?: SeedHint) =>
        part !== undefined &&
        ((part === fragment && hasSourceProse(part, marker)) ||
            copiedEdit(fragment, part, hint) ||
            hasResidualSourceProse(fragment, part, marker, allowedSpellings));
    const cachedRepair = (text: string, stored: string, seeded: boolean): CachedRepair => {
        if (!seeded) {
            return healCached(text, stored);
        }
        const normalized = normalizeCached(text, stored);
        return {text: normalized, normalized, stripped: 0};
    };
    // Incomplete in-run results can be shared by multiple files, so each
    // consumer of a deferred unit must report the miss for its own file.
    const incomplete = new Map<string, UnitIssue>();
    // Literal identities are stricter than formatting shape: replacing one
    // code value with another must fail even if the delimiters still match.
    const invalidLiterals = new Set<string>();
    // Markers cut from the answer currently held for a unit. A retry
    // overwrites the entry, so a repair on an answer that was thrown away
    // never reaches the report.
    const repairs = new Map<string, number>();

    function rememberAnswerChecks(fragment: string, answer: string) {
        const literalKey = JSON.stringify([fragment, answer]);
        const invalid = invalidLiterals.has(literalKey);
        const stripped = repairs.get(fragment) || 0;
        return () => {
            repairs.set(fragment, stripped);
            if (invalid) {
                invalidLiterals.add(literalKey);
            } else {
                invalidLiterals.delete(literalKey);
            }
        };
    }

    function keepsUnitMarkup(fragment: string, part: string) {
        const source = unwrapUnit(fragment).text;
        const text = unwrapUnit(part).text;

        return (
            !invalidLiterals.has(JSON.stringify([fragment, part])) &&
            !tableTitleIssue(fragment, part) &&
            keepsMarkup(source, text) &&
            keepsPlaceholders(source, text) &&
            !markupIssueForUnit(fragment, part)
        );
    }

    // `hints` is parallel to `fragments`: the previous version of a
    // fragment can travel with it through formatting retries. Language
    // retries translate from the source without memory hints.
    async function translateBatch(
        path: string,
        fragments: string[],
        context: string,
        hints: (SeedHint | undefined)[] = [],
        markupFeedback?: string,
        model?: RequestModel,
        retryPrompt?: string,
    ): Promise<string[]> {
        if (!fragments.length) {
            return [];
        }

        const wrappers = fragments.map(unwrapUnit);
        // Link and image addresses stay out of the request, see
        // `maskAddresses`. The memory reads the same way as the fragments,
        // with the ids of the fragment it goes with.
        const masked = wrappers.map((wrapper) => maskLiteralCode(maskAddresses(wrapper.text)));
        const sent = wrappers.map(({open, close}, index) => open + masked[index] + close);
        // Isolated retries have one unit and no document context to frame as a batch.
        const isolatedPrompt =
            !context && fragments.length === 1
                ? 'Translate this text into {{target}}. Return only the translation.\n\n{{fragments}}'
                : undefined;
        const messages = buildMessages(masked, {
            systemPrompt,
            userPrompt: userPrompt || retryPrompt || isolatedPrompt,
            promptMode,
            sourceLanguage,
            targetLanguage,
            glossaryPairs,
            contextFiles,
            context,
            hints: hints.map((hint, index) => {
                if (!hint) {
                    return undefined;
                }

                const {source, translation} = renumberMemory(wrappers[index].text, hint);

                const memory = {
                    source: maskLiteralCode(maskAddresses(source)),
                    translation: maskLiteralCode(maskAddresses(translation)),
                };
                // An older locale may intentionally use other code literals.
                // It cannot supply opaque identities for the current source.
                return keepsLiteralCode(masked[index], memory.source) &&
                    keepsLiteralCode(masked[index], memory.translation)
                    ? memory
                    : undefined;
            }),
        });

        if (markupFeedback) {
            messages[0].content += '\n\nFormatting correction: ' + markupFeedback;
        }

        if (dryRun) {
            const inputTokens = messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
            stat.inputTokens += inputTokens;
            stat.outputTokens += sent.reduce((sum, f) => sum + estimateTokens(f), 0);
            // Dry-run tokens are estimates, but they are the point of the
            // mode (quota planning) - surface them in the report too.
            stat.usageSeen = true;
            stat.requests++;
            stat.bytes += bytes(sent);
            return fragments;
        }

        // Every attempt after the first one is a retry, on success and on
        // final failure alike - count them where the requests happen.
        const counted = <T>(action: () => Promise<T>) => {
            let attempts = 0;
            return () => {
                if (attempts++) {
                    stat.retries++;
                }
                return action();
            };
        };

        const complete = (modelClient: LLMClient, rateGate: RateGate) =>
            backoff(
                counted(() =>
                    modelClient.complete(messages, {temperature, maxTokens: maxOutputTokens}),
                ),
                retry,
                {rateLimitRetries: rateLimitRetry, gate: rateGate},
            );
        const completeFallback = async (modelClient: LLMClient) => {
            const result = await complete(modelClient, fallbackGate);
            stat.fallbackRequests++;
            return result;
        };

        let result: CompletionResult;
        try {
            result =
                model === 'fallback' && fallbackClient
                    ? await completeFallback(fallbackClient)
                    : await complete(client, gate);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } catch (error: any) {
            // Auth errors are fatal and shared with the fallback client:
            // the same credentials would fail again.
            if (model || !fallbackClient || error instanceof LLMAuthError) {
                throw error;
            }
            logger.warn(
                path,
                `Primary model failed (${error.message}); retrying with the fallback model.`,
            );
            result = await completeFallback(fallbackClient);
        }

        if (
            !temperatureWarned &&
            (client.temperatureDropped || fallbackClient?.temperatureDropped)
        ) {
            temperatureWarned = true;
            logger.warn(
                path,
                'The model refused the configured temperature; requests continue without it.',
            );
        }

        stat.requests++;
        stat.bytes += bytes(sent);
        if (result.usage) {
            stat.usageSeen = true;
            stat.inputTokens += result.usage.inputTokens;
            stat.outputTokens += result.usage.outputTokens;
        }

        const parts = splitBatchReply(result.text, fragments.length);

        // Restore the wrapper; unwrap defensively in case the model echoed it.
        // An empty translation of a non-empty fragment is never valid - keep
        // the source text instead (matches the built-in prompt rules).
        // Placeholders come back from the source: the model only placed them.
        return parts.map((part, index) => {
            const {open, text, close} = wrappers[index];
            const answer = unwrapUnit(stripFence(part)).text;
            const translation = answer
                ? unmaskAddresses(text, unmaskLiteralCode(text, answer))
                : text;
            const repair =
                isCodeUnit(fragments[index]) || isTableTitleUnit(fragments[index])
                    ? {text: translation, stripped: 0}
                    : stripAddedMarkup(text, translation);

            // Counted only once the answer is kept: a retry replaces both
            // the text and its repair.
            repairs.set(fragments[index], repair.stripped);

            const restored =
                open +
                (isCodeUnit(fragments[index]) || isTableTitleUnit(fragments[index])
                    ? repair.text
                    : repairInlineSpacing(repair.text)) +
                close;
            const literalKey = JSON.stringify([fragments[index], restored]);
            if (keepsLiteralCode(masked[index], answer)) {
                invalidLiterals.delete(literalKey);
            } else {
                invalidLiterals.add(literalKey);
            }
            return restored;
        });
    }

    /**
     * Asks the model again for the fragments the repair could not save.
     * Never throws: the main response is already in hand, so a failed
     * repair attempt must not fail the file, and a batch the model answers
     * with the wrong number of fragments is split, exactly like the main
     * request - otherwise one malformed answer sends the whole set back to
     * its source text.
     */
    async function retryFragments(
        path: string,
        fragments: string[],
        context: string,
        what: string,
        hints: (SeedHint | undefined)[] = [],
        markupFeedback?: string,
        retryPrompt?: string,
    ): Promise<RetryPart[]> {
        try {
            return await translateBatch(
                path,
                fragments,
                context,
                hints,
                markupFeedback,
                undefined,
                retryPrompt,
            );
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } catch (error: any) {
            logger.warn(path, `${what} failed (${error.message}).`);

            if (error instanceof FragmentCountError && fragments.length === 1) {
                return [error];
            }

            if (error instanceof LLMAuthError) {
                return fragments.map(() => error);
            }

            // Only a malformed answer is worth splitting; a rate limit or a
            // server error would meet every fragment the same way.
            if (!(error instanceof LLMResponseError) || fragments.length < 2) {
                return fragments.map(() => undefined);
            }
        }

        const result: RetryPart[] = [];

        const middle = Math.ceil(fragments.length / 2);
        for (const [start, end] of [
            [0, middle],
            [middle, fragments.length],
        ]) {
            result.push(
                ...(await retryFragments(
                    path,
                    fragments.slice(start, end),
                    context,
                    what,
                    hints.slice(start, end),
                    markupFeedback,
                    retryPrompt,
                )),
            );
        }

        return result;
    }

    async function resolveProsePart(
        path: string,
        text: string,
        answer: RetryPart,
        linked: boolean,
    ) {
        if (typeof answer !== 'string') {
            return undefined;
        }
        const accepts = (value: string) =>
            !refusedTranslation(text, value) && keepsUnitMarkup(text, value);
        if (accepts(answer)) {
            return answer;
        }
        if (linked && fallbackClient) {
            return retryIsolated(path, text, {
                what: 'Link prose retry',
                accepts,
                firstModel: 'fallback',
            });
        }
        return undefined;
    }

    async function retryProtectedParts(path: string, fragment: string) {
        const {open, text, close} = unwrapUnit(fragment);
        const masked = maskLiteralCode(text);
        // Keep link boundaries and conditional destinations out of the prose-only retry.
        const linked = hasLinkProse(masked);
        const pieces = linked
            ? masked.split(
                  /(<g\b[^>]*\bctype="link"[^>]*>|<\/g>|<x\b[^>]*\bctype="(?:liquid_Literal|liquid_Attributes|lb|code_literal)"[^>]*\/>|https?:\/\/[^\s<>\]]+|\[|\])/g,
              )
            : masked.split(/(<x\b[^>]*\bctype="(?:lb|code_literal)"[^>]*\/>)/g);
        if (linked && pieces.some((piece, i) => i % 2 === 0 && /<[a-z/]/i.test(piece))) {
            return undefined;
        }
        const parts = pieces.flatMap((part, index) =>
            index % 2 === 0 && /\p{L}/u.test(part) ? [{index, text: part.trim()}] : [],
        );
        if (pieces.length === 1 || parts.length === 0 || parts.length > 16) {
            return undefined;
        }
        const name =
            !linked && parts.length === 1 && /^(\p{Lu}\p{Ll}+)([:：])$/u.exec(parts[0].text);
        if (name && marker?.test(name[1]) && !userPrompt) {
            // Only reuse a romanization as an external service name when the source
            // hostname corroborates it. The address itself never enters the request.
            const hosts = Array.from(
                text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi),
                ([, host]) => host,
            );
            if (hosts.length === 1) {
                const [answer] = await retryFragments(
                    path,
                    [name[1]],
                    '',
                    'Service label retry',
                    [],
                    undefined,
                    'Romanize the following proper name using Latin letters. It is the display name of an external service. Respect any explicitly required glossary spelling. Output only the romanized name, without quotes or commentary.\n\n{{fragments}}',
                );
                if (typeof answer === 'string' && matchesHostLabel(answer, hosts[0])) {
                    const index = parts[0].index;
                    pieces[index] = pieces[index].replace(name[1], () => answer);
                    return open + unmaskLiteralCode(text, pieces.join('')) + close;
                }
            }
        }
        // Keep the original breaks, code and adjacent whitespace. Give the
        // model the remaining prose in order, then validate the whole answer.
        const translated = await retryFragments(
            path,
            parts.map((part) => part.text),
            '',
            'Protected prose retry',
            [],
            'Translate every prose fragment into the target language, including short labels. Use the localized name or transliteration for a proper name unless the glossary specifies an original spelling. Return each fragment once in order.',
        );
        for (const [position, answer] of translated.entries()) {
            const part = parts[position];
            const value = await resolveProsePart(path, part.text, answer, linked);
            if (value === undefined) {
                return undefined;
            }
            pieces[part.index] = pieces[part.index].replace(part.text, () => value);
        }
        return open + unmaskLiteralCode(text, pieces.join('')) + close;
    }

    /** Isolate a malformed reply and try the configured fallback model if it stays invalid. */
    async function retryIsolated(
        path: string,
        fragment: string,
        {
            what,
            accepts,
            markupFeedback,
            firstModel = 'primary',
        }: {
            what: string;
            accepts?: (candidate: string) => boolean;
            markupFeedback?: string;
            firstModel?: RequestModel;
        },
    ) {
        const models: RequestModel[] = [firstModel];
        if (firstModel === 'primary' && fallbackClient) {
            models.push('fallback');
        }
        for (const model of models) {
            if (model === 'fallback') {
                logger.warn(
                    path,
                    `${what} did not return a usable result; retrying with the fallback model.`,
                );
            }
            try {
                const [candidate] = await translateBatch(
                    path,
                    [fragment],
                    '',
                    [],
                    markupFeedback,
                    model,
                );
                if (!accepts || accepts(candidate)) {
                    return candidate;
                }
            } catch (error) {
                logger.warn(
                    path,
                    `${what} failed (${error instanceof Error ? error.message : error}).`,
                );
                if (error instanceof LLMAuthError) {
                    return undefined;
                }
            }
        }

        return undefined;
    }

    // Retry a rejected link's label in place before accepting another free-form
    // answer, which could attach the same URL to unrelated words.
    async function restoreRejectedLinks(
        path: string,
        rejected: number[],
        fragments: string[],
        result: string[],
        hints: (SeedHint | undefined)[],
    ) {
        const remaining: number[] = [];
        for (const index of rejected) {
            const fragment = fragments[index];
            if (hasLinkProse(fragment)) {
                const restored = await retryProtectedParts(path, fragment);
                if (
                    restored !== undefined &&
                    keepsUnitMarkup(fragment, restored) &&
                    !refusedTranslation(fragment, restored, hints[index])
                ) {
                    result[index] = restored;
                    continue;
                }
            }
            remaining.push(index);
        }
        return remaining;
    }

    /**
     * Retranslates the fragments whose markup the repair could not save:
     * a placeholder the model dropped without writing its marker in place
     * loses the formatting or leaves an unpaired delimiter in the line,
     * and a link placeholder lost or repeated breaks the link.
     *
     * Give a still-invalid answer one final isolated request without document
     * context or memory hints. Keep source text when recovery fails.
     */
    async function repairDamaged(
        path: string,
        fragments: string[],
        parts: string[],
        context: string,
        hints: (SeedHint | undefined)[],
        proseRetried: ReadonlySet<number>,
    ): Promise<string[]> {
        if (dryRun) {
            return parts;
        }

        const rejected = fragments
            .map((_, index) => index)
            .filter((index) => !keepsUnitMarkup(fragments[index], parts[index]));

        if (!rejected.length) {
            return parts;
        }

        stat.markupRetried += rejected.length;
        logger.warn(
            path,
            `${rejected.length} fragment(s) came back with damaged markup; retrying them.`,
        );

        const result = [...parts];
        const indexes = await restoreRejectedLinks(path, rejected, fragments, result, hints);
        if (!indexes.length) {
            return result;
        }

        const feedback =
            'Preserve all original Markdown/YFM structure and placeholders. Do not add emphasis, code, links, images, lists, headings, HTML or directives. Translate only the prose.' +
            (indexes.some((index) => tableTitleIssue(fragments[index], parts[index]))
                ? ' For a wide-table title, rephrase the translation without double quotes, literal closing braces or line breaks. Preserve variable placeholders exactly. Do not use backslash or HTML entity escaping.'
                : '');
        const retried = await retryFragments(
            path,
            indexes.map((index) => fragments[index]),
            context,
            'Markup retry',
            indexes.map((index) => (proseRetried.has(index) ? undefined : hints[index])),
            feedback,
        );

        let unfixed = 0;
        // A failed formatting batch can indicate an unavailable service.
        // A malformed reply, or a failure for one known unit, can still
        // benefit from stripping the formatting instruction and context.
        const canRetryMissing = (retry: RetryPart) =>
            retry instanceof FragmentCountError || (indexes.length === 1 && retry === undefined);

        await eachSeries(indexes.entries(), async ([position, index]) => {
            const fragment = fragments[index];
            const retry = retried[position];
            const accepts = (part: string) =>
                keepsUnitMarkup(fragment, part) &&
                !refusedTranslation(fragment, part, hints[index]);
            let candidate = typeof retry === 'string' ? retry : undefined;
            const knownProseIssue = proseRetried.has(index);
            const needsProseRetry =
                candidate === undefined
                    ? knownProseIssue && canRetryMissing(retry)
                    : refusedTranslation(fragment, candidate, hints[index]);

            if (needsProseRetry) {
                if (!knownProseIssue) {
                    stat.untranslatedRetried++;
                }
                logger.warn(path, '1 fragment(s) came back untranslated; retrying them.');
                candidate = await recoverProse(fragment, candidate, accepts);
            } else if (
                retry instanceof FragmentCountError ||
                (candidate !== undefined && !keepsUnitMarkup(fragment, candidate))
            ) {
                candidate = await retryIsolated(path, fragment, {
                    what: 'Markup retry',
                    accepts,
                    markupFeedback: feedback,
                });
            }

            if (
                typeof retry === 'string' &&
                fragment.includes('ctype="lb"') &&
                (candidate === undefined || !accepts(candidate))
            ) {
                const withBreaks = await retryProtectedParts(path, fragment);
                if (withBreaks !== undefined && accepts(withBreaks)) {
                    candidate = withBreaks;
                }
            }

            if (candidate !== undefined && keepsUnitMarkup(fragment, candidate)) {
                result[index] = candidate;
                return;
            }

            unfixed++;
            stat.markupDamaged++;
            incomplete.set(fragment, 'UNTRANSLATED_UNITS');
            repairs.set(fragment, 0);
            result[index] = tableTitleFallback(fragment);
        });

        if (unfixed) {
            logger.warn(
                path,
                `${unfixed} fragment(s) stayed damaged after the retry; keeping their source text.`,
            );
        }

        return result;

        async function recoverProse(
            fragment: string,
            candidate: string | undefined,
            accepts: (part: string) => boolean,
        ) {
            const restore =
                candidate === undefined ? undefined : rememberAnswerChecks(fragment, candidate);
            const isolated = await retryIsolated(path, fragment, {
                what: 'Untranslated retry',
                accepts,
            });
            if (isolated === undefined) {
                restore?.();
                return candidate;
            }
            return isolated;
        }
    }

    /**
     * Re-requests fragments containing untranslated source edits or echoes.
     * A request of its own, without memory that copied new prose, is enough
     * to fix most of them, and a request that mentions the failed attempt
     * is not: describing the echo to the model reproduces it - see
     * docs/specs/2026-09-16-translate-untranslated-units-design.md for the
     * numbers.
     *
     * A fragment that still contains untranslated prose keeps its best answer
     * and is counted by the caller without entering the persistent cache.
     */
    async function retryUntranslated(
        path: string,
        fragments: string[],
        parts: string[],
        hints: (SeedHint | undefined)[],
        proseRetried: Set<number>,
    ): Promise<string[]> {
        if (dryRun || marker === null) {
            return parts;
        }

        const rejected = fragments
            .map((_, index) => index)
            .filter((index) => refusedTranslation(fragments[index], parts[index], hints[index]));

        if (!rejected.length) {
            return parts;
        }

        // A retried fragment can still end up under the markup counters:
        // if the retry answer arrives with damaged markup that the repair
        // cannot save, the fragment falls back to its source text there.
        stat.untranslatedRetried += rejected.length;
        rejected.forEach((index) => proseRetried.add(index));
        logger.warn(path, `${rejected.length} fragment(s) came back untranslated; retrying them.`);

        const result = [...parts];
        const indexes = await restoreRejectedLinks(path, rejected, fragments, result, hints);
        if (!indexes.length) {
            return result;
        }

        // Keep the original answer's validation state if every retry is discarded.
        const restoreOriginalChecks = indexes.map((index) =>
            rememberAnswerChecks(fragments[index], parts[index]),
        );

        // A small retry batch usually recovers the prose. Drop the document
        // title and memory so an echo does not repeat for the same reason.
        const retried = await retryFragments(
            path,
            indexes.map((index) => fragments[index]),
            '',
            'Untranslated retry',
        );

        // Reject echoes and copied new prose, not every source-script word:
        // existing localized names and literal code can legitimately survive.
        await eachSeries(indexes.entries(), async ([position, index]) => {
            const fragment = fragments[index];
            const retry = retried[position];
            const acceptsProse = (part: string) =>
                !refusedTranslation(fragment, part, hints[index]);
            const acceptsIsolated = (part: string) =>
                acceptsProse(part) && keepsUnitMarkup(fragment, part);
            if (typeof retry === 'string' && acceptsProse(retry)) {
                result[index] = retry;
                return;
            }

            // Give each remaining unit its own request. A singleton already
            // sent alone only needs the reserve, unless its framing was invalid.
            // A transport failure already had the configured bulk fallback.
            const needsPrimary = indexes.length > 1 || retry instanceof FragmentCountError;
            const hasReply = typeof retry === 'string' || retry instanceof FragmentCountError;
            if (hasReply && (needsPrimary || fallbackClient)) {
                const candidate = await retryIsolated(path, fragment, {
                    what: 'Untranslated retry',
                    accepts: acceptsIsolated,
                    firstModel: needsPrimary ? 'primary' : 'fallback',
                });
                if (candidate !== undefined) {
                    result[index] = candidate;
                    return;
                }
            }

            if (hasReply && !hasLinkProse(fragment)) {
                const reconstructed = await retryProtectedParts(path, fragment);
                if (reconstructed !== undefined && acceptsIsolated(reconstructed)) {
                    result[index] = reconstructed;
                    return;
                }
            }

            restoreOriginalChecks[position]();
        });

        return result;
    }

    async function translateWithSplit(
        path: string,
        fragments: string[],
        context: string,
        hints: (SeedHint | undefined)[] = [],
    ): Promise<string[]> {
        let parts: string[];
        try {
            parts = await translateBatch(path, fragments, context, hints);
        } catch (error) {
            if (error instanceof LLMResponseError && fragments.length > 1) {
                logger.warn(
                    path,
                    `Batch of ${fragments.length} fragments failed (${error.message}); retrying smaller batches.`,
                );
                const result: string[] = [];
                const middle = Math.ceil(fragments.length / 2);
                for (const [start, end] of [
                    [0, middle],
                    [middle, fragments.length],
                ]) {
                    result.push(
                        ...(await translateWithSplit(
                            path,
                            fragments.slice(start, end),
                            context,
                            hints.slice(start, end),
                        )),
                    );
                }
                return result;
            }

            if (!(error instanceof FragmentCountError)) {
                throw error;
            }

            logger.warn(path, `${error.message}; retrying the fragment without document context.`);
            const candidate = await retryIsolated(path, fragments[0], {
                what: 'Fragment count retry',
            });
            if (candidate === undefined) {
                incomplete.set(fragments[0], 'LLM_RESPONSE_ERROR');
                logger.warn(
                    path,
                    'The fragment still has an invalid response; keeping its source text untranslated.',
                );
                return [tableTitleFallback(fragments[0])];
            }
            parts = [candidate];
        }

        const proseRetried = new Set<number>();
        const retried = await retryUntranslated(path, fragments, parts, hints, proseRetried);
        return repairDamaged(path, fragments, retried, context, hints, proseRetried);
    }

    return async function translate(
        path: string,
        texts: string[],
        docContext?: DocContext,
        warnings?: FileWarning[],
        protectedLabels?: ReadonlySet<number>,
    ) {
        const context = describeDocument(path, docContext);
        const promises: Promise<string>[] = [];
        const requests: Promise<void>[] = [];
        const pending: string[] = [];
        let oversized = 0;

        const invalidCachedProse = (
            index: number,
            source: string,
            target: string,
            normalized: string,
        ) =>
            tableTitleIssue(source, target) ||
            (normalized === source && hasSourceProse(source, marker)) ||
            // The skeleton restores the protected text and link brackets during composition.
            (protectedLabels?.has(index) && addsBracketedProtectedLabel(source, target));

        const appendFileWarnings = () => {
            if (!warnings || dryRun) {
                return;
            }

            const issues = new Map<UnitIssue, number>();
            if (oversized) {
                issues.set('OVERSIZED_UNITS', oversized);
            }
            for (const text of pending) {
                const issue = incomplete.get(text);
                if (issue) {
                    issues.set(issue, (issues.get(issue) || 0) + 1);
                }
            }
            for (const [issue, count] of issues) {
                warnings.push(
                    new TranslateError(
                        `${plural(count, 'fragment')} ${unitIssueMessages[issue]}.`,
                        issue,
                    ),
                );
            }
        };
        // Stored translations of the units and, for the changed ones, their
        // previous version from the seed memory of the file: sent along
        // with the unit so the model applies the edit instead of
        // translating from scratch. Without hints the memory is not
        // searched for previous versions at all.
        let resolved: (string | undefined)[] = [];
        let hinted: (SeedHint | undefined)[] = [];
        let fileMatchedIndices: ReadonlySet<number> = new Set();
        if (store) {
            const memory = memoryHints
                ? store.lookupWithProvenance(path, texts, docContext?.literalUnitIds)
                : {...store.resolveWithProvenance(path, texts), hints: []};
            ({translations: resolved, hints: hinted, fileMatchedIndices} = memory);
        }
        function readStoredTranslation(index: number, text: string) {
            const stored = resolved[index];
            if (stored === undefined) {
                return undefined;
            }
            const seeded = Boolean(store?.isSeeded(path, text, stored));
            const {text: healed, normalized, stripped} = cachedRepair(text, stored, seeded);
            // Identity entries for units that still contain source-script
            // characters were cached by older runs that stored untranslated
            // responses. Treat them as misses so the unit gets another chance.
            const refused =
                invalidCachedProse(index, text, healed, normalized) ||
                (!seeded && hasResidualSourceProse(text, healed, marker, allowedSpellings)) ||
                (!store?.isFileSeeded(path, text, stored) &&
                    Boolean(
                        markupIssueForUnit(
                            text,
                            // Seeded translations may legitimately localize URLs.
                            // Check their shape with the source addresses, without
                            // changing the cached translation used for composition.
                            unmaskAddresses(text, maskAddresses(healed)),
                        ),
                    ));
            if (refused) {
                return undefined;
            }
            if (normalized !== stored && !dryRun) {
                // Heal wrapper noise cached by older runs. A dry run
                // estimates, it does not rewrite.
                store?.set(text, normalized);
            }
            stat.cached++;
            stat.markupStripped += stripped;
            return healed;
        }

        let buffer: string[] = [];
        let bufferHints: (SeedHint | undefined)[] = [];
        let bufferTokens = 0;

        const release = () => {
            if (!buffer.length) {
                return;
            }
            const batch = buffer;
            const batchHints = bufferHints;
            const batchTokens = bufferTokens;
            requests.push(
                schedule(async () => {
                    try {
                        if (!dryRun) {
                            logger.request(path, `${batch.length} units, ~${batchTokens} tokens`);
                        }
                        const translated = await translateWithSplit(
                            path,
                            batch,
                            context,
                            batchHints,
                        );
                        translated.forEach((text, i) => {
                            stat.markupStripped += repairs.get(batch[i]) || 0;

                            if (incomplete.has(batch[i])) {
                                // Fell back to the source text: counted as
                                // untranslated and kept out of the store.
                                stat.untranslated++;
                                cache.get(batch[i])?.resolve(text);
                                return;
                            }
                            if (!dryRun && refusedTranslation(batch[i], text, batchHints[i])) {
                                // The model returned source-script text unchanged
                                // and the retry did not fix it. Keep it out of the
                                // store so the next run tries again, and surface
                                // the miss in the stats.
                                stat.untranslated++;
                                stat.untranslatedKept++;
                                incomplete.set(batch[i], 'UNTRANSLATED_UNITS');
                                logger.warn(path, 'Unit returned untranslated by the model.');
                                cache.get(batch[i])?.resolve(text);
                                return;
                            }
                            stat.translatedUnits++;
                            stat.translatedChars += text.length;
                            cache.get(batch[i])?.resolve(text);
                            if (!dryRun) {
                                store?.set(batch[i], text);
                            }
                        });
                    } catch (error) {
                        // Reject and evict pending defers, otherwise files sharing
                        // the same units would await them forever.
                        for (const text of batch) {
                            const defer = cache.get(text);
                            if (defer) {
                                cache.delete(text);
                                incomplete.delete(text);
                                defer.promise.catch(() => {});
                                defer.reject(error);
                            }
                        }
                    }
                }),
            );
            buffer = [];
            bufferHints = [];
            bufferTokens = 0;
        };

        const sourceLiteral = (index: number, text: string): string | undefined => {
            if (!docContext?.literalUnitIds?.has(index)) return undefined;
            const approved = fileMatchedIndices.has(index) ? resolved[index] : undefined;
            if (approved === undefined) return text;
            stat.cached++;
            return normalizeCached(text, approved);
        };

        function enqueueUnit(text: string, tokens: number, hint: SeedHint | undefined) {
            // The memory entry goes out in the same request as the unit, so
            // it counts towards the batch budget. Only towards the batch: a
            // unit that fits alone is still sent with its memory.
            const size = hint
                ? tokens + estimateTokens(renderMemoryEntry(buffer.length + 1, text, hint))
                : tokens;

            if (bufferTokens + size > maxBatchTokens && buffer.length) {
                release();
            }
            buffer.push(text);
            bufferHints.push(hint);
            if (hint) {
                stat.memoryHints++;
            }
            bufferTokens += size;
        }

        for (const [index, text] of texts.entries()) {
            stat.unitsTotal++;
            stat.sourceChars += text.length;

            const literal = sourceLiteral(index, text);
            if (literal !== undefined) {
                promises.push(Promise.resolve(literal));
                continue;
            }

            const tokens = estimateTokens(text);

            if (tokens > maxBatchTokens) {
                logger.warn(
                    path,
                    `Skip document part for translation. Part is too big (~${tokens} tokens > ${maxBatchTokens}).`,
                );
                stat.oversized++;
                oversized++;
                promises.push(Promise.resolve(text));
                continue;
            }

            const cachedTranslation = readStoredTranslation(index, text);
            if (cachedTranslation !== undefined) {
                promises.push(Promise.resolve(cachedTranslation));
                continue;
            }

            if (store) {
                stat.cacheMisses++;
            }

            pending.push(text);
            const cached = cache.get(text);
            if (cached) {
                promises.push(cached.promise);
                continue;
            }

            const defer = new Defer();
            cache.set(text, defer);
            promises.push(defer.promise);

            enqueueUnit(text, tokens, hinted[index]);
        }

        release();

        await Promise.all(requests);
        const translated = await Promise.all(promises);
        appendFileWarnings();
        return translated;
    };
}

function scheduler(limit: number) {
    let active = 0;
    const queue: (() => void)[] = [];

    // Passes the freed slot directly to the next queued task,
    // so `active` never exceeds `limit`.
    const next = () => {
        const task = queue.shift();
        if (task) {
            task();
        } else {
            active--;
        }
    };

    return async function <T>(action: () => Promise<T>): Promise<T> {
        if (active >= limit) {
            await new Promise<void>((resolve) => queue.push(resolve));
        } else {
            active++;
        }

        try {
            return await action();
        } finally {
            next();
        }
    };
}
