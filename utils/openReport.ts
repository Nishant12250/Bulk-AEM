import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Reporter } from '@playwright/test/reporter';
import { REPORT_FILE } from './htmlReport';

/** The report opens in the Edge profile signed in with this account. */
const EDGE_PROFILE_EMAIL = 'nishant.chauhan@hashouttech.com';

/**
 * Normally leave this empty: the folder is found from the account above.
 * To set it by hand, open edge://version in the correct Edge profile and copy
 * the last folder name of "Profile path", for example 'Default' or 'Profile 1'.
 */
const EDGE_PROFILE_FOLDER = '';

/** Runs in the main Playwright process, so it also works when the test fails or is stopped. */
export default class OpenReport implements Reporter {
  private readonly startedAt = Date.now();

  async onEnd(): Promise<void> {
    if (!existsSync(REPORT_FILE) || statSync(REPORT_FILE).mtimeMs < this.startedAt) {
      console.log('\nNo HTML report was written, because the test could not start. See the error above.');
      return;
    }

    console.log(`\nHTML report: ${REPORT_FILE}`);
    try {
      const folder = await openInEdge(REPORT_FILE);
      console.log(`Opening it in Edge profile "${folder}".`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.log(`The report was not opened automatically: ${reason}`);
    }
  }
}

async function openInEdge(file: string): Promise<string> {
  const userData = path.join(process.env['LOCALAPPDATA'] ?? '', 'Microsoft', 'Edge', 'User Data');
  const folder = EDGE_PROFILE_FOLDER || findProfileFolder(userData);
  if (!existsSync(path.join(userData, folder))) {
    throw new Error(`Edge profile folder "${folder}" does not exist. Check EDGE_PROFILE_FOLDER in utils/openReport.ts.`);
  }

  const edge = ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA']
    .map((name) => path.join(process.env[name] ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    .find((candidate) => existsSync(candidate));
  if (edge === undefined) throw new Error('Microsoft Edge was not found on this computer.');

  // If this profile is already open, Edge adds a tab to it and keeps the other tabs.
  const child = spawn(edge, [`--profile-directory=${folder}`, pathToFileURL(file).href], {
    detached: true,
    stdio: 'ignore',
  });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
  return folder;
}

/** Reads only the profile names and accounts from Edge's profile list. */
function findProfileFolder(userData: string): string {
  const help = 'Set EDGE_PROFILE_FOLDER in utils/openReport.ts.';
  let profiles: Record<string, { user_name?: string }>;
  try {
    const state = JSON.parse(readFileSync(path.join(userData, 'Local State'), 'utf8'));
    profiles = state.profile.info_cache;
  } catch {
    throw new Error(`The Edge profile list could not be read. ${help}`);
  }
  const match = Object.entries(profiles).find(
    ([, profile]) => profile.user_name?.toLowerCase() === EDGE_PROFILE_EMAIL.toLowerCase(),
  );
  if (match === undefined) {
    throw new Error(`No Edge profile is signed in as ${EDGE_PROFILE_EMAIL}. ${help}`);
  }
  return match[0];
}
