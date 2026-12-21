import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { redactText } from './redact';
import { runFolder } from './runFolder';

/** Longer than one automatic login can take. */
const OTHER_LOGIN_WAIT_MS = 90_000;

type Outcome = { result: 'signed-in' | 'manual' | 'failed'; message: string };

/**
 * Lets the workers of one run share whether the login works. Every test has its own browser session
 * and signs in by itself, but the password is first tried by one test only. The others use it only
 * after AEM accepted it, so a wrong password is sent once per run and cannot lock the account.
 * No credential, cookie or session is stored here, only the outcome.
 */
export class LoginGate {
  /** Why signing in already failed in this run, or undefined. */
  failure(): string | undefined {
    const outcome = this.read();
    return outcome?.result === 'failed' ? outcome.message : undefined;
  }

  /**
   * Undefined when this test may send the password now; it must then call `record`.
   * Otherwise the reason why it may not.
   */
  async whyNotNow(): Promise<string | undefined> {
    const folder = runFolder();
    if (folder === undefined) return 'the workers of this run could not agree on one login attempt';
    if (claim(path.join(folder, 'login-attempt'))) return undefined;

    const deadline = Date.now() + OTHER_LOGIN_WAIT_MS;
    let outcome = this.read();
    while (outcome === undefined && Date.now() < deadline) {
      await wait(500);
      outcome = this.read();
    }
    if (outcome?.result === 'signed-in') return undefined;
    return outcome?.message ?? 'the first automatic login of this run did not finish';
  }

  record(result: Outcome['result'], message = ''): void {
    const folder = runFolder();
    if (folder === undefined) return;
    writeFileSync(path.join(folder, 'login-outcome'), JSON.stringify({ result, message: redactText(message) }), 'utf8');
  }

  private read(): Outcome | undefined {
    const file = path.join(runFolder() ?? '', 'login-outcome');
    if (runFolder() === undefined || !existsSync(file)) return undefined;
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Outcome;
    } catch {
      return undefined;
    }
  }
}

/** Creates the file only if it does not exist, so exactly one worker succeeds. */
function claim(file: string): boolean {
  try {
    closeSync(openSync(file, 'wx'));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}
