import { ALLOWED_PREFIX, checkImage, checkPdf, type AssetStatus } from '../utils/assetRules';
import type { PageResult, TopicStep, Traversal } from '../utils/report';
import { AemPage, comparablePath } from './AemPage';
import { GuideTopics, TOPIC_CONTAINER, type TocEntry, type Topic } from './GuideTopics';

/** Where guide images are stored. Used only to notice images the scan missed, never to pass one. */
const GUIDE_IMAGE_FOLDER = '/content/dam/benq-aem-guides/';
const COOKIE_POPUP_WAIT_MS = 5_000;

/**
 * Checks every topic of a guide, from the open starting page to the last Next topic.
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
  let topic = await topics.first();
  if (topic === undefined) {
    traversal.stopReason = `The topic container ${TOPIC_CONTAINER} was not found on the starting page`;
    result.coverageIssues.push(`${traversal.stopReason}. Nothing else on the page was scanned instead`);
    return;
  }
  result.guideName = await topics.guideName();
  const contents = await topics.tableOfContents();

  while (topic !== undefined) {
    const number = traversal.steps.length + 1;
    const blocked = await topics.acceptCookies();
    const step: TopicStep =
      blocked === undefined
        ? await checkTopic(aemPage, topic, number, result)
        : { ...describe(topic, number), imageCount: 0, result: 'BLOCKED', blockedReason: blocked };
    traversal.steps.push(step);
    onTopic(step);
    if (blocked !== undefined) {
      traversal.stopReason = `"${topic.heading}" is blocked: ${blocked}`;
      break;
    }

    const next = await topics.next();
    topic = undefined;
    if (next.result === 'moved') topic = next.topic;
    else {
      traversal.complete = next.result === 'end';
      traversal.stopReason = next.reason;
    }
  }

  if (!traversal.complete) result.coverageIssues.push(`Topic walk is incomplete. ${traversal.stopReason}`);
  const scanned = traversal.steps.filter((step) => step.result !== 'BLOCKED');
  if (scanned.length > 0 && scanned.every((step) => step.imageCount === 0)) {
    result.coverageIssues.push('No guide-content images found');
  }
  if (scanned.length > 0 && !result.assets.some((asset) => asset.type === 'Download PDF')) {
    result.coverageIssues.push('Expected Download PDF option was not found');
    result.assets.push({
      type: 'Download PDF',
      url: '',
      status: 'ERROR',
      description: '',
      issue: 'Expected Download PDF option was not found on any visited topic',
    });
  }
  if (contents !== undefined) compareWithContents(contents, traversal, result);
}

async function checkTopic(
  aemPage: AemPage,
  topic: Topic,
  step: number,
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
  const checked = guideImages.map((image) => ({
    ...checkImage(image, aemPage.imageError(image.url)),
    topic: foundOn,
  }));
  result.assets.push(...checked);

  for (const image of images.filter((candidate) => candidate.sharedUi !== '')) {
    const url = image.url || image.pendingUrl;
    const known = result.excluded.find((item) => item.url === url && item.reason === image.sharedUi);
    if (known === undefined) result.excluded.push({ url, reason: image.sharedUi, count: 1 });
    else known.count++;
  }

  // The same Download PDF option is on every topic, so it is listed once per destination.
  for (const pdf of (await aemPage.collectPdfOptions(topic.url)).map(checkPdf)) {
    const known = result.assets.some((asset) => asset.type === 'Download PDF' && asset.url === pdf.url);
    if (!known) result.assets.push({ ...pdf, topic: foundOn });
  }

  // A guide image that was downloaded but not checked was missed by the scan or wrongly excluded.
  const missed = aemPage
    .unmatchedDownloads(guideImages)
    .filter((url) => url.startsWith(ALLOWED_PREFIX) || new URL(url).pathname.startsWith(GUIDE_IMAGE_FOLDER));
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
    ...describe(topic, step),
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

function describe(topic: Topic, step: number): Pick<TopicStep, 'step' | 'heading' | 'url' | 'reachedBy'> {
  return {
    step,
    heading: topic.heading,
    url: topic.url,
    reachedBy: step === 1 ? 'Start URL' : 'Next topic click confirmed',
  };
}

function compareWithContents(contents: TocEntry[], traversal: Traversal, result: PageResult): void {
  const path = (url: string) => comparablePath(new URL(url));
  const visited = new Set(traversal.steps.map((step) => path(step.url)));
  const listed = new Set(contents.map((entry) => path(entry.url)));
  const start = contents.findIndex((entry) => path(entry.url) === path(traversal.steps[0]?.url ?? ''));
  const notVisited = (entry: TocEntry) => !visited.has(path(entry.url));

  traversal.contents = {
    total: contents.length,
    // Next topic only goes forward, so these were never reachable from this starting URL.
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
