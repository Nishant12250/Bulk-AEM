import type { Page } from '@playwright/test';
import { setTimeout as wait } from 'node:timers/promises';
import type { ImageInfo } from '../utils/assetRules';
import { isTemporary, judgeResponse, type AssetResponse, type Availability } from '../utils/availability';
import { LOGIN_PATH } from './AemLogin';

export interface AssetLimits {
  /** How long one image, or one PDF, may take to answer. */
  imageTimeoutMs: number;
  pdfTimeoutMs: number;
  /** How often an asset is requested in total when the server or network has a temporary problem. */
  attempts: number;
  retryDelayMs: number;
}

const LIMITS: AssetLimits = { imageTimeoutMs: 15_000, pdfTimeoutMs: 30_000, attempts: 2, retryDelayMs: 1_000 };
/** Enough to read a file signature, or an error message or sign-in form sent instead. */
const START_BYTES = 64 * 1024;

/**
 * Finds out whether images and PDFs really work. An image that the browser already shows needs no
 * request. Everything else is requested once per guide and remembered. Nothing is saved to disk.
 */
export class AssetProbe {
  private readonly limits: AssetLimits;
  private readonly results = new Map<string, Promise<Availability>>();

  constructor(
    private readonly page: Page,
    /** The HTTP status the browser received for an image, if it saw one. */
    private readonly browserStatus: (url: string) => number | undefined,
    limits: Partial<AssetLimits> = {},
  ) {
    this.limits = { ...LIMITS, ...limits };
  }

  pdf(url: string): Promise<Availability> {
    return this.once(`pdf ${url}`, async () => judgeResponse('PDF', await this.request(url, this.limits.pdfTimeoutMs)));
  }

  image(image: ImageInfo): Promise<Availability> {
    if (image.type === 'Image' && image.loadState === 'loaded') return Promise.resolve(this.shownByBrowser(image));
    return this.once(`${image.type} ${image.url}`, () => this.inspect(image));
  }

  /** What the browser already knows, without any request. */
  shownByBrowser(image: ImageInfo): Availability {
    const httpStatus = this.browserStatus(image.url);
    const seen = { finalUrl: '', ...(httpStatus !== undefined && { httpStatus }) };
    if (image.loadState === 'loaded') return { ...seen, result: 'Available', reason: '' };
    if (image.loadState === 'failed') {
      return { ...seen, result: 'Not available', category: 'Broken image', reason: 'The image is broken on the page' };
    }
    return { ...seen, result: 'Not checked', reason: 'The URL fails the image and PDF rule, so it was not requested' };
  }

  private async inspect(image: ImageInfo): Promise<Availability> {
    // The page does not say whether a background image was drawn, so the browser is asked to load it.
    if (image.type === 'Background image' && (await this.loadInBrowser(image.url)) === 'loaded') {
      return this.shownByBrowser({ ...image, loadState: 'loaded' });
    }

    const answer = judgeResponse('image', await this.request(image.url, this.limits.imageTimeoutMs));
    if (answer.result !== 'Available') return answer;

    // The server has a real image, so the browser gets a second chance: the first failure may have been temporary.
    const again = await this.loadInBrowser(image.url);
    if (again === 'loaded') return { ...answer, reason: 'The image loaded only on a second attempt' };
    return again === 'error'
      ? {
          ...answer,
          result: 'Not available',
          category: 'Broken image',
          reason: 'The server sends an image file, but the browser cannot show it',
        }
      : {
          ...answer,
          result: 'Unverified',
          category: 'Network error or timeout',
          reason: `The browser did not finish loading the image within ${this.limits.imageTimeoutMs / 1_000} seconds`,
        };
  }

  /** Loads the image with the open page, without adding it to the page. */
  private async loadInBrowser(url: string): Promise<'loaded' | 'error' | 'timeout'> {
    const loading = this.page.evaluate(
      ({ source, limit }) =>
        new Promise<'loaded' | 'error' | 'timeout'>((resolve) => {
          const image = new Image();
          image.onload = () => resolve('loaded');
          image.onerror = () => resolve('error');
          setTimeout(() => resolve('timeout'), limit);
          image.src = source;
        }),
      { source: url, limit: this.limits.imageTimeoutMs },
    );
    // If the page itself moved on, nothing is proven about the image. A closed browser ends the check.
    return loading.catch((error: unknown) => {
      if (this.page.isClosed()) throw error;
      return 'timeout';
    });
  }

  /** Requests the start of a file with this browser's session, and tries again only after a temporary problem. */
  private async request(url: string, timeoutMs: number): Promise<AssetResponse> {
    for (let attempt = 1; ; attempt++) {
      let response = await this.requestOnce(url, timeoutMs, true);
      // Some servers refuse a range of an empty file. Without a range the real answer is visible.
      if (response.kind === 'response' && response.status === 416) response = await this.requestOnce(url, timeoutMs, false);
      if (!isTemporary(response) || attempt >= this.limits.attempts || this.page.isClosed()) return response;
      await wait(this.limits.retryDelayMs);
    }
  }

  private async requestOnce(url: string, timeoutMs: number, range: boolean): Promise<AssetResponse> {
    let response: Awaited<ReturnType<Page['request']['get']>> | undefined;
    try {
      response = await this.page.context().request.get(url, {
        // Asking for a range keeps large files from being downloaded in full.
        ...(range && { headers: { Range: `bytes=0-${START_BYTES - 1}` } }),
        timeout: timeoutMs,
        maxRedirects: 10,
        failOnStatusCode: false,
      });
      const start = (await response.body()).subarray(0, START_BYTES).toString('latin1');
      const finalUrl = response.url();
      const contentType = response.headers()['content-type'] ?? '';
      const signIn =
        LOGIN_PATH.test(new URL(finalUrl).pathname) ||
        (/html/i.test(contentType) && /type\s*=\s*["']?password/i.test(start));
      return { kind: 'response', finalUrl, status: response.status(), contentType, start, signIn };
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? 'unknown error';
      return /timeout|timed out/i.test(message)
        ? { kind: 'timeout', seconds: timeoutMs / 1_000 }
        : { kind: 'error', reason: message.replace(/^apiRequestContext\.get:\s*/i, '') };
    } finally {
      await response?.dispose().catch(() => undefined);
    }
  }

  /** The same asset can be on many topics, but it is checked only once per guide. */
  private once(key: string, check: () => Promise<Availability>): Promise<Availability> {
    const known = this.results.get(key);
    if (known !== undefined) return known;
    const result = check();
    this.results.set(key, result);
    return result;
  }
}
