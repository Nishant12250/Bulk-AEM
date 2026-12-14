import type { AssetResult, AssetStatus } from './assetRules';
import { redactText, redactUrl } from './redact';

export type PageStatus =
  | 'PASS'
  | 'FAIL'
  | 'ERROR'
  | 'UNVERIFIED'
  | 'SIGN-IN FAILED'
  | 'LOAD FAILED'
  | 'NOT CHECKED';

export interface TopicStep {
  step: number;
  heading: string;
  url: string;
  reachedBy: 'Start URL' | 'Next topic click confirmed';
  imageCount: number;
  result: 'PASS' | 'FAIL' | 'ERROR' | 'UNVERIFIED' | 'NO IMAGES' | 'BLOCKED';
  /** Why the topic could not be scanned. This is not an asset failure. */
  blockedReason?: string;
}

interface TopicLink {
  title: string;
  url: string;
}

/** Proof of which topics were checked, starting from one URL. */
export interface Traversal {
  /** The locator of the only area that was scanned for images. */
  container: string;
  /** True only when the guide itself had no further Next topic. */
  complete: boolean;
  stopReason?: string;
  steps: TopicStep[];
  /** Comparison with the guide's table of contents, when it is reliable. */
  contents?: { total: number; missed: TopicLink[]; beforeStart: TopicLink[]; notListed: TopicLink[] };
}

/** A checked asset and the topic page it was found on. A missing PDF option has no topic. */
export type FoundAsset = AssetResult & { topic?: { heading: string; url: string } };

/** The result for one starting URL and every topic reached from it. */
export interface PageResult {
  pageUrl: string;
  /** The guide's own short name, for example "RE04". */
  guideName?: string | undefined;
  /** Set when the page itself could not be checked. */
  problem?: { status: 'SIGN-IN FAILED' | 'LOAD FAILED' | 'NOT CHECKED'; reason: string };
  assets: FoundAsset[];
  traversal?: Traversal;
  /** Reasons the check of this page is not complete. */
  coverageIssues: string[];
  /** Images left out because they are shared page UI, listed so this can be reviewed. */
  excluded: { url: string; reason: string; count: number }[];
}

export interface RunResult {
  startedAt: Date;
  finishedAt?: Date;
  /** Why the run stopped early, if it did. */
  stopReason?: string;
  pageUrls: string[];
  pages: PageResult[];
}

export const PAGE_STATUSES: PageStatus[] = [
  'PASS',
  'FAIL',
  'ERROR',
  'UNVERIFIED',
  'SIGN-IN FAILED',
  'LOAD FAILED',
  'NOT CHECKED',
];

export function countAssets(pages: PageResult[], status: AssetStatus): number {
  return pages.flatMap((page) => page.assets).filter((asset) => asset.status === status).length;
}

/** A page passes only when it loaded, was fully covered, and every asset passed. */
export function pageStatus(page: PageResult): PageStatus {
  if (page.problem !== undefined) return page.problem.status;
  if (countAssets([page], 'FAIL') > 0) return 'FAIL';
  if (countAssets([page], 'ERROR') > 0) return 'ERROR';
  const allPassed = page.assets.length > 0 && page.assets.every((asset) => asset.status === 'PASS');
  return allPassed && page.coverageIssues.length === 0 ? 'PASS' : 'UNVERIFIED';
}

/** Every page in the list, including the ones the run did not reach. */
export function allPages(run: RunResult): PageResult[] {
  const waiting = run.pageUrls.slice(run.pages.length).map((pageUrl) => ({
    ...emptyPage(pageUrl),
    problem: { status: 'NOT CHECKED' as const, reason: 'The run ended before this page was checked' },
  }));
  return [...run.pages, ...waiting];
}

export function isComplete(run: RunResult): boolean {
  return (
    run.finishedAt !== undefined &&
    run.stopReason === undefined &&
    run.pages.length === run.pageUrls.length &&
    run.pages.every((page) => page.traversal?.complete !== false)
  );
}

/** Why the run is incomplete, including where a topic walk stopped. */
export function incompleteReason(run: RunResult): string {
  if (run.stopReason !== undefined) return run.stopReason;
  const stopped = run.pages.find((page) => page.traversal?.complete === false && page.traversal.stopReason !== undefined);
  if (stopped !== undefined) return `The topic walk stopped early. ${stopped.traversal?.stopReason}.`;
  return 'The run was interrupted, or is still in progress.';
}

export function emptyPage(pageUrl: string): PageResult {
  return { pageUrl, assets: [], coverageIssues: [], excluded: [] };
}

/** Removes sensitive URL values before anything is stored, printed or written. */
export function redactPage(page: PageResult): PageResult {
  return {
    ...page,
    pageUrl: redactUrl(page.pageUrl),
    ...(page.problem && { problem: { ...page.problem, reason: redactText(page.problem.reason) } }),
    assets: page.assets.map((asset) => ({
      ...asset,
      url: redactUrl(asset.url),
      description: redactText(asset.description),
      issue: redactText(asset.issue),
      ...(asset.topic && { topic: { ...asset.topic, url: redactUrl(asset.topic.url) } }),
    })),
    coverageIssues: page.coverageIssues.map(redactText),
    excluded: page.excluded.map((item) => ({ ...item, url: redactUrl(item.url) })),
    ...(page.traversal && { traversal: redactTraversal(page.traversal) }),
  };
}

function redactTraversal(traversal: Traversal): Traversal {
  const links = (items: TopicLink[]) => items.map((item) => ({ ...item, url: redactUrl(item.url) }));
  const { contents } = traversal;
  return {
    ...traversal,
    steps: traversal.steps.map((step) => ({ ...step, url: redactUrl(step.url) })),
    ...(traversal.stopReason !== undefined && { stopReason: redactText(traversal.stopReason) }),
    ...(contents && {
      contents: {
        total: contents.total,
        missed: links(contents.missed),
        beforeStart: links(contents.beforeStart),
        notListed: links(contents.notListed),
      },
    }),
  };
}

export function assetSummary(pages: PageResult[]): string {
  const count = (status: AssetStatus) => countAssets(pages, status);
  return (
    `${count('PASS')} passed, ${count('FAIL')} failed, ` +
    `${count('ERROR')} with a missing or unresolved URL, ${count('UNVERIFIED')} unverified`
  );
}

export function pageSummary(pages: PageResult[]): string {
  return PAGE_STATUSES.map((status) => ({
    status,
    count: pages.filter((page) => pageStatus(page) === status).length,
  }))
    .filter(({ status, count }) => count > 0 || status === 'PASS' || status === 'FAIL')
    .map(({ status, count }) => `${count} ${status.toLowerCase()}`)
    .join(', ');
}

export function printPage(page: PageResult, position: number, total: number): void {
  const lines = [`[${position}/${total}] ${pageStatus(page)}  ${page.pageUrl}`];
  if (page.problem !== undefined) lines.push(`      ${page.problem.reason}`);
  else lines.push(`      Assets: ${assetSummary([page])}`);
  if (page.traversal !== undefined) {
    lines.push(`      Topics: ${page.traversal.steps.length} visited. Stopped: ${page.traversal.stopReason ?? 'run ended early'}`);
  }
  for (const issue of page.coverageIssues) lines.push(`      Coverage issue: ${issue}`);
  console.log(lines.join('\n'));
}

export function printTotals(run: RunResult): void {
  const pages = allPages(run);
  console.log(
    [
      '',
      `TOTALS${isComplete(run) ? '' : ' (INCOMPLETE RUN)'}`,
      `  Pages:  ${pageSummary(pages)}`,
      `  Assets: ${assetSummary(pages)}`,
    ].join('\n'),
  );
}

/** True when a URL can be used as a link or preview in the report. */
export function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}
