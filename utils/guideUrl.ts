/** A language folder in a guide address, for example en, zh-tw or pt_br. */
export const LANGUAGE_FOLDER = /^[a-z]{2}([-_][a-z]{2,4})?$/;

/**
 * Ignores harmless differences: letter case, a trailing slash and ".html". The long
 * /content/guide/ address in guide links opens the same page as the short public address.
 */
export function comparablePath(url: URL): string {
  return url.pathname.toLowerCase().replace(/^\/content\/guide\//, '/').replace(/\/$/, '').replace(/\.html$/, '');
}

/** The address shared by all topics of one guide in one language, for example /consumer/monitor/bl85t/en/. */
export function languageFolder(url: URL): string | undefined {
  const folders = comparablePath(url).split('/').slice(0, -1);
  const language = folders.findIndex((folder) => LANGUAGE_FOLDER.test(folder));
  return language === -1 ? undefined : `${folders.slice(0, language + 1).join('/')}/`;
}
