import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter, join} from 'node:path';
import {afterEach, describe, expect, it} from 'vitest';

import {TestAdapter} from '../fixtures';

const baseDate = '2026-01-10T12:00:00Z';
const includeDate = '2026-03-20T12:00:00Z';
const copiedIncludeDate = '2026-04-21T12:00:00Z';
const linkedPageDate = '2026-05-22T12:00:00Z';

function commit(id: string, date: string, ...paths: string[]) {
    return [
        `commit ${id.repeat(40)}`,
        'author: fixture',
        `date: ${date}`,
        '',
        '    Update documentation',
        '',
        ...paths,
        '',
        '',
    ].join('\n');
}

const logs = {
    docs:
        commit('a', linkedPageDate, 'M docs/linked.md') +
        commit('b', includeDate, 'M docs/_includes/common.md') +
        commit('c', baseDate, 'A docs/guide.md', 'A docs/copied.md') +
        commit('d', '2025-12-09T12:00:00Z', 'A docs/_includes/common.md'),
    shared:
        // Changing only copy-info leaves no name-status entries.
        commit('e', linkedPageDate) +
        commit('f', copiedIncludeDate, 'M shared/original.md') +
        commit('1', '2025-12-09T12:00:00Z', 'A shared/original.md'),
};

const retryLog = commit('a', linkedPageDate, 'M docs/linked.md');
const partialLog =
    retryLog +
    commit('c', baseDate, 'A docs/guide.md', 'A docs/copied.md') +
    commit('d', '2025-12-09T12:00:00Z', 'A docs/_includes/common.md');

const expectedDates = {
    guide: '2026-03-20T12:00:00.000Z',
    copied: '2026-04-21T12:00:00.000Z',
    linked: '2026-05-22T12:00:00.000Z',
};

async function manifestDates(output: string) {
    const manifest = JSON.parse(await readFile(join(output, 'yfm-build-manifest.json'), 'utf8'));
    return manifest.pageModifiedTimes;
}

// The fake Arc process must receive a Unix termination signal while its stdout is open.
describe.skipIf(process.platform === 'win32')('Arcadia modification dates', () => {
    let root: string | undefined;

    afterEach(async () => {
        if (root) {
            await rm(root, {recursive: true, force: true});
        }
    });

    async function project({
        failure = '',
        mtimes = 'true',
        scope = 'shared',
    }: {failure?: 'deadline' | 'stall' | ''; mtimes?: string; scope?: string} = {}) {
        const fixture = await realpath(await mkdtemp(join(tmpdir(), 'diplodoc-arcadia-dates-')));
        root = fixture;
        const input = join(fixture, 'docs');
        const bin = join(fixture, 'bin');
        const trace = join(fixture, 'arc-events');
        await Promise.all([
            mkdir(join(input, '_includes'), {recursive: true}),
            mkdir(bin),
            mkdir(join(fixture, 'shared')),
        ]);
        await Promise.all([
            writeFile(
                join(input, '.yfm'),
                `extensions: [arcadia-vcs]\nvcs:\n  enabled: true\n  scopes: [${scope}]\nmtimes: ${mtimes}\nlint: false\n`,
            ),
            writeFile(
                join(input, 'toc.yaml'),
                'title: Dates\nitems:\n- name: Guide\n  href: guide.md\n- name: Copied include\n  href: copied.md\n- name: Linked page\n  href: linked.md\n',
            ),
            writeFile(
                join(input, 'guide.md'),
                '# Guide\n\n{% include [Common](_includes/common.md) %}\n\n[Linked page](linked.md)\n',
            ),
            writeFile(
                join(input, 'copied.md'),
                '# Copied include\n\n{% include [Copied](_includes/copied.md) %}\n',
            ),
            writeFile(join(input, 'linked.md'), '# Linked page\n'),
            writeFile(join(input, '_includes/common.md'), 'Ordinary include\n'),
            writeFile(
                join(input, '_includes/copied.md'),
                '---\nvcsPath: shared/original.md\n---\nCopied content\n',
            ),
            writeFile(join(fixture, 'shared/original.md'), 'Copied content\n'),
            writeFile(
                join(bin, 'arc'),
                `#!/usr/bin/env node
const {appendFileSync, readFileSync} = require('node:fs');
const [action, ...args] = process.argv.slice(2);
if (action === 'root') {
    console.log(${JSON.stringify(fixture)});
} else if (action === 'log' && args.includes('--name-status')) {
    const scope = args.at(-1).replace(/\\/$/, '');
    const output = ${JSON.stringify(logs)}[scope];
    if (!output) process.exit(2);
    const trace = ${JSON.stringify(trace)};
    appendFileSync(trace, 'start ' + scope + '\\n');
    const failure = scope === 'docs' ? ${JSON.stringify(failure)} : '';
    if (failure === 'deadline') {
        const retry = readFileSync(trace, 'utf8').includes('start docs\\nstart docs\\n');
        const partialOutput = retry ? ${JSON.stringify(retryLog)} : ${JSON.stringify(partialLog)};
        process.stdout.write(partialOutput, () => {
            process.stderr.write('DEADLINE_EXCEEDED\\n', () => process.exit(1));
        });
        return;
    }
    process.on('SIGTERM', () => {
        appendFileSync(trace, 'stop ' + scope + '\\n');
        process.exit(0);
    });
    // Guard against a test failure leaving the fixture process running.
    setTimeout(() => process.exit(3), 8000);
    process.stdout.write(failure === 'stall' ? ${JSON.stringify(partialLog)} : output);
} else {
    process.exit(2);
}
`,
                {mode: 0o755},
            ),
        ]);
        const output = join(fixture, 'output');
        const env = {PATH: [bin, process.env.PATH].filter(Boolean).join(delimiter)};
        return {input, output, trace, env};
    }

    it.each(['html', 'md'])(
        'publishes the same include dates in %s with two workers and stops both history processes',
        async (format) => {
            const {input, output, trace, env} = await project({scope: 'shared/'});
            const report = await TestAdapter.build.run(input, output, ['-f', format, '-j2'], env);
            expect(report.code, report.errors.join('\n')).toBe(0);

            const events = (await readFile(trace, 'utf8')).trim().split('\n').sort();
            expect(events).toEqual(['start docs', 'start shared', 'stop docs', 'stop shared']);

            if (format === 'md') {
                expect(await manifestDates(output)).toEqual(expectedDates);
            } else {
                for (const [page, date] of Object.entries(expectedDates)) {
                    const html = await readFile(join(output, `${page}.html`), 'utf8');
                    expect(html).toContain(`property="article:modified_time" content="${date}"`);
                }
            }
        },
    );

    it('keeps dates from the first attempt when a strict build gets less history on retry', async () => {
        const {input, output, trace, env} = await project({failure: 'deadline'});
        const report = await TestAdapter.runner.runRaw(
            ['--input', input, '--output', output, '-f', 'md', '-j2', '--strict'],
            env,
        );
        expect(report.code, report.stderr).toBe(0);
        expect(report.stderr).toContain('Arc history timed out');
        expect(await manifestDates(output)).toEqual({
            copied: expectedDates.copied,
            linked: expectedDates.linked,
        });

        const events = (await readFile(trace, 'utf8')).trim().split('\n').sort();
        expect(events).toEqual(['start docs', 'start docs', 'start shared', 'stop shared']);
    });

    it('applies the project timeout from .yfm and keeps confirmed page dates', async () => {
        const {input, output, trace, env} = await project({
            failure: 'stall',
            mtimes: '{enabled: true, timeoutSeconds: 2}',
        });
        const report = await TestAdapter.runner.runRaw(
            ['--input', input, '--output', output, '-f', 'md', '--strict'],
            env,
        );
        expect(report.code, report.stderr).toBe(0);
        expect(report.stderr).toContain('Arc history timed out');
        expect(await manifestDates(output)).toEqual({
            copied: expectedDates.copied,
            linked: expectedDates.linked,
        });
        const events = (await readFile(trace, 'utf8')).trim().split('\n').sort();
        expect(events).toEqual(['start docs', 'start shared', 'stop docs', 'stop shared']);
    });

    it('does not look up modification dates when mtimes is false', async () => {
        const {input, output, trace, env} = await project({mtimes: 'false'});
        const report = await TestAdapter.build.run(input, output, ['-f', 'md'], env);

        expect(report.code, report.errors.join('\n')).toBe(0);
        expect(await manifestDates(output)).toBeUndefined();
        await expect(readFile(trace, 'utf8')).rejects.toMatchObject({code: 'ENOENT'});
    });
});
