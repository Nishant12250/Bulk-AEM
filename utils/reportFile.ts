import { closeSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';

/** Passes this run's report file from Playwright's main process to the test process. */
const RUN_REPORT_ENV = 'DYNAMIC_MEDIA_REPORT_FILE';
export const REPORTS_FOLDER = path.resolve(__dirname, '..', 'reports');

/**
 * Creates a new, empty report file named after the current time, for example
 * reports/dynamic-media-report-2026-12-16_12-30-45-123.html. The file is created only if no file
 * has that name, so a run that starts in the same millisecond gets "-2" added, and no earlier report is replaced.
 */
export function reserveReportFile(now: Date = new Date()): string {
  mkdirSync(REPORTS_FOLDER, { recursive: true });
  const two = (value: number) => String(value).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}_` +
    `${two(now.getHours())}-${two(now.getMinutes())}-${two(now.getSeconds())}-${String(now.getMilliseconds()).padStart(3, '0')}`;

  for (let copy = 1; copy <= 1000; copy++) {
    const file = path.join(REPORTS_FOLDER, `dynamic-media-report-${stamp}${copy === 1 ? '' : `-${copy}`}.html`);
    try {
      closeSync(openSync(file, 'wx'));
      process.env[RUN_REPORT_ENV] = file;
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`No free report file name in ${REPORTS_FOLDER}`);
}

/** This run's report file, or undefined before one was reserved. */
export function runReportFile(): string | undefined {
  return process.env[RUN_REPORT_ENV] || undefined;
}
