import { defineConfig } from '@playwright/test';

// Do not let Playwright save the text of a page when the test fails.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';

export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',

  // Do not keep per-test output, which could contain page content.
  preserveOutput: 'never',

  // Every URL in urls.txt is its own test. Up to three run at the same time, each in its own session.
  fullyParallel: true,
  workers: 3,

  // Transient failures will be retried inside the framework,
  // so the original failure information is kept.
  retries: 0,

  // No overall limit, because one guide may have more than a hundred topics.
  // Individual actions and navigations are limited below.
  timeout: 0,

  // Chooses this run's own report file, and the folder for the workers' results, before the tests start.
  globalSetup: './utils/globalSetup.ts',

  // The order matters: the workers' results are combined into one HTML report, and only then is it opened in Edge.
  reporter: [
    ['list'],
    ['./utils/combinedReport.ts'],
    ['./utils/openReport.ts'],
  ],

  // Prevent Playwright from collecting any Git information.
  captureGitInfo: { commit: false, diff: false },

  use: {
    headless: false,
    viewport: { width: 1440, height: 900 },

    actionTimeout: 15_000,
    navigationTimeout: 60_000,

    // Never save files offered by a website.
    acceptDownloads: false,

    // These could capture credentials or session details.
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },

  projects: [
    {
      name: 'Microsoft Edge',
      use: { channel: 'msedge' },
    },
  ],
});
