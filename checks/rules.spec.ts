import { expect, test } from '@playwright/test';
import { checkImage, checkPdf, notChecked, type ImageInfo } from '../utils/assetRules';
import { judgeResponse, type AssetResponse, type Availability } from '../utils/availability';

const PDF_URL = 'https://image.benq.com/is/content/benqstage/manual';
const IMAGE_URL = 'https://image.benq.com/is/image/benqstage/picture';

const image = (url: string): ImageInfo => ({
  type: 'Image',
  url,
  pendingUrl: '',
  description: '',
  loadState: 'failed',
  sharedUi: '',
});
const answer = (status: number, contentType: string, start: string, signIn = false): AssetResponse => ({
  kind: 'response',
  finalUrl: PDF_URL,
  status,
  contentType,
  start,
  signIn,
});
const available: Availability = { result: 'Available', finalUrl: '', httpStatus: 200, reason: '' };

test('a correct URL passes only when the asset is available', () => {
  expect(checkImage(image(IMAGE_URL), available)).toMatchObject({ status: 'PASS', urlCheck: 'PASS' });
  expect(checkPdf({ url: PDF_URL, label: '' }, available)).toMatchObject({ status: 'PASS', urlCheck: 'PASS' });
  expect(checkPdf({ url: PDF_URL, label: '' }, notChecked('Not tried'))).toMatchObject({ status: 'UNVERIFIED' });
});

test('a working asset with an incorrect URL still fails', () => {
  for (const url of [
    'https://image.benq.com.example.com/is/image/x',
    'http://image.benq.com/is/image/x',
    'https://example.com/a.png?from=https://image.benq.com/',
    'https://staging-guide.benq.com/content/dam/benq-aem-guides/a.png',
  ]) {
    expect(checkImage(image(url), available), url).toMatchObject({
      status: 'FAIL',
      urlCheck: 'FAIL',
      category: 'Incorrect Dynamic Media URL',
    });
  }
});

test('a missing URL is an error, not a failure of the asset', () => {
  const pdf = checkPdf({ url: '', label: '' }, available);
  expect(pdf).toMatchObject({ status: 'ERROR', urlCheck: 'MISSING', category: 'Missing or unresolved URL' });
});

const PDF_CASES: [name: string, response: AssetResponse, status: string, category?: string][] = [
  ['a real PDF', answer(206, 'application/pdf', '%PDF-1.7'), 'PASS'],
  ['a PDF with a general content type', answer(200, 'application/octet-stream', '%PDF-1.4'), 'PASS'],
  ['HTTP 200 with "Image not found"', answer(200, 'text/plain', 'Image not found'), 'FAIL', 'PDF not found'],
  ['HTTP 404', answer(404, 'text/plain', ''), 'FAIL', 'PDF not found'],
  ['HTTP 200 with a web page', answer(200, 'text/html', '<html>Error</html>'), 'FAIL', 'Invalid PDF response'],
  ['HTTP 200 without content', answer(200, 'application/pdf', ''), 'FAIL', 'Invalid PDF response'],
  ['HTTP 200 with an image', answer(200, 'image/png', '\x89PNG\r\n\x1a\n'), 'FAIL', 'Invalid PDF response'],
  ['HTTP 400', answer(400, 'text/plain', 'Bad request'), 'FAIL', 'HTTP error'],
  ['HTTP 500', answer(500, 'text/plain', 'Error'), 'UNVERIFIED', 'HTTP error'],
  ['HTTP 401', answer(401, 'text/plain', ''), 'UNVERIFIED', 'Authentication required'],
  ['a login page', answer(200, 'text/html', '<html>', true), 'UNVERIFIED', 'Authentication required'],
  ['a timeout', { kind: 'timeout', seconds: 30 }, 'UNVERIFIED', 'Network error or timeout'],
  ['a network error', { kind: 'error', reason: 'reset' }, 'UNVERIFIED', 'Network error or timeout'],
];
for (const [name, response, status, category] of PDF_CASES) {
  test(`correct PDF URL, ${name}: ${status}`, () => {
    const result = checkPdf({ url: PDF_URL, label: '' }, judgeResponse('PDF', response));
    expect(result.urlCheck).toBe('PASS');
    expect(result.status).toBe(status);
    expect(result.category).toBe(category);
  });
}
