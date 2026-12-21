import {
  ALLOWED_PREFIX,
  checkImage,
  checkPdf,
  withoutUrl,
  type AssetResult,
  type AssetStatus,
  type ImageInfo,
} from '../utils/assetRules';
import { comparablePath } from '../utils/guideUrl';
import type { PageResult, TopicStep, Traversal } from '../utils/report';
import type { AemPage } from './AemPage';
import { GuideTopics, TOPIC_CONTAINER, type TocEntry, type Topic } from './GuideTopics';

/** Where guide images are stored. Used only to notice images the scan missed, never to pass one. */
const GUIDE_IMAGE_FOLDER = '/content/dam/benq-aem-guides/';
const COOKIE_POPUP_WAIT_MS = 5_000;
/** How many images are checked at the same time. Only broken or slow ones need a request. */
const IMAGES_AT_ONCE = 4;
const SHARED_UI_IMAGE_PATHS = new Set([
  '/is/content/benqstage/Education-1',
  '/is/image/benqstage/BenQ-1',
  '/is/content/benqstage/Facebook-2',
  '/is/content/benqstage/Youtube',
  '/is/content/benqstage/Linkedin',
  '/is/content/benqstage/X',
  '/is/content/benqstage/Pinstrist',
]);

/**
 * Checks every topic of a guide, from its first topic to the last Next topic.
 * The open page can be any topic of the guide. If the first topic cannot be verified,
 * the topics from the open page onwards are still checked, but the result is incomplete.
 * Results are added to `result` as they are found, and `onTopic` is called after each topic.
 */
export async function checkGuide(
  aemPage: AemPage,
  topics: GuideTopics,
  result: PageResult,
  onTopic: (step: TopicStep) => void,
): Promise<void> {
  const traversal: Traversal = { container: TOPIC_CONTAINER, complete: false, steps: [] };
  result.traversal = traversal;

  // The popup is drawn shortly after the page. Any problem with it is reported on the first topic below.
  await topics.acceptCookies(COOKIE_POPUP_WAIT_MS);
  const supplied = await topics.current();
  if (supplied === undefined) {
    const reason = `the topic container ${TOPIC_CONTAINER} was not found on the supplied page`;
    traversal.firstTopic = { confirmed: false, reason };
    traversal.stopReason = `First topic could not be verified: ${reason}`;
    result.coverageIssues.push(`${traversal.stopReason}. Nothing else on the page was scanned instead`);
    return;
  }
  const listed = await topics.tableOfContents(supplied);
  const first = await topics.openFirst(supplied, listed);
  let contents = listed;
  let topic: Topic | undefined;
  let reachedBy: TopicStep['reachedBy'] = 'Supplied URL';
  if (first.confirmed) {
    topic = first.topic;
    contents = first.contents;
    if (first.opened) reachedBy = 'Opened from the table of contents';
    traversal.firstTopic = { confirmed: true, title: topic.heading, url: topic.url };
  } else {
    traversal.firstTopic = {
      confirmed: false,
      reason: first.reason,
      ...(first.entry && { title: first.entry.title, url: first.entry.url }),
    };
    result.coverageIssues.push(`First topic could not be verified: ${first.reason}`);
    reachedBy = 'Supplied URL, not verified as the first topic';
    await aemPage.open(result.pageUrl);
    topic = await topics.current();
    if (topic === undefined) throw new Error('The supplied page could not be opened again');
  }
  topics.begin(topic);
  result.guideName = await topics.guideName();

  let reachedEnd = false;
  while (topic !== undefined) {
    const number = traversal.steps.length + 1;
    const blocked = await topics.acceptCookies();
    const step: TopicStep =
      blocked === undefined
        ? await checkTopic(aemPage, topic, number, reachedBy, result)
        : { ...describe(topic, number, reachedBy), imageCount: 0, result: 'BLOCKED', blockedReason: blocked };
    if (blocked === undefined && step.imageCount === 0) await noteHeadingOnly(topics, topic, contents, result);
    traversal.steps.push(step);
    onTopic(step);
    if (blocked !== undefined) {
      traversal.stopReason = `"${topic.heading}" is blocked: ${blocked}`;
      break;
    }

    const next = await topics.next();
    topic = undefined;
    if (next.result === 'moved') {
      topic = next.topic;
      reachedBy = 'Next topic click confirmed';
    } else {
      reachedEnd = next.result === 'end';
      traversal.complete = reachedEnd && first.confirmed;
      traversal.stopReason = next.reason;
    }
  }

  if (!reachedEnd) result.coverageIssues.push(`Topic walk is incomplete. ${traversal.stopReason}`);
  const scanned = traversal.steps.filter((step) => step.result !== 'BLOCKED');
  if (scanned.length > 0 && scanned.every((step) => step.imageCount === 0)) {
    result.coverageIssues.push('No guide-content images found');
  }
  if (scanned.length > 0 && !result.assets.some((asset) => asset.type === 'Download PDF')) {
    result.coverageIssues.push('Expected Download PDF option was not found');
    const missing = { type: 'Download PDF' as const, url: '', description: '' };
    result.assets.push(withoutUrl(missing, 'Expected Download PDF option was not found on any visited topic'));
  }
  if (contents !== undefined) compareWithContents(contents, traversal, result);
}

/**
 * Lists a topic that shows only its heading. This is information only: it changes no status or count.
 * It is listed only when the table of contents confirms that it has no child topics.
 */
async function noteHeadingOnly(
  topics: GuideTopics,
  topic: Topic,
  contents: TocEntry[] | undefined,
  result: PageResult,
): Promise<void> {
  if (!(await topics.isHeadingOnly())) return;
  const path = (url: string) => comparablePath(new URL(url));
  const entry = contents?.find((item) => path(item.url) === path(topic.url));
  const found = { title: topic.heading, url: topic.url };
  if (entry?.children === 0) result.headingOnly.push(found);
  else if (entry === undefined || entry.children === undefined) result.headingOnlyUnconfirmed.push(found);
}

async function checkTopic(
  aemPage: AemPage,
  topic: Topic,
  step: number,
  reachedBy: TopicStep['reachedBy'],
  result: PageResult,
): Promise<TopicStep> {
  const foundOn = { heading: topic.heading, url: topic.url };
  const issues: string[] = [];

  if (!(await aemPage.scrollThrough())) issues.push('the page kept growing, so its end was never reached');
  await aemPage.loadHiddenImages(TOPIC_CONTAINER);
  await aemPage.waitForImages(TOPIC_CONTAINER);

  const images = await aemPage.collectImages(TOPIC_CONTAINER);
  // Shared UI is removed first, so no rule is ever applied to it.
  const guideImages = images.filter((image) => image.sharedUi === '');
  const checked = (await checkImages(aemPage, guideImages)).map((asset) => ({ ...asset, topic: foundOn }));
  result.assets.push(...checked);

  for (const image of images.filter((candidate) => candidate.sharedUi !== '')) {
    const url = image.url || image.pendingUrl;
    const known = result.excluded.find((item) => item.url === url && item.reason === image.sharedUi);
    if (known === undefined) result.excluded.push({ url, reason: image.sharedUi, count: 1 });
    else known.count++;
  }

  // The same Download PDF option is on every topic, so it is listed once per destination.
  // Each PDF is opened once, and only when its URL passes the rule.
  for (const option of await aemPage.collectPdfOptions(topic.url)) {
    const known = result.assets.some((asset) => asset.type === 'Download PDF' && asset.url === option.url);
    if (known) continue;
    const pdf = checkPdf(option, await aemPage.pdfAvailability(option.url));
    result.assets.push({ ...pdf, topic: foundOn });
  }

  // A guide image that was downloaded but not checked was missed by the scan or wrongly excluded.
  const missed = aemPage.unmatchedDownloads(guideImages).filter((value) => {
    const url = new URL(value);
    const isSharedUi =
      url.origin === new URL(ALLOWED_PREFIX).origin &&
      SHARED_UI_IMAGE_PATHS.has(url.pathname);

    return !isSharedUi && (
      value.startsWith(ALLOWED_PREFIX) ||
      url.pathname.startsWith(GUIDE_IMAGE_FOLDER)
    );
  });
  if (missed.length > 0) {
    issues.push(`${missed.length} guide image(s) were downloaded but not checked: ${missed.join(' , ')}`);
  }
  const unchecked = await aemPage.uncheckedContent(TOPIC_CONTAINER);
  if (unchecked > 0) {
    issues.push(`${unchecked} embedded frame(s), object(s), video poster(s) or SVG image(s) could not be checked`);
  }
  result.coverageIssues.push(...issues.map((issue) => `Topic ${step}. ${topic.heading}: ${issue}`));

  const has = (status: AssetStatus) => checked.some((image) => image.status === status);
  return {
    ...describe(topic, step, reachedBy),
    imageCount: guideImages.length,
    result: has('FAIL')
      ? 'FAIL'
      : has('ERROR')
        ? 'ERROR'
        : issues.length > 0 || has('UNVERIFIED')
          ? 'UNVERIFIED'
          : checked.length === 0
            ? 'NO IMAGES'
            : 'PASS',
  };
}

/** Keeps the order of the page. A broken image never stops the check of the others. */
async function checkImages(aemPage: AemPage, images: ImageInfo[]): Promise<AssetResult[]> {
  const results: AssetResult[] = [];
  for (let start = 0; start < images.length; start += IMAGES_AT_ONCE) {
    const group = images.slice(start, start + IMAGES_AT_ONCE);
    results.push(
      ...(await Promise.all(group.map(async (image) => checkImage(image, await aemPage.imageAvailability(image))))),
    );
  }
  return results;
}

function describe(
  topic: Topic,
  step: number,
  reachedBy: TopicStep['reachedBy'],
): Pick<TopicStep, 'step' | 'heading' | 'url' | 'reachedBy'> {
  return { step, heading: topic.heading, url: topic.url, reachedBy };
}

function compareWithContents(contents: TocEntry[], traversal: Traversal, result: PageResult): void {
  const path = (url: string) => comparablePath(new URL(url));
  const visited = new Set(traversal.steps.map((step) => path(step.url)));
  const listed = new Set(contents.map((entry) => path(entry.url)));
  const start = contents.findIndex((entry) => path(entry.url) === path(traversal.steps[0]?.url ?? ''));
  const notVisited = (entry: TocEntry) => !visited.has(path(entry.url));

  traversal.contents = {
    total: contents.length,
    // Next topic only goes forward. This is empty when the walk began at the confirmed first topic.
    beforeStart: contents.slice(0, start).filter(notVisited),
    missed: contents.slice(start).filter(notVisited),
    notListed: traversal.steps
      .filter((step) => !listed.has(path(step.url)))
      .map((step) => ({ title: step.heading, url: step.url })),
  };
  const { missed, beforeStart } = traversal.contents;
  if (missed.length > 0) {
    result.coverageIssues.push(`${missed.length} topic(s) in the table of contents were not visited`);
  }
  if (beforeStart.length > 0) {
    result.coverageIssues.push(`${beforeStart.length} topic(s) come before the starting URL and were not visited`);
  }
}
