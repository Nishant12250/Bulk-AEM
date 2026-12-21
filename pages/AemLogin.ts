import type { CDPSession, Page } from '@playwright/test';

const SUBMIT_WAIT_MS = 20_000;

/** Paths of login pages. */
export const LOGIN_PATH =
  /\/(login|log-in|signin|sign-in|sso|saml_login|j_security_check)(\.[^/]*)?(\/|$)/i;

/**
 * signed-in: the login form was accepted.
 * manual:    automatic login is not possible here, but a person may sign in on this page.
 * rejected:  AEM did not accept the user name and password.
 * unsafe:    the form would send, or tried to send, the password to the wrong place.
 */
export type LoginOutcome =
  | { result: 'signed-in' }
  | { result: 'manual' | 'rejected' | 'unsafe'; message: string };

/**
 * Fills and submits the AEM login form once, only on the approved origin.
 * Two checks protect the password: the form's target is read before anything is
 * typed, and while it is submitted every browser request is inspected, so a script
 * or a redirect cannot send the password to another address.
 */
export async function logIn(
  page: Page,
  approvedOrigin: string,
  credentials: { username: string; password: string },
  stillOnLogin: () => Promise<boolean>,
): Promise<LoginOutcome> {
  const manual = (message: string): LoginOutcome => ({ result: 'manual', message });
  const unsafe = (message: string): LoginOutcome => ({ result: 'unsafe', message });
  const onApprovedOrigin = () => new URL(page.url()).origin === approvedOrigin;

  if (!onApprovedOrigin()) return unsafe('The login page is not on the approved origin');

  const passwordField = page.locator('input[type="password"]').filter({ visible: true });
  await passwordField.first().waitFor({ timeout: 5_000 }).catch(() => undefined);
  if ((await passwordField.count()) !== 1) {
    return manual('No standard AEM login form was found (the login may need SSO or MFA)');
  }

  const form = page.locator('form').filter({ has: passwordField });
  const userField = form
    .locator('input:not([type]), input[type="text"], input[type="email"], input[type="tel"], input[type="number"]')
    .filter({ visible: true });
  const submit = form
    .locator('button[type="submit"], button:not([type]), input[type="submit"]')
    .filter({ visible: true });
  if ((await form.count()) !== 1 || (await userField.count()) !== 1 || (await submit.count()) !== 1) {
    return manual('The login form is not a simple user name and password form (it may need SSO or MFA)');
  }

  // Check 1: where the form says it will send the data. The button can override the form.
  const target = await submit.evaluate((button) => {
    const owner = button.closest('form');
    const action = button.getAttribute('formaction') ?? owner?.getAttribute('action') ?? '';
    const method = button.getAttribute('formmethod') ?? owner?.getAttribute('method') ?? 'get';
    return { action: URL.canParse(action, document.baseURI) ? new URL(action, document.baseURI).origin : '', method };
  });
  if (target.action !== approvedOrigin) {
    return unsafe(`The login form would submit to ${target.action || 'an invalid address'}, not to ${approvedOrigin}`);
  }
  if (target.method.toLowerCase() !== 'post') {
    return unsafe('The login form would put the password in the page address, because it does not use POST');
  }

  // Check 2: where the browser really sends it.
  const guard = await SubmitGuard.start(page, approvedOrigin, credentials.password);
  try {
    if (!onApprovedOrigin()) return unsafe('The login page changed before the form was filled');

    // Set through the page, because Playwright's fill() puts the value in its step names and error logs.
    const type = (element: Element, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(element, value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    };
    await userField.evaluate(type, credentials.username);
    await passwordField.evaluate(type, credentials.password);
    await submit.click({ noWaitAfter: true });

    const deadline = Date.now() + SUBMIT_WAIT_MS;
    let clearChecks = 0;
    while (Date.now() < deadline) {
      await page.waitForTimeout(500);
      if (guard.blocked !== undefined) return unsafe(guard.blocked);
      // Check twice, because sign-in can pass through other pages.
      clearChecks = (await stillOnLogin()) ? 0 : clearChecks + 1;
      if (clearChecks === 2) return { result: 'signed-in' };
    }
    // Still the same password form: the login was refused. Anything else is an extra step, such as MFA.
    if (onApprovedOrigin() && (await passwordField.count()) > 0) {
      return {
        result: 'rejected',
        message: 'AEM did not accept the login. Check AEM_USERNAME and AEM_PASSWORD in the .env file. The password was sent only once',
      };
    }
    return manual('Automatic login needs an extra step, such as MFA');
  } catch {
    // The original error is dropped on purpose: it must never be able to reveal a value.
    if (guard.blocked !== undefined) return unsafe(guard.blocked);
    return manual('Automatic login could not use the login form');
  } finally {
    // Do not leave the password in the field if the form is still open.
    if (!page.isClosed()) {
      await passwordField
        .evaluateAll((fields) => fields.forEach((field) => ((field as HTMLInputElement).value = '')))
        .catch(() => undefined);
    }
    await guard.stop();
  }
}

/** Pauses every request, including each redirect, and blocks any that would leak the password. */
class SubmitGuard {
  blocked: string | undefined;

  private constructor(
    private readonly session: CDPSession,
    private readonly approvedOrigin: string,
    private readonly password: string,
  ) {}

  static async start(page: Page, approvedOrigin: string, password: string): Promise<SubmitGuard> {
    const session = await page.context().newCDPSession(page);
    const guard = new SubmitGuard(session, approvedOrigin, password);
    session.on('Fetch.requestPaused', ({ requestId, request, resourceType, redirectedRequestId }) => {
      const url = new URL(request.url);
      const sameOrigin = url.origin === approvedOrigin;
      const sendsData = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
      const inUrl = guard.containsPassword(url.search.slice(1)) || guard.containsPassword(url.hash.slice(1));

      const leaks =
        inUrl ||
        (!sameOrigin &&
          sendsData &&
          (resourceType === 'Document' ||
            redirectedRequestId !== undefined ||
            guard.containsPassword(request.postData ?? '')));
      if (leaks) {
        guard.blocked = sameOrigin
          ? 'The login form tried to put the password in a page address. The request was blocked'
          : `The login form tried to send data to ${url.origin}, not to ${approvedOrigin}. The request was blocked`;
      }

      // Nothing at all may be posted to other origins while the password is on the page.
      const block = leaks || (!sameOrigin && sendsData);
      const reply = block
        ? session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
        : session.send('Fetch.continueRequest', { requestId });
      reply.catch(() => undefined);
    });
    await session.send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] });
    return guard;
  }

  async stop(): Promise<void> {
    await this.session.send('Fetch.disable').catch(() => undefined);
    await this.session.detach().catch(() => undefined);
  }

  private containsPassword(data: string): boolean {
    if (data === '') return false;
    if ([...new URLSearchParams(data).values()].includes(this.password)) return true;
    const json = JSON.stringify(this.password).slice(1, -1);
    if (data.includes(`"${json}"`)) return true;
    // A short password such as "admin" is also an ordinary word, so only longer ones are searched for freely.
    return this.password.length >= 8 && [this.password, encodeURIComponent(this.password), json].some((form) => data.includes(form));
  }
}
