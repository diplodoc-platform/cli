import {access, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {parse} from 'node-html-parser';
import {describe, expect, test} from 'vitest';

import {TestAdapter, cleanupDirectory, compareDirectories, getTestPaths} from '../fixtures';

async function checkPdfPreview(output: string, section = '') {
    const root = 'https://docs.example.test/product/';
    const directory = section + 'pdf/';
    const url = new URL(directory + 'pdf-page.html', root);
    const html = await readFile(join(output, directory, 'pdf-page.html'), 'utf8');
    const document = parse(html);
    const {data} = JSON.parse(await readFile(join(output, directory, 'pdf-page.json'), 'utf8'));

    expect(
        document.querySelector('html[data-client-renderer="new-cli"][data-pdf-page="true"]'),
    ).toBeTruthy();
    expect(document.querySelectorAll('script#diplodoc-app-state')).toHaveLength(1);
    expect(document.querySelector('script#diplodoc-state')).toBeNull();
    expect(document.querySelector('script[src$="pdf-page.html"]')).toBeNull();

    const base = document.querySelector('base')?.getAttribute('href');
    if (!base) throw new Error('Missing PDF publication base');
    expect(new URL(base, url).href).toBe(root);
    expect(data.cssLink.length).toBeGreaterThan(0);
    for (const href of data.cssLink) {
        expect(href).toMatch(/^_bundle\/new-client\/.+\.css$/u);
        expect(document.querySelector(`link[rel="stylesheet"][href="${href}"]`)).toBeTruthy();
        await access(join(output, href));
    }

    const content = document.querySelector('[data-article-content]');
    if (!content) throw new Error('Missing PDF preview');
    const sections = [data.pdfTitlePages.content, data.html, data.pdfEndingPages.content];
    const pages = sections.flatMap((part) => parse(part).querySelectorAll('.pdf-page-wrapper'));
    const printed = content.querySelectorAll('.pdf-page-wrapper[data-page-break="true"]');
    expect(printed.map((page) => page.textContent)).toEqual(pages.map((page) => page.textContent));
    expect(content.querySelectorAll('.pdf-ending-pages > .pdf-page-wrapper')).toHaveLength(
        data.pdfEndingPages.pageCount,
    );

    const anchor = section.replace('/', '_') + 'page1';
    expect(content.querySelector(`[id="${anchor}"]`)).toBeTruthy();
    expect(content.querySelector(`a[href="${directory}pdf-page.html#${anchor}"]`)).toBeTruthy();
}

const generateMapTestTemplate = (
    testTitle: string,
    testRootPath: string,
    args: string,
    folder = 'pdf',
    ignoreFileContent = false,
) => {
    test(testTitle, async () => {
        const {inputPath, outputPath} = getTestPaths(testRootPath);

        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: false,
            md2html: true,
            args,
        });

        if (folder === 'pdf') {
            await checkPdfPreview(outputPath);
        } else if (testRootPath.endsWith('/multiple-tocs')) {
            await checkPdfPreview(outputPath, 'section1/');
            await checkPdfPreview(outputPath, 'section2/');
        }

        await compareDirectories(`${outputPath}/${folder}`, ignoreFileContent);
        await cleanupDirectory(outputPath);
    });
};

const generateMd2mdTestTemplate = async (testTitle: string, testRootPath: string) => {
    test(testTitle, async () => {
        const {inputPath, outputPath} = getTestPaths(testRootPath);

        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: true,
            md2html: false,
            args: '--allow-custom-resources', // this is common arg in arc ci for md2md
        });

        await compareDirectories(outputPath, true);

        const midOutputFolder = 'final-output';
        const finalOutputPath = outputPath
            .split('/')
            .slice(0, -1)
            .concat(midOutputFolder)
            .join('/');

        await TestAdapter.testBuildPass(outputPath, finalOutputPath, {
            md2md: false,
            md2html: true,
        });

        await compareDirectories(finalOutputPath, true);

        await cleanupDirectory(outputPath);
        await cleanupDirectory(finalOutputPath);
    });
};

describe('Pdf page mode', () => {
    generateMapTestTemplate(
        'creates a pdf folder when the --pdf flag is specified',
        'mocks/pdf-page/flag-enabled',
        '-j2 --pdf',
    );

    generateMapTestTemplate(
        'creates a pdf folder when the .yfm option is specified',
        'mocks/pdf-page/yfm-config',
        '-j2',
    );

    generateMapTestTemplate(
        'creates pdf-page.json for each standalone toc',
        'mocks/pdf-page/multiple-tocs',
        '--pdf',
        '',
        true,
    );
});

describe('Pdf page with titles', () => {
    generateMapTestTemplate(
        'Generates content for pdf genrator with title pages',
        'mocks/pdf-page/title-pages',
        '--pdf',
    );

    generateMapTestTemplate(
        'Generates pdf title pages as regular entries for debug purpose',
        'mocks/pdf-page/title-pages',
        '--pdf-debug',
        '',
        true,
    );
});

describe('Pdf generation with md2md phase, only files structure', () => {
    generateMd2mdTestTemplate(
        'Generates md2md content, then uses it for md2html render with pdf when .yfm options is specified',
        'mocks/pdf-page/title-pages',
    );
});

describe('Pdf page with custom icon', () => {
    test('md2md copies custom pdf icon asset to output', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/pdf-page/custom-pdf-icon');

        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: true,
            md2html: false,
            args: '--allow-custom-resources',
        });

        await compareDirectories(outputPath, true);
        await cleanupDirectory(outputPath);
    });

    test('md2html publishes the PDF control and custom icon in the shared client', async () => {
        const {inputPath, outputPath} = getTestPaths('mocks/pdf-page/custom-pdf-icon');

        await TestAdapter.testBuildPass(inputPath, outputPath, {
            md2md: false,
            md2html: true,
        });

        const html = parse(await readFile(join(outputPath, 'index.html'), 'utf8'));
        const payload = html.querySelector('script#diplodoc-app-state')?.rawText;
        if (!payload) throw new Error('Missing article state');
        const control = html.querySelector('a[href="pdf/output.pdf"][aria-label="PDF"]');
        expect(control?.querySelector('img')?.getAttribute('src')).toBe(
            '_assets/custom-pdf-icon.svg',
        );

        expect(JSON.parse(payload)['cli.document'].features.pdf).toEqual({
            href: 'pdf/output.pdf',
            position: 'header',
            size: 'M',
            icon: '_assets/custom-pdf-icon.svg',
        });

        await compareDirectories(outputPath);
        await cleanupDirectory(outputPath);
    });
});
