import { expect, test } from '@playwright/test';
import { inflateRawSync } from 'node:zlib';
import { checkImage, checkPdf, type AssetResult } from '../utils/assetRules';
import { judgeResponse, type AssetResponse } from '../utils/availability';
import { excelSheets } from '../utils/excelReport';
import { allPages, emptyPage, type FoundAsset, type PageResult, type RunResult } from '../utils/report';
import { failureReason } from '../utils/reportSections';
import { buildWorkbook, type Cell } from '../utils/xlsx';

const SITE = 'https://staging-guide.benq.com';
const DYNAMIC_MEDIA = 'https://image.benq.com/is/';

const answer = (status: number, contentType: string, start: string): AssetResponse => ({
  kind: 'response',
  finalUrl: '',
  status,
  contentType,
  start,
  signIn: false,
});
const NOT_FOUND = answer(200, 'text/plain', 'Image not found');
const PICTURE = answer(200, 'image/jpeg', '\xff\xd8\xff');

function image(url: string, response: AssetResponse): AssetResult {
  const info = { type: 'Image' as const, url, pendingUrl: '', description: '', loadState: 'failed' as const, sharedUi: '' };
  return checkImage(info, judgeResponse('image', response));
}
function pdf(url: string, response: AssetResponse): AssetResult {
  return checkPdf({ url, label: 'Download PDF' }, judgeResponse('PDF', response));
}
function on(topic: string, asset: AssetResult): FoundAsset {
  return { ...asset, topic: { heading: topic, url: `${SITE}/monitor/ma/en/${topic}.html` } };
}
function site(path: string, assets: FoundAsset[], extra: Partial<PageResult> = {}): PageResult {
  const traversal = { container: 'main', complete: true, steps: [] };
  return { ...emptyPage(`${SITE}${path}`), assets, traversal, ...extra };
}
function run(...pages: PageResult[]): RunResult {
  return { startedAt: new Date(), finishedAt: new Date(), pageUrls: pages.map((page) => page.pageUrl), pages };
}

test('failure reasons separate a correct URL from an incorrect one', () => {
  const reasons = [
    image(`${DYNAMIC_MEDIA}image/a`, NOT_FOUND),
    pdf(`${DYNAMIC_MEDIA}content/a`, NOT_FOUND),
    image(`${SITE}/content/dam/a.png`, PICTURE),
    pdf(`${DYNAMIC_MEDIA}content/a`, { kind: 'timeout', seconds: 30 }),
    pdf(`${DYNAMIC_MEDIA}content/a`, answer(401, 'text/plain', '')),
  ].map((asset) => `${asset.status}: ${failureReason(asset)}`);
  expect(reasons).toEqual([
    'FAIL: Correct Dynamic Media URL, image unavailable',
    'FAIL: Correct Dynamic Media URL, PDF unavailable',
    'FAIL: Incorrect Dynamic Media URL',
    'UNVERIFIED: Network error or timeout',
    'UNVERIFIED: Authentication required',
  ]);
});

test('a site listed twice has one row, and its distinct failures are kept', () => {
  const broken = image(`${DYNAMIC_MEDIA}image/a`, NOT_FOUND);
  const other = image(`${DYNAMIC_MEDIA}image/b`, NOT_FOUND);
  const audit = run(
    site('/monitor/ma/en/one.html', [on('one', broken), on('one', broken), on('two', broken)]),
    site('/content/guide/monitor/ma/en/two.html', [on('two', broken), on('two', other)]),
    // Another language, and another guide, are other sites.
    site('/monitor/ma/de/one.html', []),
    site('/monitor/bl/en/one.html', []),
  );

  expect(allPages(audit)).toHaveLength(3);
  const sheets = excelSheets(audit, 'report.html');
  const rows = (name: string) => sheets.find((sheet) => sheet.name === name)?.rows ?? [];
  expect(rows('All Sites')[0]).toContain(`${SITE}/content/guide/monitor/ma/en/two.html`);
  // The same image on two topics is two rows. Its repeats on one topic are not.
  const text = (cell: Cell | undefined) => (typeof cell === 'object' ? cell.text : cell);
  expect(rows('Correct URL but Broken Image').map((row) => [text(row[2]), text(row[4])])).toEqual([
    ['one', `${DYNAMIC_MEDIA}image/a`],
    ['two', `${DYNAMIC_MEDIA}image/a`],
    ['two', `${DYNAMIC_MEDIA}image/b`],
  ]);
});

test('an address that did not open is not hidden by a good check of the same site', () => {
  const failed = site('/monitor/ma/en/old.html', [], { problem: { status: 'LOAD FAILED', reason: 'HTTP status 404' } });
  const [merged] = allPages(run(failed, site('/monitor/ma/en/one.html', [])));
  expect(merged?.problem).toBeUndefined();
  expect(merged?.coverageIssues).toEqual([`Also listed as ${failed.pageUrl}: LOAD FAILED, HTTP status 404`]);
});

test('images without a URL are all kept, because they cannot be told apart', () => {
  const missing = on('one', image('', NOT_FOUND));
  expect(allPages(run(site('/monitor/ma/en/one.html', [missing, missing])))[0]?.assets).toHaveLength(2);
});

test('Excel sheets have valid names, and page text cannot break the file or become a formula', () => {
  for (const { name } of excelSheets(run(), 'report.html')) {
    expect(name.length, name).toBeLessThanOrEqual(31);
    expect(name).not.toMatch(/[\\/?*[\]:]/);
  }
  const text = '=1+1 <b>&"\u0001 \ud83d';
  const file = buildWorkbook([{ name: 'A', columns: [{ heading: 'Text', width: 10 }], rows: [[text]] }]);
  const content = readZipped(file, 'xl/worksheets/sheet1.xml');
  expect(content).toContain('t="inlineStr"><is><t xml:space="preserve">=1+1 &lt;b&gt;&amp;&quot; </t>');
  expect(content).not.toContain('<f>');
});

function readZipped(file: Buffer, name: string): string {
  const start = file.indexOf(name) - 30;
  const from = start + 30 + name.length;
  return inflateRawSync(file.subarray(from, from + file.readUInt32LE(start + 18))).toString('utf8');
}
