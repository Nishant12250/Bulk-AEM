import { saveReport } from './htmlReport';
import { reserveReportFile } from './reportFile';
import { createRunFolder } from './runFolder';

/**
 * Runs once in Playwright's main process, before any test. It chooses this run's report file and
 * the private folder where the workers leave their results. The workers inherit both.
 */
export default function globalSetup(): void {
  createRunFolder();
  const file = reserveReportFile();
  // Until there are results, the file says that the run has only started.
  saveReport({ startedAt: new Date(), pageUrls: [], pages: [] }, file);
  console.log(`HTML report for this run: ${file}`);
}
