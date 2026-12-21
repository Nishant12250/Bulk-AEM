import type { AssetStatus } from './assetRules';
import { comparablePath, LANGUAGE_FOLDER } from './guideUrl';
import type { FoundAsset, PageResult } from './report';

/** When the same asset was checked more than once, the first of these results is kept. */
const KEEP_FIRST: AssetStatus[] = ['FAIL', 'ERROR', 'PASS', 'UNVERIFIED'];

/**
 * One entry per site, in the order of the list. A site is one guide in one language, so two
 * different topic addresses of the same guide are the same site.
 */
export function distinctSites(pages: PageResult[]): PageResult[] {
  const sites = new Map<string, PageResult[]>();
  for (const page of pages) {
    const key = siteKey(page.pageUrl);
    const known = sites.get(key);
    if (known === undefined) sites.set(key, [page]);
    else known.push(page);
  }
  return [...sites.values()].map(mergeSite);
}

/**
 * Removes repeats of an asset on the same topic. The same asset on another topic is kept.
 * Assets without a URL cannot be told apart, so repeats within one list are all kept.
 */
export function distinctAssets(...lists: FoundAsset[][]): FoundAsset[] {
  const found = new Map<string, FoundAsset>();
  for (const list of lists) {
    const withoutUrl = new Map<string, number>();
    for (const asset of list) {
      let key = JSON.stringify([asset.type, asset.url, topicKey(asset)]);
      if (asset.url === '') {
        key += JSON.stringify([asset.description, asset.issue]);
        const count = (withoutUrl.get(key) ?? 0) + 1;
        withoutUrl.set(key, count);
        key += count;
      }
      const known = found.get(key);
      if (known === undefined || KEEP_FIRST.indexOf(asset.status) < KEEP_FIRST.indexOf(known.status)) {
        found.set(key, asset);
      }
    }
  }
  return [...found.values()];
}

/** The guide's own name, or its folder in the address when the guide did not open. */
export function siteName(page: PageResult): string {
  const folder = URL.canParse(page.pageUrl) ? guideFolder(new URL(page.pageUrl)) : undefined;
  return page.guideName || folder?.split('/').at(-2) || page.traversal?.steps[0]?.heading || 'Unknown site';
}

/**
 * The address up to the language folder, for example /consumer/monitor/bl85t/en. The last match counts, because
 * a model name such as "ma" looks like a language. Two guides must never be combined by mistake.
 */
function guideFolder(url: URL): string | undefined {
  const folders = comparablePath(url).split('/').slice(0, -1);
  const language = folders.map((folder) => LANGUAGE_FOLDER.test(folder)).lastIndexOf(true);
  return language === -1 ? undefined : folders.slice(0, language + 1).join('/');
}

function siteKey(pageUrl: string): string {
  if (!URL.canParse(pageUrl)) return pageUrl;
  const url = new URL(pageUrl);
  return `${url.origin}${guideFolder(url) ?? comparablePath(url) + url.search}`;
}

function topicKey({ topic }: FoundAsset): string[] {
  if (topic === undefined) return [];
  const address = URL.canParse(topic.url) ? comparablePath(new URL(topic.url)) : topic.url;
  return [address, topic.heading];
}

/** Uses the most complete check for the topic coverage, and the assets of all of them. */
function mergeSite(pages: PageResult[]): PageResult {
  const score = (page: PageResult) =>
    (page.problem === undefined ? 1_000_000 : 0) +
    (page.traversal?.complete ? 100_000 : 0) +
    (page.traversal?.steps.length ?? 0);
  const [main, ...others] = [...pages].sort((a, b) => score(b) - score(a));
  if (main === undefined) throw new Error('A site needs at least one page');

  const assets = distinctAssets(main.assets, ...others.map((page) => page.assets));
  if (others.length === 0) return { ...main, assets };

  // A complete check already covers the topics that another one missed. An address that did not open is always reported.
  const complete = main.problem === undefined && main.traversal?.complete === true;
  const issues = others.flatMap((page) => [
    ...(complete ? [] : page.coverageIssues),
    ...(page.problem === undefined ? [] : [`Also listed as ${page.pageUrl}: ${page.problem.status}, ${page.problem.reason}`]),
  ]);
  return {
    ...main,
    assets,
    alsoListedAs: others.map((page) => page.pageUrl),
    coverageIssues: [...new Set([...main.coverageIssues, ...issues])],
  };
}
