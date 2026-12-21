import { test, type Page } from '@playwright/test';
import { AemPage, PageError } from '../pages/AemPage';
import { checkGuide } from '../pages/checkGuide';
import { GuideTopics } from '../pages/GuideTopics';
import { GUIDE_ANNOTATION } from '../utils/combinedReport';
import { LoginGate } from '../utils/loginGate';
import { readLoginSettings, type LoginSettings } from '../utils/loginSettings';
import { redactText, redactUrl } from '../utils/redact';
import { emptyPage, pageStatus, printPage, redactPage, type PageResult } from '../utils/report';
import { writeResult } from '../utils/runFolder';
import { readRunUrls } from '../utils/urlList';

/** A long guide prints a line after this many topics, so it is clear that it is still working. */
const PROGRESS_EVERY = 25;

const { urls, problem } = readRunUrls();

if (problem !== undefined) {
  test('urls.txt can be used', () => {
    throw shortError(redactText(problem));
  });
}

// One independent test per URL. Playwright gives each one its own page and browser session, and closes both.
for (const [index, url] of urls.entries()) {
  const label = `[${index + 1}/${urls.length}]`;
  const annotation = { type: GUIDE_ANNOTATION, description: redactUrl(url) };

  test(`${label} ${redactUrl(url)}`, { annotation }, async ({ page }, testInfo) => {
    const aemPage = new AemPage(page, loginSettings(testInfo.project.use), new LoginGate(), label);
    const result = redactPage(
      await checkPage(aemPage, page, url, (partial) => {
        // Saved after every topic, so an interrupted walk is still in the report.
        writeResult(testInfo.testId, { finished: false, page: redactPage(partial) });
        const visited = partial.traversal?.steps.length ?? 0;
        if (visited % PROGRESS_EVERY === 0) aemPage.log(`${visited} topics checked so far`);
      }),
    );
    writeResult(testInfo.testId, { finished: true, page: result });
    printPage(result, index + 1, urls.length);

    const status = pageStatus(result);
    if (status !== 'PASS') throw shortError(`${label} ${status}. See the HTML report.`);
  });
}

/** Recording can be turned on from the command line. It could capture the password, so then it is not used. */
function loginSettings(use: { trace?: unknown; video?: unknown; screenshot?: unknown }): LoginSettings {
  const settings = readLoginSettings();
  const recording = [use.trace, use.video, use.screenshot].some((value) => value !== undefined && value !== 'off');
  if (!recording) return settings;
  return {
    origin: settings.origin,
    originProblem: settings.originProblem,
    credentialsProblem: 'screenshots, video or traces are turned on and could record the password',
  };
}

async function checkPage(
  aemPage: AemPage,
  page: Page,
  url: string,
  onProgress: (partial: PageResult) => void,
): Promise<PageResult> {
  const result = emptyPage(url);
  try {
    await aemPage.open(url);
    await checkGuide(aemPage, new GuideTopics(page, aemPage), result, () => onProgress(result));
  } catch (error) {
    if (page.isClosed()) {
      result.problem = { status: 'NOT CHECKED', reason: 'The test browser window was closed' };
    } else {
      const status = error instanceof PageError ? error.problem : 'LOAD FAILED';
      result.problem = { status, reason: firstLine(error) };
    }
    if (result.traversal !== undefined) result.traversal.stopReason ??= result.problem.reason;
  }
  return result;
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactText(message.split('\n')[0] ?? 'Unknown error');
}

/** Without a stack, Playwright prints only the message and no source code. */
function shortError(message: string): Error {
  const error = new Error(message);
  error.stack = `Error: ${message}`;
  return error;
}
