import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** The only site this project checks. */
export const TEST_AUTHOR_ORIGIN = 'https://testauthor.benq.com';

const MAX_PROBLEMS_SHOWN = 10;

export const URL_LIST_FILE = path.resolve(__dirname, '..', 'urls.txt');

/**
 * Reads urls.txt: one URL per line; blank lines and # comments are ignored.
 * Every line is checked before any page is opened, and all problems are reported together.
 */
export function readUrlList(file: string = URL_LIST_FILE): string[] {
  if (!existsSync(file)) {
    throw new Error(`URL list not found: ${file}`);
  }

  const urls = new Set<string>();
  const problems: string[] = [];
  const lines = readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);

  lines.forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) return;

    const problem = findProblem(line);
    if (problem !== undefined) {
      problems.push(`line ${index + 1}: ${problem}`);
      return;
    }
    const url = new URL(line);
    url.hash = '';
    urls.add(url.href);
  });

  if (problems.length > 0) {
    const shown = problems.slice(0, MAX_PROBLEMS_SHOWN).join('; ');
    const more = problems.length - MAX_PROBLEMS_SHOWN;
    throw new Error(
      `Configuration error in urls.txt, so no page was opened. ${shown}${more > 0 ? `; and ${more} more line(s)` : ''}`,
    );
  }
  if (urls.size === 0) {
    throw new Error(`No page URL found. Paste one into ${file} and save the file.`);
  }
  return [...urls];
}

/** Why a line is not a Test Author guide page. The line itself is not repeated, in case it holds a credential. */
function findProblem(line: string): string | undefined {
  if (!URL.canParse(line)) return 'not a full URL';
  const url = new URL(line);
  if (url.username !== '' || url.password !== '') return 'remove the user name and password';
  if (url.origin !== TEST_AUTHOR_ORIGIN) {
    const site = url.host === '' ? 'this' : `${url.protocol}//${url.host}`;
    return `${site} is not Test Author (${TEST_AUTHOR_ORIGIN})`;
  }
  if (url.pathname.startsWith('/editor.html/')) return 'remove "/editor.html" from the URL';
  if (!url.pathname.startsWith('/content/')) return 'the path must start with /content/';
  return undefined;
}
