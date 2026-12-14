import { test, type Page } from '@playwright/test';
import { AemPage, PageError } from '../pages/AemPage';
import { checkGuide } from '../pages/checkGuide';
import { GuideTopics } from '../pages/GuideTopics';
import { saveReport } from '../utils/htmlReport';
import { readLoginSettings, type LoginSettings } from '../utils/loginSettings';
import { redactText, redactUrl } from '../utils/redact';
import {
  allPages,
  emptyPage,
  pageStatus,
  printPage,
  printTotals,
  redactPage,
  type PageResult,
  type RunResult,
} from '../utils/report';
import { readUrlList } from '../utils/urlList';

const run: RunResult = { startedAt: new Date(), pageUrls: [], pages: [] };
let urls: string[] = [];

// Runs before the browser opens, so a report exists even if urls.txt or Edge has a problem.
test.beforeAll(() => {
  try {
    urls = readUrlList();
    run.pageUrls = urls.map(redactUrl);
  } catch (error) {
    run.stopReason = firstLine(error);
    throw shortError(run.stopReason);
  } finally {
    saveReport(run);
  }
});

// One test for the whole list, so every page shares the same signed-in browser.
test('guide images and Download PDF use Dynamic Media', async ({ page }, testInfo) => {
  const aemPage = new AemPage(page, loginSettings(testInfo.project.use));
  console.log('');
  try {
    for (const [index, url] of urls.entries()) {
      const result = redactPage(
        await checkPage(aemPage, page, url, (partial) => {
          // Saved after every topic, so an interrupted walk still has a report.
          run.pages[index] = redactPage(partial);
          saveReport(run);
        }),
      );
      run.pages[index] = result;
      printPage(result, index + 1, urls.length);

      // Without a browser or a sign-in, every remaining page would fail the same way.
      if (page.isClosed()) run.stopReason = 'The test browser window was closed.';
      else if (result.problem?.status === 'SIGN-IN FAILED') run.stopReason = 'AEM sign-in was not completed.';
      if (run.stopReason !== undefined) break;
      saveReport(run);
    }
    // Leave the page, so no page or login content can end up in Playwright's failure files.
    if (!page.isClosed()) await page.goto('about:blank');
  } finally {
    run.finishedAt = new Date();
    saveReport(run);
    printTotals(run);
  }

  const pages = allPages(run);
  const notPassed = pages.filter((result) => pageStatus(result) !== 'PASS').length;
  if (notPassed > 0) throw shortError(`${notPassed} of ${pages.length} page(s) did not pass. See the HTML report.`);
});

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
    await checkGuide(aemPage, new GuideTopics(page, aemPage), result, (step) => {
      console.log(`  ${step.step}. ${step.heading}: ${step.result}, ${step.imageCount} image(s)`);
      onProgress(result);
    });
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
