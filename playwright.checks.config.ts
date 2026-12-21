import { defineConfig } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';

// Tests of this project itself: "npm run test:checks". They use a small fake guide on this computer,
// so they open no BenQ page, need no sign-in, and create no report in the reports folder.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';

export default defineConfig({
  testDir: './checks',
  outputDir: path.join(os.tmpdir(), 'dynamic-media-checks'),
  preserveOutput: 'never',
  fullyParallel: true,
  workers: 3,
  retries: 0,
  timeout: 90_000,
  reporter: [['list']],
  captureGitInfo: { commit: false, diff: false },
  use: {
    channel: 'msedge',
    headless: true,
    viewport: { width: 1440, height: 900 },
    acceptDownloads: false,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
