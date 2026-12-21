import type { FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import { saveExcel } from './excelReport';
import { saveReport } from './htmlReport';
import { redactText } from './redact';
import { emptyPage, printTotals, type PageResult, type RunResult } from './report';
import { runReportFile } from './reportFile';
import { readResult, removeRunFolder, type SavedResult } from './runFolder';

/** Marks a test that checks one guide. Its description is the redacted URL. */
export const GUIDE_ANNOTATION = 'guide-url';

const PROGRESS_SAVE_MS = 5_000;

/**
 * Combines the results of all workers into one HTML report. It runs in Playwright's main process
 * and is the only code that writes the report during a run, so workers cannot overwrite each other.
 */
export default class CombinedReport implements Reporter {
  private readonly startedAt = new Date();
  private guides: TestCase[] = [];
  /** The latest readable result of each guide, by test id. */
  private readonly saved = new Map<string, SavedResult>();
  private readonly ended = new Map<string, TestResult>();
  private stopReason: string | undefined;
  private timer: NodeJS.Timeout | undefined;

  onBegin(_config: unknown, suite: Suite): void {
    this.guides = suite.allTests().filter((test) => guideUrl(test) !== undefined);
    // Regular saves, so an interrupted run still has a report.
    this.timer = setInterval(() => this.save(this.collect()), PROGRESS_SAVE_MS);
    this.timer.unref();
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    if (guideUrl(test) !== undefined) this.ended.set(test.id, result);
    // The only other test reports a problem in urls.txt.
    else if (result.status !== 'passed') this.stopReason = firstLine(result) ?? 'The run could not start.';
  }

  onEnd(result: FullResult): void {
    clearInterval(this.timer);
    // Without a report file nothing was run, for example with "playwright test --list".
    if (runReportFile() === undefined) return;
    if (result.status === 'interrupted') this.stopReason ??= 'The run was interrupted before every guide was checked.';
    const run: RunResult = { ...this.collect(), finishedAt: new Date() };
    run.pages = this.guides.map((test) => this.finalPage(test));
    this.saveExcel(run);
    this.save(run);
    printTotals(run);
    removeRunFolder();
  }

  /** The results so far, in the order of urls.txt. */
  private collect(): RunResult {
    for (const test of this.guides) {
      if (this.saved.get(test.id)?.finished) continue;
      const result = readResult(test.id);
      if (result !== undefined) this.saved.set(test.id, result);
    }
    return {
      startedAt: this.startedAt,
      pageUrls: this.guides.map((test) => guideUrl(test) ?? ''),
      pages: this.guides.map((test) => this.saved.get(test.id)?.page),
      ...(this.stopReason !== undefined && { stopReason: this.stopReason }),
    };
  }

  /** A guide without a finished result is reported as NOT CHECKED, with everything found before it stopped. */
  private finalPage(test: TestCase): PageResult {
    const saved = this.saved.get(test.id);
    if (saved?.finished) return saved.page;

    const end = this.ended.get(test.id);
    const error = end === undefined ? undefined : firstLine(end);
    const reason =
      saved !== undefined
        ? 'The check stopped before this guide was finished'
        : 'The run ended before this guide was checked';
    return {
      ...(saved?.page ?? emptyPage(guideUrl(test) ?? '')),
      problem: { status: 'NOT CHECKED', reason: error === undefined ? reason : `${reason}: ${error}` },
    };
  }

  /** A problem with the Excel file must not cost the HTML report. */
  private saveExcel(run: RunResult): void {
    const file = runReportFile();
    if (file === undefined) return;
    try {
      saveExcel(run, file);
    } catch (error) {
      console.log(`\nThe Excel file could not be written: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private save(run: RunResult): void {
    const file = runReportFile();
    if (file !== undefined) saveReport(run, file);
  }
}

function guideUrl(test: TestCase): string | undefined {
  return test.annotations.find((annotation) => annotation.type === GUIDE_ANNOTATION)?.description;
}

function firstLine(result: TestResult): string | undefined {
  const text = result.error?.message?.split('\n')[0]?.replace(/\u001b\[[\d;]*m/g, '').replace(/^Error:\s*/, '');
  return text === undefined ? undefined : redactText(text);
}
