import { config } from 'dotenv';
import path from 'node:path';
import { TEST_AUTHOR_ORIGIN } from './urlList';

export interface LoginSettings {
  /** The approved login origin; undefined when it is missing or not allowed. */
  origin?: string;
  /** Why there is no approved origin. */
  originProblem: string;
  /** Set only when both the user name and the password may be used. */
  credentials?: { username: string; password: string };
  /** Why there are no credentials. */
  credentialsProblem: string;
}

const ENV_FILE = path.resolve(__dirname, '..', '.env');

/** Unchanged values from .env.example count as missing. */
const PLACEHOLDERS = ['your-aem-username', 'your-aem-password'];

/** Reads .env. No message contains a value from the file. */
export function readLoginSettings(file: string = ENV_FILE): LoginSettings {
  // A private object is used instead of process.env, which Edge and other programs would inherit.
  const values: Record<string, string> = {};
  config({ path: file, processEnv: values, quiet: true });
  const read = (name: string) => {
    const value = values[name] ?? '';
    return PLACEHOLDERS.includes(value) ? '' : value;
  };

  const username = read('AEM_USERNAME');
  const password = read('AEM_PASSWORD');
  return {
    ...readOrigin(read('AEM_LOGIN_ORIGIN').trim()),
    credentialsProblem: 'AEM_USERNAME or AEM_PASSWORD is not set in the .env file',
    ...(username !== '' && password !== '' && { credentials: { username, password } }),
  };
}

/**
 * The origin must be set on purpose, so a user name and password saved for
 * another server are never sent to Test Author.
 */
function readOrigin(value: string): Pick<LoginSettings, 'origin' | 'originProblem'> {
  if (value === '') return { originProblem: 'AEM_LOGIN_ORIGIN is not set in the .env file' };
  if (value !== TEST_AUTHOR_ORIGIN && value !== `${TEST_AUTHOR_ORIGIN}/`) {
    return { originProblem: `AEM_LOGIN_ORIGIN in the .env file must be ${TEST_AUTHOR_ORIGIN}` };
  }
  return { origin: TEST_AUTHOR_ORIGIN, originProblem: '' };
}
