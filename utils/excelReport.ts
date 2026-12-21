import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { allPages, incompleteReason, isComplete, isWebUrl, pageStatus, type RunResult } from './report';
import { ASSET_SECTIONS, countOf, details, failureReason, siteNotes, type Check } from './reportSections';
import { siteName } from './sites';
import { buildWorkbook, type Cell, type Sheet } from './xlsx';

/** The Excel file has the same name as the HTML report, so the two are easy to match. */
export function excelFile(htmlFile: string): string {
  return htmlFile.replace(/\.html$/i, '.xlsx');
}

/** Writes the Excel file of a finished run. Everything in `run` is already redacted. */
export function saveExcel(run: RunResult, htmlFile: string): void {
  writeFileSync(excelFile(htmlFile), buildWorkbook(excelSheets(run, path.basename(htmlFile))));
}

export function excelSheets(run: RunResult, htmlName: string): Sheet[] {
  const sites = allPages(run);
  const checks = sites.flatMap((site) => site.assets.map((asset) => ({ site, asset })));
  return [
    {
      name: 'All Sites',
      columns: [
        { heading: 'Site name', width: 24 },
        { heading: 'Guide page URL', width: 60 },
        { heading: 'Site status', width: 16 },
        { heading: 'Images passed', width: 11 },
        { heading: 'Images failed', width: 11 },
        { heading: 'Images unverified', width: 12 },
        { heading: 'Images without URL', width: 12 },
        { heading: 'PDFs passed', width: 11 },
        { heading: 'PDFs failed', width: 11 },
        { heading: 'PDFs unverified', width: 12 },
        { heading: 'PDFs without URL', width: 12 },
        { heading: 'Topics visited', width: 11 },
        { heading: 'Also listed as', width: 50 },
        { heading: 'Other problems', width: 60 },
      ],
      rows: sites.map((site) => [
        siteName(site),
        linked(site.pageUrl),
        pageStatus(site),
        ...[false, true].flatMap((pdf) =>
          (['PASS', 'FAIL', 'UNVERIFIED', 'ERROR'] as const).map((status) => countOf(site, pdf, status)),
        ),
        site.traversal?.steps.length ?? 0,
        (site.alsoListedAs ?? []).join('\n'),
        siteNotes(site),
      ]),
    },
    ...ASSET_SECTIONS.map((section) => {
      const rows = checks.filter(({ asset }) => section.includes(asset)).map(assetRow);
      const none = checks.length === 0 ? `${section.none}, because nothing was checked` : section.none;
      return { name: section.sheet, columns: ASSET_COLUMNS, rows: rows.length === 0 ? [[none]] : rows };
    }),
    {
      name: 'Run Details',
      columns: [
        { heading: 'Detail', width: 24 },
        { heading: 'Value', width: 90 },
      ],
      rows: [
        ['Run result', isComplete(run) ? 'Complete' : `INCOMPLETE. ${incompleteReason(run)}`],
        ['HTML report', htmlName],
        ['Started', run.startedAt.toLocaleString()],
        ['Finished', run.finishedAt?.toLocaleString() ?? 'Not finished'],
      ],
    },
  ];
}

const ASSET_COLUMNS = [
  { heading: 'Site name', width: 24 },
  { heading: 'Guide page URL', width: 50 },
  { heading: 'Topic name', width: 32 },
  { heading: 'Topic URL', width: 50 },
  { heading: 'Asset URL', width: 60 },
  { heading: 'Asset type', width: 18 },
  { heading: 'URL validation status', width: 14 },
  { heading: 'Actual availability', width: 16 },
  { heading: 'HTTP status', width: 10 },
  { heading: 'Failure reason', width: 36 },
  { heading: 'Final status', width: 14 },
  { heading: 'Details', width: 60 },
];

function assetRow({ site, asset }: Check): Cell[] {
  return [
    siteName(site),
    linked(site.pageUrl),
    asset.topic?.heading ?? 'Not found on any visited topic',
    linked(asset.topic?.url ?? ''),
    linked(asset.url),
    asset.type,
    asset.urlCheck,
    asset.availability.result,
    asset.availability.httpStatus ?? 'None',
    failureReason(asset),
    asset.status,
    details(asset),
  ];
}

function linked(url: string): Cell {
  return isWebUrl(url) ? { text: url, link: url } : url;
}
