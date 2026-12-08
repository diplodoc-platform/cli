import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {dirname, extname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium, expect} from '@playwright/test';

const installation = process.argv[2];
assert(
    installation,
    'Pass the directory of a clean installation of the packed CLI and this extension.',
);
const consumer = resolve(installation);
const resolver = createRequire(join(consumer, 'package.json'));
const cli = createRequire(resolver.resolve('@diplodoc/cli'));
const extension = createRequire(resolver.resolve('@diplodoc/cli-extension'));
const cliManifest = cli.resolve('@diplodoc/cli/package');
const binary = join(dirname(cliManifest), cli(cliManifest).bin.yfm);
assert.equal(cli.resolve('@diplodoc/cli'), extension.resolve('@diplodoc/cli'));
// The legacy package exports its SSR entry but not its package.json.
const legacyEntry = cli.resolve('@diplodoc/client/ssr');
let directory = dirname(legacyEntry);
let legacy;
while (directory !== dirname(directory)) {
    const packageFile = join(directory, 'package.json');
    try {
        const manifest = JSON.parse(await readFile(packageFile, 'utf8'));
        if (manifest.name === '@diplodoc/client') {
            legacy = manifest;
            break;
        }
    } catch (error) {
        if (error.code !== 'ENOENT') {
            throw error;
        }
    }
    directory = dirname(directory);
}
assert.match(legacy?.version ?? '', /^5\./);
const sdk = extension('@diplodoc/client-next/package.json');
assert.equal(sdk.name, '@diplodoc/client');
assert.match(sdk.version, /^6\./);
assert.notEqual(legacyEntry, extension.resolve('@diplodoc/client-next/server'));

const output = await realpath(await mkdtemp(join(tmpdir(), 'diplodoc-cli-renderer-')));
const input = fileURLToPath(new URL('./article/', import.meta.url));
const prefix = '/nested/';
const mime = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
};
const digest = (body) => createHash('sha256').update(body).digest('hex');

function publishedFile(folder, pathname) {
    assert(pathname.startsWith(prefix), pathname);
    const file = resolve(folder, decodeURIComponent(pathname.slice(prefix.length)));
    assert(file.startsWith(folder + sep), file);
    return file;
}

function servePublication(folder) {
    return createServer(async (req, res) => {
        try {
            const url = new URL(req.url, 'http://localhost');
            const file = publishedFile(folder, url.pathname);
            const bytes = await readFile(file);
            res.writeHead(200, {'Content-Type': mime[extname(file)] || 'application/octet-stream'});
            res.end(bytes);
        } catch {
            res.writeHead(404).end();
        }
    });
}

async function verifyHost(browser, host) {
    const folder = resolve(output, host);
    const command = ['build', '-i', input, '-o', folder, '--base-href', prefix];
    if (host === 'candidate') {
        command.push('--extensions', '@diplodoc/cli-extension');
    }
    execFileSync(process.execPath, [binary, ...command], {
        cwd: consumer,
        stdio: 'inherit',
    });

    const server = servePublication(folder);
    await new Promise((ok, fail) => {
        server.once('error', fail);
        server.listen(0, '127.0.0.1', ok);
    });

    const context = await browser.newContext();
    const page = await context.newPage();
    const failures = [];
    const assets = new Map();
    const candidate = host === 'candidate';
    const root = 'http://127.0.0.1:' + server.address().port + prefix;

    // Capture the exact bytes delivered to Chromium before a full page navigation
    // invalidates its DevTools response-body handles.
    await context.route(/\.(?:css|js)(?:\?.*)?$/, async (route) => {
        try {
            const response = await route.fetch();
            const {pathname} = new URL(response.url());
            const mimeType = response.headers()['content-type'];
            assert.equal(response.status(), 200, pathname);
            assert.match(
                mimeType,
                extname(pathname) === '.css' ? /^text\/css/ : /^(?:application|text)\/javascript/,
            );

            const body = await response.body();
            const sha256 = digest(body);
            assert.equal(sha256, digest(await readFile(publishedFile(folder, pathname))), pathname);
            await route.fulfill({response, body});
            assets.set(pathname, {pathname, mimeType, sha256});
        } catch (error) {
            failures.push(error.message);
            await route.abort().catch(() => undefined);
        }
    });
    page.on('pageerror', (error) => failures.push(error.message));

    try {
        const response = await page.goto(root + 'index.html');
        const html = await response.text();
        assert.equal(response.status(), 200);
        assert.match(html, /<h1\b[^>]*>[\s\S]*?Client consumer[\s\S]*?<\/h1>/);
        assert.equal(html.includes('data-client-renderer="new-cli"'), candidate);
        assert(!html.includes('_system'), 'Technical tags must stay out of public HTML');
        if (candidate) {
            assert(html.includes('"tags":["guide","second"]'));
        }

        await expect(
            page.getByRole('heading', {name: 'Client consumer', exact: true}),
        ).toBeVisible();
        if (candidate) {
            await page.locator('[data-article-content][data-article-ready=true]').waitFor();
        }

        await page.getByRole('link', {name: 'Read the article', exact: true}).click();
        const child = page.getByRole('heading', {name: 'Common client child', exact: true});
        await expect(child).toBeVisible();
        await expect(page).toHaveURL((url) => url.pathname === prefix + 'guide/child.html');
        await page.goBack();
        await expect(
            page.getByRole('heading', {name: 'Client consumer', exact: true}),
        ).toBeVisible();
        await page.goForward();
        await expect(child).toBeVisible();
        await page.getByRole('tab', {name: 'Details', exact: true}).click();
        await expect(page.getByText('Shared renderer active.', {exact: true})).toBeVisible();
        await page.waitForLoadState('load');

        assert.deepEqual(failures, []);
        const files = [...assets.values()];
        assert(files.some(({pathname}) => pathname.endsWith('.js')));
        assert(files.some(({pathname}) => pathname.endsWith('.css')));
        assert.equal(
            files.some(({pathname}) => pathname.includes('/_bundle/new-client/')),
            candidate,
        );
        return {host, ssr: true, navigation: true, history: true, tabs: true, assets: files};
    } finally {
        await context.close();
        server.closeAllConnections();
        await new Promise((done) => server.close(done));
    }
}

const browser = await chromium.launch();
try {
    for (const host of ['legacy', 'candidate']) {
        const result = await verifyHost(browser, host);
        console.log(host, result.assets.length, 'assets, SSR, navigation, history, tabs OK');
    }
} finally {
    await browser.close();
    await rm(output, {recursive: true, force: true});
}
