import type { Page } from '@playwright/test';
import { comparablePath, type AemPage } from './AemPage';

/** The centre container with the topic's heading, text and images. Images are scanned only inside it. */
export const TOPIC_CONTAINER = 'main#section-topic';
const TOPIC_HEADING = `${TOPIC_CONTAINER} #topic-title`;
const TOPIC_BODY = `${TOPIC_CONTAINER} .topic-renderer__content`;
/** The guide's own Next topic link, in the bar below the topic. */
const NEXT_TOPIC = '.prev-next-topic__next-topic a';
/** The first breadcrumb is the guide, for example "RE04". The product name is used if there is none. */
const GUIDE_NAMES = [`${TOPIC_CONTAINER} .cmp-breadcrumb__item`, '.cmp-search-hero__product-name'];
const TABLE_OF_CONTENTS = '#cmp-navigation-wrapper a.cmp-navigation__item-link';

const COOKIE_POPUP = '.cmp-cookie-popup--cookie-consent';
/** The popup's "Accept all" button. "Reject all" is .cmp-cookie-popup__button--only-required-cookies. */
const COOKIE_ACCEPT = `${COOKIE_POPUP} .cmp-cookie-popup__button--accept-cookies`;

const TOPIC_WAIT_MS = 60_000;

export interface Topic {
  heading: string;
  url: string;
  /** The topic's text and image sources, used to recognise it when the heading or URL does not change. */
  content: string;
}

export interface TocEntry {
  title: string;
  url: string;
}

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
  async first(): Promise<Topic | undefined> {
    const topic = await this.waitForTopic(() => true);
    if (topic !== undefined) this.visited.push(topic);
    return topic;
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

  /** The guide's table of contents, or undefined when it cannot be trusted for a comparison. */
  async tableOfContents(): Promise<TocEntry[] | undefined> {
    const entries = await this.page.locator(TABLE_OF_CONTENTS).evaluateAll((links) =>
      (links as HTMLAnchorElement[]).map((link) => ({
        title: (link.textContent ?? '').replace(/\s+/g, ' ').trim(),
        url: link.href,
      })),
    );
    const paths = new Set(entries.map((entry) => comparablePath(new URL(entry.url))));
    const start = this.visited[0];
    const reliable =
      entries.length > 1 &&
      paths.size === entries.length &&
      start !== undefined &&
      paths.has(comparablePath(new URL(start.url)));
    return reliable ? entries : undefined;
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
    console.log('  Cookie popup: Accept all clicked, popup closed.');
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
