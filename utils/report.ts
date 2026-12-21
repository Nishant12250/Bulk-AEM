import type { AssetResult, AssetStatus } from './assetRules';
import { redactText, redactUrl } from './redact';
import { distinctAssets, distinctSites } from './sites';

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
  reachedBy:
    | 'Supplied URL'
    | 'Supplied URL, not verified as the first topic'
    | 'Opened from the table of contents'
    | 'Next topic click confirmed';
  imageCount: number;
  result: 'PASS' | 'FAIL' | 'ERROR' | 'UNVERIFIED' | 'NO IMAGES' | 'BLOCKED';
  /** Why the topic could not be scanned. This is not an asset failure. */
  blockedReason?: string;
}

interface TopicLink {
  title: string;
  url: string;
}

/** Proof of which topics of one guide were checked. */
export interface Traversal {
  /** The locator of the only area that was scanned for images. */
  container: string;
  /** The guide's first topic. When it is not confirmed, title and url name the entry that was tried. */
  firstTopic?: { confirmed: boolean; title?: string; url?: string; reason?: string };
  /** True only when the first topic was confirmed and the last one had no further Next topic. */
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
  /** Other addresses of the same site in urls.txt. Their results are combined into this one. */
  alsoListedAs?: string[];
  /** The guide's own short name, for example "RE04". */
  guideName?: string | undefined;
  /** Set when the page itself could not be checked. */
  problem?: { status: 'SIGN-IN FAILED' | 'LOAD FAILED' | 'NOT CHECKED'; reason: string };
  assets: FoundAsset[];
  traversal?: Traversal;
  /** Reasons the check of this page is not complete. */
  coverageIssues: string[];
  /** Topics with only a heading and no child topics. Information only, never a failure. */
  headingOnly: TopicLink[];
  /** Topics with only a heading, not listed because the table of contents could not confirm they have no children. */
  headingOnlyUnconfirmed: TopicLink[];
  /** Images left out because they are shared page UI, listed so this can be reviewed. */
  excluded: { url: string; reason: string; count: number }[];
}

export interface RunResult {
  startedAt: Date;
  finishedAt?: Date;
  /** Why the run stopped early, if it did. */
  stopReason?: string;
  pageUrls: string[];
  /** In the order of pageUrls. Undefined for a guide without any result yet. */
  pages: (PageResult | undefined)[];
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

/** Every site in the list once, including the ones the run did not reach. */
export function allPages(run: RunResult): PageResult[] {
  // Workers finish in any order, so a guide without a result can be anywhere in the list.
  const pages = run.pageUrls.map(
    (pageUrl, index) =>
      run.pages[index] ?? {
        ...emptyPage(pageUrl),
        problem: { status: 'NOT CHECKED' as const, reason: 'The run ended, or was saved, before this guide was checked' },
      },
  );
  return distinctSites(pages);
}

/** The guide itself was never judged, unlike one that failed to load. */
function wasNotChecked(page: PageResult): boolean {
  return page.problem?.status === 'NOT CHECKED' || page.problem?.status === 'SIGN-IN FAILED';
}

export function isComplete(run: RunResult): boolean {
  return (
    run.finishedAt !== undefined &&
    run.stopReason === undefined &&
    allPages(run).every((page) => !wasNotChecked(page) && page.traversal?.complete !== false)
  );
}

/** Why the run is incomplete, including where a topic walk stopped. */
export function incompleteReason(run: RunResult): string {
  if (run.stopReason !== undefined) return run.stopReason;
  const pages = allPages(run);
  const notChecked = pages.filter(wasNotChecked).length;
  if (run.finishedAt === undefined) return 'The run was interrupted, or is still in progress.';
  if (notChecked > 0) return `${notChecked} of ${pages.length} guide(s) were not checked, or not to the end. The reasons are listed in the Summary.`;
  const stopped = pages.find((page) => page.traversal?.complete === false && page.traversal.stopReason !== undefined);
  if (stopped?.traversal?.firstTopic?.confirmed === false) {
    return `First topic could not be verified for ${stopped.pageUrl}.`;
  }
  if (stopped !== undefined) return `The topic walk stopped early. ${stopped.traversal?.stopReason}.`;
  return 'The run was interrupted, or is still in progress.';
}

export function emptyPage(pageUrl: string): PageResult {
  return { pageUrl, assets: [], coverageIssues: [], excluded: [], headingOnly: [], headingOnlyUnconfirmed: [] };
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
      availability: {
        ...asset.availability,
        finalUrl: redactUrl(asset.availability.finalUrl),
        reason: redactText(asset.availability.reason),
      },
      ...(asset.topic && { topic: { ...asset.topic, url: redactUrl(asset.topic.url) } }),
    })),
    coverageIssues: page.coverageIssues.map(redactText),
    headingOnly: redactLinks(page.headingOnly),
    headingOnlyUnconfirmed: redactLinks(page.headingOnlyUnconfirmed),
    excluded: page.excluded.map((item) => ({ ...item, url: redactUrl(item.url) })),
    ...(page.traversal && { traversal: redactTraversal(page.traversal) }),
  };
}

function redactLinks(items: TopicLink[]): TopicLink[] {
  return items.map((item) => ({ ...item, url: redactUrl(item.url) }));
}

function redactTraversal(traversal: Traversal): Traversal {
  const links = (items: TopicLink[]) => items.map((item) => ({ ...item, url: redactUrl(item.url) }));
  const { contents, firstTopic } = traversal;
  return {
    ...traversal,
    steps: traversal.steps.map((step) => ({ ...step, url: redactUrl(step.url) })),
    ...(firstTopic && {
      firstTopic: {
        ...firstTopic,
        ...(firstTopic.url !== undefined && { url: redactUrl(firstTopic.url) }),
        ...(firstTopic.reason !== undefined && { reason: redactText(firstTopic.reason) }),
      },
    }),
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
  else lines.push(`      Assets: ${assetSummary([{ ...page, assets: distinctAssets(page.assets) }])}`);
  if (page.traversal !== undefined) {
    const { firstTopic } = page.traversal;
    if (firstTopic?.confirmed) lines.push(`      First topic: ${firstTopic.title} (confirmed)`);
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
      `  Sites:  ${pageSummary(pages)}`,
      `  Assets: ${assetSummary(pages)}`,
    ].join('\n'),
  );
}

/** True when a URL can be used as a link or preview in the report. */
export function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}
