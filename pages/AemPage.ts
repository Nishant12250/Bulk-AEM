import type { Frame, Page, Request } from '@playwright/test';
import { isAllowedUrl, notChecked, type ImageInfo, type PdfInfo } from '../utils/assetRules';
import type { Availability } from '../utils/availability';
import { comparablePath } from '../utils/guideUrl';
import type { LoginGate } from '../utils/loginGate';
import type { LoginSettings } from '../utils/loginSettings';
import { LOGIN_PATH, logIn } from './AemLogin';
import { AssetProbe, type AssetLimits } from './AssetProbe';
import { readImages } from './guideContent';

const SIGN_IN_LIMIT_MS = 10 * 60_000;
const IMAGE_WAIT_MS = 15_000;
const MAX_SCROLL_STEPS = 300;
/** How often a page is opened again when another navigation of the same tab interrupted it. */
const MAX_INTERRUPTIONS = 2;

export type PageProblem = 'SIGN-IN FAILED' | 'LOAD FAILED';

/** The page itself could not be checked. This is not an asset failure. */
export class PageError extends Error {
  constructor(
    readonly problem: PageProblem,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Read-only access to one browser tab. On guide pages it only navigates, scrolls
 * and reads; GuideTopics clicks the guide's own Next topic link. The only form it
 * ever fills is the AEM login form, through logIn().
 */
export class AemPage {
  private lastStatus = 0;
  /** The latest HTTP status of each image the browser requested. */
  private readonly imageStatuses = new Map<string, number>();
  private readonly probe: AssetProbe;
  /** Images downloaded at any time in this browser session; later pages may reuse them from the cache. */
  private readonly loadedImages = new Set<string>();
  private readonly downloadedOnPage = new Set<string>();

  /** Automatic login is tried once per page. LoginGate makes sure a wrong password is sent once per run. */
  private autoLoginTried = false;

  constructor(
    private readonly page: Page,
    private readonly login: LoginSettings,
    private readonly loginGate: LoginGate,
    /** Names the guide in the terminal, because several workers print at the same time. */
    private readonly label: string,
    assetLimits: Partial<AssetLimits> = {},
  ) {
    this.probe = new AssetProbe(page, (url) => this.imageStatuses.get(withoutHash(url)), assetLimits);

    // Remember the HTTP status of the latest main page, including pages
    // the user opens while signing in.
    page.on('response', (response) => {
      const request = response.request();
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
        this.lastStatus = response.status();
      }
      if (request.resourceType() === 'image') {
        // The page refers to the first address, even if the server redirected it.
        for (let step: Request | null = request; step !== null; step = step.redirectedFrom()) {
          this.imageStatuses.set(step.url(), response.status());
        }
      }
    });
    page.on('requestfinished', async (request) => {
      if (request.resourceType() !== 'image') return;
      const response = await request.response().catch(() => null);
      // A redirect, or a login page sent instead of the image, is not a loaded image.
      const isImage = /^image\//i.test(response?.headers()['content-type'] ?? '');
      if (response === null || !isImage || !(response.ok() || response.status() === 304)) return;

      this.downloadedOnPage.add(request.url());
      // The page refers to the first address, even if the server redirected it.
      for (let step: Request | null = request; step !== null; step = step.redirectedFrom()) {
        this.loadedImages.add(step.url());
      }
    });
    page.on('requestfailed', (request) => {
      const reason = request.failure()?.errorText ?? 'network error';
      // ERR_ABORTED means the page replaced the image, not that it is broken.
      if (request.resourceType() === 'image' && !reason.includes('ERR_ABORTED')) {
        this.loadedImages.delete(request.url());
      }
    });
  }

  log(message: string): void {
    console.log(`${this.label} ${message}`);
  }

  /** Opens the page, signing in first if that is needed. Throws if it fails. */
  async open(url: string): Promise<void> {
    const deadline = Date.now() + SIGN_IN_LIMIT_MS;

    for (;;) {
      this.downloadedOnPage.clear();
      await this.goTo(url);
      // Some pages never finish loading because of one slow third-party script.
      await this.page.waitForLoadState('load', { timeout: 30_000 }).catch(() => undefined);
      await this.page.waitForTimeout(1_500);

      const reason = await this.loginReason(url);
      if (reason === undefined) break;
      await this.signIn(url, reason, deadline);
    }

    await this.assertStillOnPage(url);
  }

  /**
   * Opens the address. If the tab was still finishing an earlier navigation, for example after a
   * Next topic click, that one can interrupt the new one. Then it may settle first, and the address is opened again.
   */
  private async goTo(url: string): Promise<void> {
    for (let interruptions = 0; ; interruptions++) {
      try {
        await this.page.goto(url, { waitUntil: 'domcontentloaded' });
        return;
      } catch (error) {
        const interrupted = error instanceof Error && /interrupted by another navigation|net::ERR_ABORTED/i.test(error.message);
        if (!interrupted || interruptions === MAX_INTERRUPTIONS || this.page.isClosed()) throw error;
        await this.page.waitForLoadState('domcontentloaded').catch(() => undefined);
      }
    }
  }

  /** Throws unless the tab is showing the requested page, successfully loaded. */
  async assertStillOnPage(url: string): Promise<void> {
    const reason = await this.loginReason(url);
    if (reason !== undefined) throw new PageError('SIGN-IN FAILED', `Page is behind a login screen: ${reason}`);
    const problem = await this.openPageProblem(url);
    if (problem !== undefined) throw new PageError('LOAD FAILED', problem);

    const actual = new URL(this.page.url());
    if (comparablePath(actual) !== comparablePath(new URL(url))) {
      throw new PageError(
        'LOAD FAILED',
        `Redirected to a different page: ${actual.origin}${actual.pathname}. ` +
          'If that is the page you want, put that URL in urls.txt.',
      );
    }
  }

  /** Why the open page is not a successfully loaded guide page, or undefined if it is. */
  async openPageProblem(url: string): Promise<string | undefined> {
    const reason = await this.loginReason(url);
    if (reason !== undefined) return `a login screen was opened: ${reason}`;
    const loaded = (this.lastStatus >= 200 && this.lastStatus < 300) || this.lastStatus === 304;
    if (loaded) return undefined;
    return this.lastStatus === 403
      ? 'HTTP status 403: the site refused access. A VPN or an approved network may be needed'
      : `HTTP status ${this.lastStatus}`;
  }

  /** Scrolls to the bottom so lazy content appears. Returns false if the end was never reached. */
  async scrollThrough(): Promise<boolean> {
    let timesAtBottom = 0;
    for (let step = 0; step < MAX_SCROLL_STEPS; step++) {
      const atBottom = await this.page.evaluate(() => {
        // Usually the document scrolls, but some layouts scroll an inner panel.
        let target: Element = document.scrollingElement ?? document.documentElement;
        if (target.scrollHeight <= target.clientHeight + 2) {
          for (const el of document.querySelectorAll('body, body *')) {
            if (
              el.scrollHeight > el.clientHeight + 2 &&
              el.clientHeight > window.innerHeight / 2 &&
              /auto|scroll/.test(getComputedStyle(el).overflowY)
            ) {
              target = el;
              break;
            }
          }
        }
        target.scrollBy({ top: target.clientHeight * 0.8, behavior: 'instant' });
        return target.scrollTop + target.clientHeight >= target.scrollHeight - 2;
      });

      timesAtBottom = atBottom ? timesAtBottom + 1 : 0;
      // Check the bottom more than once, because new content may be added there.
      if (timesAtBottom === 3) return true;
      await this.page.waitForTimeout(400);
    }
    return false;
  }

  /**
   * Hidden lazy images, for example in a closed accordion, never load by scrolling.
   * Asking for them directly makes the browser select their URL as it normally would.
   * This changes only the open browser tab, not AEM.
   */
  async loadHiddenImages(container: string): Promise<void> {
    await this.page.locator(`${container} img[loading="lazy"]`).evaluateAll((elements) => {
      for (const img of elements as HTMLImageElement[]) if (!img.complete) img.loading = 'eager';
    });
  }

  /** Gives images that are still loading a chance to finish. */
  async waitForImages(container: string): Promise<void> {
    const deadline = Date.now() + IMAGE_WAIT_MS;
    for (let turn = 0; Date.now() < deadline; turn++) {
      const pending = await this.page.locator(`${container} img`).evaluateAll((elements, index) => {
        const waiting = (elements as HTMLImageElement[]).filter((img) => !img.complete && img.currentSrc !== '');
        waiting[index % waiting.length]?.scrollIntoView({ block: 'center', behavior: 'instant' });
        return waiting.length;
      }, turn);
      if (pending === 0) return;
      await this.page.waitForTimeout(500);
    }
  }

  /** Every image inside the container, each marked as guide content or shared UI. */
  async collectImages(container: string): Promise<ImageInfo[]> {
    const images = await this.page.locator(`${container}, ${container} *`).evaluateAll(readImages);
    // A CSS background does not say whether it loaded, so use what the browser downloaded.
    return images.map((image) =>
      image.loadState === 'unknown' && this.loadedImages.has(withoutHash(image.url))
        ? { ...image, loadState: 'loaded' }
        : image,
    );
  }

  /** Starts a new download list, before another topic is opened. */
  forgetDownloads(): void {
    this.downloadedOnPage.clear();
  }

  /** Images the browser downloaded for this page that are not in the given list. */
  unmatchedDownloads(images: ImageInfo[]): string[] {
    const known = new Set(images.map((image) => withoutHash(image.url)));
    return [...this.downloadedOnPage].filter((url) => !known.has(url));
  }

  /** Whether the image really works. An image whose URL is not allowed fails anyway, so it is not requested. */
  async imageAvailability(image: ImageInfo): Promise<Availability> {
    if (image.url === '') return notChecked('There is no URL to open');
    return isAllowedUrl(image.url) ? this.probe.image(image) : this.probe.shownByBrowser(image);
  }

  /** Whether the PDF really exists. It is read in memory, and the browser tab does not change. */
  async pdfAvailability(url: string): Promise<Availability> {
    return isAllowedUrl(url) ? this.probe.pdf(url) : notChecked('The URL fails the image and PDF rule, so it was not opened');
  }

  /** Finds links and buttons that offer a PDF. Nothing is clicked or downloaded. */
  async collectPdfOptions(url: string): Promise<PdfInfo[]> {
    const options: PdfInfo[] = [];
    for (const frame of this.ownFrames(url)) {
      options.push(
        ...(await frame
          .locator('a, area, button, [role="button"], [role="link"], input[type="button"], input[type="submit"]')
          .evaluateAll((elements) => {
            const here = location.href.split('#')[0];
            const resolve = (value: string): string => {
              try {
                const target = new URL(value.trim(), document.baseURI);
                const usable = /^https?:$/.test(target.protocol) && target.href.split('#')[0] !== here;
                return value.trim() !== '' && usable ? target.href : '';
              } catch {
                return '';
              }
            };

            /** A PDF address written in an attribute, such as data-pdf-url or onclick. */
            const exposedUrl = (el: Element): string => {
              for (const node of [el, ...el.querySelectorAll('*'), el.parentElement]) {
                for (const { name, value } of node?.attributes ?? []) {
                  if (!name.startsWith('data-') && name !== 'onclick') continue;
                  // The address may be the whole value or a quoted part of it. File names can contain spaces.
                  for (const part of [value.trim(), ...value.split(/["']+/)]) {
                    if (/\s/.test(part) && !/^(https?:\/\/|\/)/i.test(part)) continue;
                    const looksLikeFile = /\.pdf([?#]|$)|\/is\/content\//i.test(part);
                    const looksLikePdfLink = /pdf/i.test(name) && /^(https?:)?\//i.test(part);
                    if (looksLikeFile || looksLikePdfLink) {
                      const found = resolve(part);
                      if (found !== '') return found;
                    }
                  }
                }
              }
              return '';
            };

            const found: { url: string; label: string }[] = [];
            for (const el of elements) {
              // A button inside a link is already covered by the link.
              if (el.parentElement?.closest('a[href]')) continue;

              const isLink = el instanceof HTMLAnchorElement || el instanceof HTMLAreaElement;
              const text = [
                el.textContent,
                el.getAttribute('aria-label'),
                el.getAttribute('title'),
                el instanceof HTMLInputElement ? el.value : '',
                ...[...el.querySelectorAll('img')].map((img) => img.alt),
              ]
                .map((part) => (part ?? '').replace(/\s+/g, ' ').trim())
                .filter((part) => part !== '');

              const link = isLink ? resolve(el.getAttribute('href') ?? '') : '';
              const target = link !== '' ? link : exposedUrl(el);
              const targetPath = target === '' ? '' : new URL(target).pathname;

              const clues = [...text, el.id, el.getAttribute('class') ?? '', el.getAttribute('download') ?? ''];
              const mentionsPdf = clues.some((clue) => /pdf/i.test(clue));
              if (!mentionsPdf && !/\.pdf$/i.test(targetPath)) continue;

              // A guide topic such as "Opening PDF files" is a page link, not a download.
              const saysDownload = clues.some((clue) => /download/i.test(clue)) || el.hasAttribute('download');
              if (/\.html?$/i.test(targetPath) && !saysDownload) continue;

              found.push({ url: target, label: (text[0] ?? '').slice(0, 60) });
            }
            return found;
          })),
      );
    }
    return options;
  }

  /** Counts content in the container whose images cannot be read, so it is never silently ignored. */
  async uncheckedContent(container: string): Promise<number> {
    const kinds = ['iframe', 'object', 'embed', 'video[poster]', 'svg image', 'input[type="image"]'];
    return this.page.locator(kinds.map((kind) => `${container} ${kind}`).join(', ')).count();
  }

  /** The page plus embedded frames from the same website. */
  private ownFrames(url: string): Frame[] {
    const main = this.page.mainFrame();
    return this.page
      .frames()
      .filter((frame) => frame === main || frame.url() === 'about:srcdoc' || sameHost(frame.url(), url));
  }

  /** Signs in automatically when that is safe and possible; otherwise waits for a person. */
  private async signIn(url: string, reason: string, deadline: number): Promise<void> {
    const origin = this.requireApprovedLoginPage(url);
    const failure = this.loginGate.failure();
    if (failure !== undefined) {
      throw new PageError('SIGN-IN FAILED', `Sign-in already failed for another guide in this run, so it was not tried again: ${failure}`);
    }

    let why = this.login.credentialsProblem;
    if (this.login.credentials !== undefined) {
      if (new URL(this.page.url()).origin !== origin) {
        why = 'this login uses SSO on another website';
      } else if (this.autoLoginTried) {
        why = 'automatic login was already used once for this guide';
      } else {
        this.autoLoginTried = true;
        const notNow = await this.loginGate.whyNotNow();
        if (notNow === undefined) {
          const outcome = await logIn(this.page, origin, this.login.credentials, () =>
            this.onLoginPage([origin, new URL(url).origin]),
          );
          if (outcome.result === 'signed-in') {
            this.loginGate.record('signed-in');
            this.log('Automatic AEM login completed.');
            return;
          }
          if (outcome.result !== 'manual') {
            const title = outcome.result === 'unsafe' ? 'Automatic login was stopped. ' : '';
            this.loginGate.record('failed', `${title}${outcome.message}`);
            throw new PageError('SIGN-IN FAILED', `${title}${outcome.message}`);
          }
          this.loginGate.record('manual', outcome.message);
          why = outcome.message;
        } else {
          const failed = this.loginGate.failure();
          if (failed !== undefined) throw new PageError('SIGN-IN FAILED', failed);
          why = notNow;
        }
      }
    }
    await this.waitForSignIn(url, reason, why, deadline);
  }

  /**
   * Stops unless the login page is on the approved origin, or is an HTTPS page
   * of another website, which is how SSO works. Credentials are never typed on the latter.
   */
  private requireApprovedLoginPage(url: string): string {
    const current = new URL(this.page.url());
    const { origin, originProblem } = this.login;
    const isSso = current.protocol === 'https:' && !sameHost(current.href, url);
    if (origin !== undefined && (current.origin === origin || isSso)) return origin;

    const problem = origin === undefined ? originProblem : `It is not the approved login origin ${origin}`;
    throw new PageError(
      'SIGN-IN FAILED',
      `Sign-in was stopped and no credentials were entered. The login page is on ${current.origin}. ${problem}`,
    );
  }

  /** True while the tab shows a login step, or another website that is part of signing in. */
  private async onLoginPage(aemOrigins: string[]): Promise<boolean> {
    const current = new URL(this.page.url());
    return !aemOrigins.includes(current.origin) || LOGIN_PATH.test(current.pathname) || (await this.hasPasswordField());
  }

  private async waitForSignIn(url: string, reason: string, why: string, deadline: number): Promise<void> {
    console.log(
      [
        '',
        `${this.label} SIGN-IN NEEDED: ${reason}`,
        `Manual sign-in is used instead of automatic login: ${why}.`,
        'Sign in using the open Microsoft Edge test window of this guide. Each guide has its own session. The test then continues by itself (10-minute limit).',
        'If nothing happens after sign-in, open the guide page again in the same tab.',
        '',
      ].join('\n'),
    );

    // Require several clear checks, because sign-in can pass through other pages.
    let clearChecks = 0;
    while (clearChecks < 3) {
      if (Date.now() > deadline) {
        const message = 'Sign-in was not completed within the time limit';
        this.loginGate.record('failed', message);
        throw new PageError('SIGN-IN FAILED', message);
      }
      await this.page.waitForTimeout(1_000);
      clearChecks = (await this.loginReason(url)) === undefined ? clearChecks + 1 : 0;
    }
  }

  /** Why the tab looks like a login screen, or undefined if it does not. */
  private async loginReason(url: string): Promise<string | undefined> {
    const current = this.page.url();
    // Only the host is reported: sign-in URLs can contain session details.
    if (!sameHost(current, url)) {
      return `the browser was sent to ${new URL(current).host || 'another page'}`;
    }
    // 403 is not a login step: signing in cannot help when the site itself refuses access.
    if (this.lastStatus === 401) return 'the website asked for a sign-in (HTTP status 401)';
    const path = new URL(current).pathname;
    if (path !== new URL(url).pathname && LOGIN_PATH.test(path)) {
      return 'the website opened its login page';
    }
    if (await this.hasPasswordField()) return 'a password field is visible on the page';
    return undefined;
  }

  private async hasPasswordField(): Promise<boolean> {
    for (const frame of this.page.frames()) {
      // A frame can disappear while it is being checked; then it has no login form.
      const count = await frame
        .locator('input[type="password"]')
        .filter({ visible: true })
        .count()
        .catch(() => 0);
      if (count > 0) return true;
    }
    return false;
  }
}

function withoutHash(url: string): string {
  return url.split('#')[0] ?? url;
}

function sameHost(a: string, b: string): boolean {
  const host = (value: string) => (URL.canParse(value) ? new URL(value).host.replace(/^www\./, '') : '');
  return host(a) === host(b);
}
