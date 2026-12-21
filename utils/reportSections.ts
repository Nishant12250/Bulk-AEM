import type { AssetStatus } from './assetRules';
import type { FoundAsset, PageResult } from './report';

/** One asset together with the site it belongs to. */
export interface Check {
  site: PageResult;
  asset: FoundAsset;
}

export interface AssetSection {
  /** The id of the section in the HTML report. */
  id: string;
  title: string;
  /** The Excel sheet. Excel allows at most 31 characters. */
  sheet: string;
  badge: AssetStatus;
  includes: (asset: FoundAsset) => boolean;
  /** Shown when there is nothing to list. */
  none: string;
  /** The assets are also in the image or PDF failures. */
  repeated?: boolean;
}

export function isPdf(asset: FoundAsset): boolean {
  return asset.type === 'Download PDF';
}

const failed = (asset: FoundAsset) => asset.status === 'FAIL';
const urlIsCorrect = (asset: FoundAsset) => asset.urlCheck === 'PASS';

/** The HTML report and the Excel file have the same sections, with the same assets. */
export const ASSET_SECTIONS: AssetSection[] = [
  {
    id: 'image-failures',
    title: 'Image Failures',
    sheet: 'Image Failures',
    badge: 'FAIL',
    includes: (asset) => failed(asset) && !isPdf(asset),
    none: 'No image failures',
  },
  {
    id: 'pdf-failures',
    title: 'PDF Failures',
    sheet: 'PDF Failures',
    badge: 'FAIL',
    includes: (asset) => failed(asset) && isPdf(asset),
    none: 'No PDF failures',
  },
  {
    id: 'broken-images',
    title: 'Correct URL but Broken Image',
    sheet: 'Correct URL but Broken Image',
    badge: 'FAIL',
    includes: (asset) => failed(asset) && urlIsCorrect(asset) && !isPdf(asset),
    none: 'No image with a correct URL is broken or missing',
    repeated: true,
  },
  {
    id: 'broken-pdfs',
    title: 'Correct URL but Missing or Invalid PDF',
    sheet: 'Correct URL but PDF Unavailable',
    badge: 'FAIL',
    includes: (asset) => failed(asset) && urlIsCorrect(asset) && isPdf(asset),
    none: 'No PDF with a correct URL is missing or invalid',
    repeated: true,
  },
  {
    id: 'incorrect-urls',
    title: 'Incorrect Dynamic Media URL',
    sheet: 'Incorrect Dynamic Media URL',
    badge: 'FAIL',
    includes: (asset) => failed(asset) && !urlIsCorrect(asset),
    none: 'No asset has an incorrect URL',
    repeated: true,
  },
  {
    id: 'unverified',
    title: 'Unverified Assets',
    sheet: 'Unverified Assets',
    badge: 'UNVERIFIED',
    // Without a URL, nothing can be verified either. Those keep their own final status, ERROR.
    includes: (asset) => asset.status === 'UNVERIFIED' || asset.status === 'ERROR',
    none: 'No unverified assets',
  },
];

/** The short reason. The exact finding, such as an HTTP status or message, is in `details`. */
export function failureReason(asset: FoundAsset): string {
  if (asset.status === 'PASS') return '';
  if (asset.status !== 'FAIL' || asset.rule === undefined) return asset.category ?? 'Not confirmed';
  const url = asset.rule === 'Dynamic Media' ? 'Dynamic Media' : 'client library';
  return `Correct ${url} URL, ${isPdf(asset) ? 'PDF' : 'image'} unavailable`;
}

export function details(asset: FoundAsset): string {
  const group = asset.category;
  if (group === undefined || group === failureReason(asset)) return asset.issue;
  return `${group}: ${asset.issue}`;
}

export function countOf(site: PageResult, pdf: boolean, status: AssetStatus): number {
  return site.assets.filter((asset) => isPdf(asset) === pdf && asset.status === status).length;
}

/** Problems of the site itself, or an empty string. */
export function siteNotes(site: PageResult): string {
  return [...(site.problem === undefined ? [] : [site.problem.reason]), ...site.coverageIssues].join('\n');
}
