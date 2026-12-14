import { defineConfig } from '@playwright/test';

// Do not let Playwright save the text of a page when the test fails.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';

export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',

  // Do not keep per-test output, which could contain page content.
  preserveOutput: 'never',

  // One browser, one website at a time.
  fullyParallel: false,
  workers: 1,

  // Transient failures will be retried inside the framework,
  // so the original failure information is kept.
  retries: 0,

  // No overall limit, because one run may cover about 120 websites.
  // Individual actions and navigations are limited below.
  timeout: 0,

  // Short terminal output, then open the HTML report in the configured Edge profile.
  reporter: [['list'], ['./utils/openReport.ts']],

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
