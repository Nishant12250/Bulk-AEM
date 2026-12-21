import type { Page } from '@playwright/test';
import { readTopicBody } from './guideContent';
import { comparablePath, languageFolder } from '../utils/guideUrl';
import { AemPage, PageError } from './AemPage';

/** The centre container with the topic's heading, text and images. Images are scanned only inside it. */
export const TOPIC_CONTAINER = 'main#section-topic';
const TOPIC_HEADING = `${TOPIC_CONTAINER} #topic-title`;
const TOPIC_BODY = `${TOPIC_CONTAINER} .topic-renderer__content`;
/** The guide's own Next topic link, in the bar below the topic. */
const NEXT_TOPIC = '.prev-next-topic__next-topic a';
/** Every topic has this link, except the first one of the guide. */
const PREVIOUS_TOPIC = '.prev-next-topic__pre-topic a[href]';
/** The first breadcrumb is the guide, for example "RE04". The product name is used if there is none. */
const GUIDE_NAMES = [`${TOPIC_CONTAINER} .cmp-breadcrumb__item`, '.cmp-search-hero__product-name'];
const TABLE_OF_CONTENTS = '#cmp-navigation-wrapper a.cmp-navigation__item-link';

const COOKIE_POPUP = '.cmp-cookie-popup--cookie-consent';
/** The popup's "Accept all" button. "Reject all" is .cmp-cookie-popup__button--only-required-cookies. */
const COOKIE_ACCEPT = `${COOKIE_POPUP} .cmp-cookie-popup__button--accept-cookies`;

const TOPIC_WAIT_MS = 60_000;
/** A guide that starts with more labels than this is reported instead of guessed. */
const MAX_SECTION_LABELS = 3;

export interface Topic {
  heading: string;
  url: string;
  /** The topic's text and image sources, used to recognise it when the heading or URL does not change. */
  content: string;
}

export interface TocEntry {
  title: string;
  url: string;
  /** How many child topics the table of contents nests under it; undefined when that cannot be told. */
  children?: number;
}

/** The guide's first topic, or why it could not be verified and which entry was tried, if any. */
export type FirstTopicResult =
  | { confirmed: true; topic: Topic; opened: boolean; entry: TocEntry; contents: TocEntry[] }
  | { confirmed: false; reason: string; entry?: TocEntry };

export type NextResult =
  | { result: 'moved'; topic: Topic }
  | { result: 'end'; reason: string }
  | { result: 'stuck'; reason: string };

/** Moves through the topics of one guide, and proves each move by the topic's own content. */
export class GuideTopics {
  private readonly visited: Topic[] = [];

  constructor(
    private readonly page: Page,
    private readonly aemPage: AemPage,
  ) {}

  /** The topic on the open page, or undefined if the topic container cannot be found. */
  async current(): Promise<Topic | undefined> {
    return this.waitForTopic(() => true);
  }

  /** Starts the walk at the topic that is open now. */
  begin(topic: Topic): void {
    this.visited.splice(0, this.visited.length, topic);
  }

  /**
   * Opens the first topic in the table of contents, unless it is already open.
   * It is confirmed only when its page shows a topic that has no Previous topic link.
   */
  async openFirst(supplied: Topic, contents: TocEntry[] | undefined): Promise<FirstTopicResult> {
    if (contents === undefined) {
      return { confirmed: false, reason: 'the guide has no table of contents that lists the supplied page' };
    }
    const path = (url: string) => comparablePath(new URL(url));

    for (const [index, entry] of contents.slice(0, MAX_SECTION_LABELS + 1).entries()) {
      const alreadyOpen = path(entry.url) === path(supplied.url);
      let topic: Topic | undefined = supplied;
      if (!alreadyOpen || index > 0) {
        try {
          await this.aemPage.open(entry.url);
        } catch (error) {
          // Without a browser or a sign-in, no other page can be opened either.
          if (this.page.isClosed() || (error instanceof PageError && error.problem === 'SIGN-IN FAILED')) throw error;
          // A section label only leads to one of its own topics, which is listed after it.
          if (path(this.page.url()).startsWith(`${path(entry.url)}/`)) continue;
          const why = (error instanceof Error ? error.message : String(error)).split('\n')[0];
          return { confirmed: false, reason: `"${entry.title}" could not be opened: ${why}`, entry };
        }
        topic = await this.current();
      }
      // The page opened but shows no topic, so this entry is only a section label.
      if (topic === undefined) continue;

      // The bar with both links can be drawn slightly later than the topic.
      const bar = this.page.locator(`${PREVIOUS_TOPIC}, ${NEXT_TOPIC}`).filter({ visible: true });
      await bar.first().waitFor({ timeout: 3_000 }).catch(() => undefined);
      if ((await this.page.locator(PREVIOUS_TOPIC).filter({ visible: true }).count()) > 0) {
        const reason = `"${entry.title}" is first in the table of contents, but its page has a Previous topic link`;
        return { confirmed: false, reason, entry };
      }
      return { confirmed: true, topic, opened: !alreadyOpen || index > 0, entry, contents: contents.slice(index) };
    }
    return { confirmed: false, reason: 'the first entries in the table of contents do not open a topic' };
  }

  /** Clicks Next topic and confirms that a topic not seen before is open and ready. */
  async next(): Promise<NextResult> {
    const current = this.visited.at(-1);
    if (current === undefined) throw new Error('The first topic must be read before moving on');
    const stuck = (reason: string): NextResult => ({ result: 'stuck', reason: `After "${current.heading}": ${reason}` });

    const blocked = await this.acceptCookies();
    if (blocked !== undefined) return stuck(blocked);
    const link = this.page.locator(NEXT_TOPIC).filter({ visible: true });
    // The topic is already loaded; this only allows for a bar that is drawn slightly later.
    await link.first().waitFor({ timeout: 3_000 }).catch(() => undefined);
    const links = await link.count();
    if (links === 0) return { result: 'end', reason: `"${current.heading}" has no Next topic control` };
    if (links > 1) return stuck('more than one Next topic control was found');

    const disabled = await link.evaluate(
      (el) =>
        el.closest('[aria-disabled="true"], [disabled], .disabled') !== null || !el.hasAttribute('href'),
    );
    if (disabled) return { result: 'end', reason: `Next topic is disabled on "${current.heading}"` };

    this.aemPage.forgetDownloads();
    try {
      await link.click({ timeout: 15_000 });
    } catch {
      return stuck('Next topic could not be clicked, for example because something covers it');
    }

    // A new URL is not enough: the heading or the content itself must be different.
    const topic = await this.waitForTopic(
      (seen) => seen.heading !== current.heading || seen.content !== current.content,
    );
    if (topic === undefined) return stuck(await this.whyNotMoved(current));

    const earlier = this.visited.findIndex((seen) => isSameTopic(seen, topic, current));
    if (earlier !== -1) {
      return stuck(`Next topic went back to an earlier topic, step ${earlier + 1} "${topic.heading}"`);
    }
    this.visited.push(topic);
    return { result: 'moved', topic };
  }

  /** The guide's short name, or undefined if the page does not show one. */
  async guideName(): Promise<string | undefined> {
    for (const selector of GUIDE_NAMES) {
      const [name = ''] = await this.page.locator(selector).allTextContents();
      if (name.trim() !== '') return name.replace(/\s+/g, ' ').trim();
    }
    return undefined;
  }

  /**
   * The topics in the guide's table of contents, in order, or undefined when the open topic is not listed.
   * Labels without a link, and links to another guide or language, are left out.
   */
  async tableOfContents(open: Topic): Promise<TocEntry[] | undefined> {
    const links = await this.page.locator(TABLE_OF_CONTENTS).evaluateAll((elements) =>
      (elements as HTMLAnchorElement[])
        .filter((link) => !/^(#|$)/.test((link.getAttribute('href') ?? '').trim()))
        .map((link) => {
          const title = (link.textContent ?? '').replace(/\s+/g, ' ').trim();
          // AEM marks each entry with its level. Without that, nesting cannot be trusted.
          const item = link.closest('li');
          if (item === null || !/(^|\s)cmp-navigation__item--level-\d/.test(item.className)) {
            return { title, url: link.href };
          }
          const children = item.querySelectorAll(':scope > ul li, :scope > ol li').length;
          // An expand arrow without nested entries means they are loaded later.
          const arrow = item.querySelector(':scope > .cmp-navigation__item-container .cmp-navigation__item-arrow-icon');
          return children === 0 && arrow !== null ? { title, url: link.href } : { title, url: link.href, children };
        }),
    );
    const page = new URL(open.url);
    const folder = languageFolder(page);
    if (folder === undefined) return undefined;

    const entries = new Map<string, TocEntry>();
    for (const link of links) {
      if (!URL.canParse(link.url)) continue;
      const url = new URL(link.url);
      const path = comparablePath(url);
      if (url.origin === page.origin && path.startsWith(folder) && !entries.has(path)) entries.set(path, link);
    }
    return entries.has(comparablePath(page)) ? [...entries.values()] : undefined;
  }

  /**
   * True when the open topic has a visible heading and nothing else. Shared UI is ignored.
   * Whether it has child topics is not part of this check.
   */
  async isHeadingOnly(): Promise<boolean> {
    const container = this.page.locator(TOPIC_CONTAINER);
    if ((await container.count()) !== 1) return false;
    // readTopicBody is sent to the page as it is, so it must not call other functions of this project.
    const body = await container.evaluate(readTopicBody, { heading: TOPIC_HEADING, body: TOPIC_BODY });
    return body.headingVisible && body.content === '';
  }

  /**
   * Accepts the cookie popup if it is open, because it blocks every control on the page.
   * Returns why the page is still blocked, or undefined when there is no popup left.
   */
  async acceptCookies(appearWaitMs = 0): Promise<string | undefined> {
    const popup = this.page.locator(COOKIE_POPUP).filter({ visible: true });
    if (appearWaitMs > 0) await popup.first().waitFor({ timeout: appearWaitMs }).catch(() => undefined);
    if ((await popup.count()) === 0) return undefined;

    const accept = this.page.locator(COOKIE_ACCEPT).filter({ visible: true });
    if ((await accept.count()) === 0) return 'the cookie popup is open, but it has no Accept all button';
    try {
      await accept.first().click({ timeout: 10_000 });
    } catch {
      return 'the Accept all button of the cookie popup could not be clicked';
    }
    try {
      await popup.first().waitFor({ state: 'hidden', timeout: 10_000 });
    } catch {
      return 'the cookie popup stayed open after Accept all was clicked';
    }
    this.aemPage.log('Cookie popup: Accept all clicked, popup closed.');
    return undefined;
  }

  /** Waits until an accepted topic is fully loaded and has stopped changing. */
  private async waitForTopic(accept: (topic: Topic) => boolean): Promise<Topic | undefined> {
    const deadline = Date.now() + TOPIC_WAIT_MS;
    let previous: Topic | undefined;
    while (Date.now() < deadline) {
      const topic = await this.readTopic();
      const stable =
        topic !== undefined &&
        previous !== undefined &&
        topic.url === previous.url &&
        topic.heading === previous.heading &&
        topic.content === previous.content;
      if (stable && accept(topic)) {
        return (await this.aemPage.openPageProblem(topic.url)) === undefined ? topic : undefined;
      }
      previous = topic;
      await this.page.waitForTimeout(500);
    }
    return undefined;
  }

  /** The topic shown now, or undefined while the page is loading or has no topic container. */
  private async readTopic(): Promise<Topic | undefined> {
    const topic = await this.page
      .evaluate(
        ({ container, heading, body }) => {
          const containers = document.querySelectorAll(container);
          if (document.readyState !== 'complete' || containers.length !== 1) return undefined;
          const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
          const title = clean(document.querySelector(heading)?.textContent);
          if (title === '' || !containers[0]?.checkVisibility()) return undefined;
          const area = document.querySelector(body) ?? containers[0];
          const images = [...area.querySelectorAll('img')].map((img) => img.getAttribute('src') ?? '');
          return { heading: title, url: location.href, content: [clean(area.textContent), ...images].join('\n') };
        },
        { container: TOPIC_CONTAINER, heading: TOPIC_HEADING, body: TOPIC_BODY },
      )
      // The page is replaced during navigation; the next attempt reads the new one.
      .catch(() => undefined);
    if (topic === undefined && this.page.isClosed()) throw new Error('The test browser window was closed');
    return topic;
  }

  private async whyNotMoved(current: Topic): Promise<string> {
    const problem = await this.aemPage.openPageProblem(current.url);
    if (problem !== undefined) return `the next page could not be opened: ${problem}`;
    const seconds = TOPIC_WAIT_MS / 1_000;
    const topic = await this.readTopic();
    if (topic === undefined) return `the next topic was not ready within ${seconds} seconds (container ${TOPIC_CONTAINER})`;
    return topic.heading === current.heading && topic.content === current.content
      ? `the same topic was still open ${seconds} seconds after clicking Next topic`
      : `the next topic kept changing for ${seconds} seconds`;
  }
}

/**
 * Guides with one URL per topic are compared by URL, because a topic may be reused
 * on two pages. If the URL did not change, the heading and content are compared.
 */
function isSameTopic(seen: Topic, topic: Topic, current: Topic): boolean {
  const path = (value: Topic) => comparablePath(new URL(value.url));
  if (path(seen) !== path(topic)) return false;
  if (path(topic) !== path(current)) return true;
  return seen.heading === topic.heading && seen.content === topic.content;
}
