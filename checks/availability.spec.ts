import { expect, test, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AemPage } from '../pages/AemPage';
import type { AssetLimits } from '../pages/AssetProbe';
import { checkGuide } from '../pages/checkGuide';
import { GuideTopics } from '../pages/GuideTopics';
import type { ImageInfo } from '../utils/assetRules';
import { excelSheets } from '../utils/excelReport';
import { saveReport } from '../utils/htmlReport';
import { LoginGate } from '../utils/loginGate';
import { emptyPage, redactPage, type FoundAsset, type PageResult, type RunResult } from '../utils/report';
import { background, img, startFakeGuide, type FakeGuide } from './fakeGuide';

const QUICK: Partial<AssetLimits> = { imageTimeoutMs: 1_500, pdfTimeoutMs: 1_500, retryDelayMs: 50 };

function openAemPage(page: Page): AemPage {
  const login = { originProblem: 'not used', credentialsProblem: 'not used' };
  return new AemPage(page, login, new LoginGate(), '[check]', QUICK);
}

/** Checks the whole fake guide in the same way as a real one. */
async function audit(page: Page, guide: FakeGuide): Promise<PageResult> {
  const result = emptyPage(`${guide.origin}/guide/en/1.html`);
  const aemPage = openAemPage(page);
  await aemPage.open(result.pageUrl);
  await checkGuide(aemPage, new GuideTopics(page, aemPage), result, () => undefined);
  return result;
}

function outcome(result: PageResult, guide: FakeGuide, name: string): string {
  const found = result.assets.filter((asset: FoundAsset) => asset.url === guide.asset(name));
  expect(found, name).toHaveLength(1);
  const [asset] = found;
  expect(asset?.urlCheck, name).toBe('PASS');
  return [asset?.status, asset?.availability.httpStatus ?? 'no status', asset?.category ?? 'no problem'].join(' | ');
}

test('images with a correct URL are judged by whether they really load', async ({ page }) => {
  const expected: Record<string, string> = {
    'good.png': 'PASS | 200 | no problem',
    'moved.png': 'PASS | 200 | no problem',
    'lazy.png': 'PASS | 200 | no problem',
    'recovers.png': 'PASS | 200 | no problem',
    'good-background.png': 'PASS | 200 | no problem',
    'says-not-found.png': 'FAIL | 200 | Image not found',
    'unable-to-find.png': 'FAIL | 403 | Image not found',
    'missing.png': 'FAIL | 404 | Image not found',
    'broken-background.png': 'FAIL | 200 | Image not found',
    'page.png': 'FAIL | 200 | Broken image',
    'empty.png': 'FAIL | 200 | Broken image',
    'damaged.png': 'FAIL | 200 | Broken image',
    'server-error.png': 'UNVERIFIED | 503 | HTTP error',
    'refused.png': 'UNVERIFIED | 403 | Authentication required',
  };
  const backgrounds = ['good-background.png', 'broken-background.png'];
  const plain = Object.keys(expected).filter((name) => !backgrounds.includes(name) && name !== 'lazy.png');
  const first = plain.map((name) => img(name)).join('') + backgrounds.map(background).join('');
  const second = `<div style="height:6000px"></div>${img('lazy.png', 'loading="lazy"')}`;
  const guide = await startFakeGuide([first, second], ['good.pdf']);
  try {
    const result = await audit(page, guide);

    const actual = Object.fromEntries(Object.keys(expected).map((name) => [name, outcome(result, guide, name)]));
    expect(actual).toEqual(expected);
    // Broken images did not stop the walk.
    expect(result.traversal?.steps.map((step) => step.result)).toEqual(['FAIL', 'PASS']);
    expect(result.traversal?.complete).toBe(true);
    // An image that already loaded is not requested again. The PDF is on both topics, but opened once.
    expect(guide.visits('lazy.png')).toBe(1);
    expect(guide.visits('good.pdf')).toBe(1);
    // A temporary problem is tried twice after the browser's own request, and no more.
    expect(guide.visits('server-error.png')).toBe(3);
  } finally {
    await guide.close();
  }
});

test('PDFs with a correct URL are judged by their content, and the report explains every problem', async ({ page }) => {
  const expected: Record<string, string> = {
    'good.pdf': 'PASS | 200 | no problem',
    'moved.pdf': 'PASS | 200 | no problem',
    'says-not-found.pdf': 'FAIL | 200 | PDF not found',
    'missing.pdf': 'FAIL | 404 | PDF not found',
    'page.pdf': 'FAIL | 200 | Invalid PDF response',
    'wrong-type.pdf': 'FAIL | 200 | Invalid PDF response',
    'empty.pdf': 'FAIL | 200 | Invalid PDF response',
    'login.pdf': 'UNVERIFIED | 200 | Authentication required',
    'slow.pdf': 'UNVERIFIED | no status | Network error or timeout',
    'cut.pdf': 'UNVERIFIED | no status | Network error or timeout',
  };
  const wrongUrl = '<img alt="wrong" width="90" height="90" src="/other/wrong.png?token=secret-value">';
  const topic = img('good.png') + img('says-not-found.png') + img('page.png') + wrongUrl;
  const guide = await startFakeGuide([topic], Object.keys(expected));
  const folder = mkdtempSync(path.join(os.tmpdir(), 'dynamic-media-check-'));
  try {
    const result = await audit(page, guide);
    const actual = Object.fromEntries(Object.keys(expected).map((name) => [name, outcome(result, guide, name)]));
    expect(actual).toEqual(expected);

    const file = path.join(folder, 'report.html');
    const now = new Date();
    const run: RunResult = {
      startedAt: now,
      finishedAt: now,
      pageUrls: [result.pageUrl],
      pages: [redactPage(result)],
    };
    saveReport(run, file);
    const html = readFileSync(file, 'utf8');
    expect(html).not.toContain('secret-value');

    await page.setContent(html);
    const text = (id: string) => page.locator(`section#${id}`).innerText();
    const images = await text('image-failures');
    for (const part of ['Image Failures (3)', 'Incorrect Dynamic Media URL (1)', 'Image not found (1)', 'Broken image (1)']) {
      expect(images).toContain(part);
    }
    const pdfs = await text('pdf-failures');
    for (const part of ['PDF Failures (5)', 'PDF not found (2)', 'Invalid PDF response (3)']) expect(pdfs).toContain(part);
    const brokenImages = await text('broken-images');
    expect(brokenImages).toContain('Correct URL but Broken Image (2)');
    expect(brokenImages).toContain('Correct client library URL, image unavailable');
    expect(brokenImages).not.toContain('Incorrect Dynamic Media URL');
    expect(await text('incorrect-urls')).toContain('Incorrect Dynamic Media URL (1)');
    expect(await text('broken-pdfs')).toContain('Correct URL but Missing or Invalid PDF (5)');
    const unverified = await text('unverified');
    for (const part of ['Unverified Assets (3)', 'Authentication required (1)', 'Network error or timeout (2)']) {
      expect(unverified).toContain(part);
    }
    const sites = await text('sites');
    expect(sites).toContain('3 failed, 1 passed');
    expect(sites).toContain('5 failed, 3 unverified, 2 passed');

    // The Excel sheets list the same assets.
    const sheets = excelSheets(run, 'report.html');
    expect(JSON.stringify(sheets)).not.toContain('secret-value');
    expect(sheets.map((sheet) => [sheet.name, sheet.rows.length])).toEqual([
      ['All Sites', 1],
      ['Image Failures', 3],
      ['PDF Failures', 5],
      ['Correct URL but Broken Image', 2],
      ['Correct URL but PDF Unavailable', 5],
      ['Incorrect Dynamic Media URL', 1],
      ['Unverified Assets', 3],
      ['Run Details', 4],
    ]);
  } finally {
    await guide.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('an image that never answers is unverified, and is not requested again on other topics', async ({ page }) => {
  const guide = await startFakeGuide(['<p>No images</p>']);
  try {
    const aemPage = openAemPage(page);
    await aemPage.open(`${guide.origin}/guide/en/1.html`);
    const image: ImageInfo = {
      type: 'Image',
      url: guide.asset('slow.png'),
      pendingUrl: '',
      description: '',
      loadState: 'loading',
      sharedUi: '',
    };
    const [first, again] = await Promise.all([aemPage.imageAvailability(image), aemPage.imageAvailability(image)]);
    expect(first).toMatchObject({ result: 'Unverified', category: 'Network error or timeout' });
    expect(again).toBe(first);
    expect(guide.visits('slow.png')).toBe(2);
  } finally {
    await guide.close();
  }
});
