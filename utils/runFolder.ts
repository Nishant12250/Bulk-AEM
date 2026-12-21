import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PageResult } from './report';

/** Passes this run's private folder from Playwright's main process to the workers. */
const RUN_FOLDER_ENV = 'DYNAMIC_MEDIA_RUN_FOLDER';

/** One guide's result as a worker saved it. Everything in it is already redacted. */
export interface SavedResult {
  /** False while the guide is still being checked. */
  finished: boolean;
  page: PageResult;
}

/**
 * Creates a new temporary folder that only this run uses. Each worker writes its own files there,
 * and only the main process turns them into the HTML report, so nothing can be overwritten.
 */
export function createRunFolder(): void {
  process.env[RUN_FOLDER_ENV] = mkdtempSync(path.join(os.tmpdir(), 'dynamic-media-run-'));
}

/** This run's folder, or undefined when global setup did not run. */
export function runFolder(): string | undefined {
  return process.env[RUN_FOLDER_ENV] || undefined;
}

export function removeRunFolder(): void {
  const folder = runFolder();
  if (folder === undefined) return;
  delete process.env[RUN_FOLDER_ENV];
  rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
}

/** Every test has its own file. `page` must be redacted before it is saved. */
export function writeResult(testId: string, result: SavedResult): void {
  const folder = runFolder();
  if (folder !== undefined) writeFileSync(path.join(folder, `${testId}.json`), JSON.stringify(result), 'utf8');
}

/** Undefined when there is no result yet, or when a worker is writing it at this moment. */
export function readResult(testId: string): SavedResult | undefined {
  const folder = runFolder();
  if (folder === undefined) return undefined;
  try {
    return JSON.parse(readFileSync(path.join(folder, `${testId}.json`), 'utf8')) as SavedResult;
  } catch {
    return undefined;
  }
}
