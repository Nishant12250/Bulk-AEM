import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Assets here pass the client library URL rule on any site, so only their availability differs. */
const FOLDER = '/etc.clientlibs/guide/';
const LOGIN_PAGE = '/libs/granite/core/content/login.html';

/** 90 x 90 pixels, because the audit leaves out 1 x 1 tracking pixels. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAFoAAABaCAAAAAAdwx7eAAAAH0lEQVR42u3BAQ0AAADCoPdPbQ43oAAAAAAAAACAbwMf/gABIQ7XxgAAAABJRU5ErkJggg==',
  'base64',
);

type Answer = (response: ServerResponse, visit: number) => void;

const send =
  (status: number, type: string, body: string | Buffer): Answer =>
  (response) => {
    response.writeHead(status, { 'content-type': type });
    response.end(body);
  };
const redirect =
  (location: string): Answer =>
  (response) => {
    response.writeHead(302, { location });
    response.end();
  };

const ASSETS: Record<string, Answer> = {
  // Images
  'good.png': send(200, 'image/png', PNG),
  'good-background.png': send(200, 'image/png', PNG),
  'lazy.png': send(200, 'image/png', PNG),
  'moved.png': redirect(`${FOLDER}good.png`),
  'says-not-found.png': send(200, 'text/plain', 'Image not found'),
  'unable-to-find.png': send(403, 'text/plain', 'Unable to find image'),
  'missing.png': send(404, 'text/html', '<html><body>Gone</body></html>'),
  'page.png': send(200, 'text/html', '<!doctype html><html><body>Error<svg></svg></body></html>'),
  'empty.png': send(200, 'image/png', ''),
  'damaged.png': send(200, 'image/png', Buffer.concat([PNG.subarray(0, 8), Buffer.from('not image data')])),
  'broken-background.png': send(200, 'text/plain', 'Image not found'),
  'server-error.png': send(503, 'text/plain', 'Busy'),
  'refused.png': send(403, 'text/plain', 'Forbidden'),
  // Fails once, as in a short server problem.
  'recovers.png': (response, visit) =>
    (visit === 1 ? send(503, 'text/plain', 'Busy') : send(200, 'image/png', PNG))(response, visit),

  // PDFs
  'good.pdf': send(200, 'application/pdf', `%PDF-1.7\n${'x'.repeat(200_000)}`),
  'moved.pdf': redirect(`${FOLDER}good.pdf`),
  'says-not-found.pdf': send(200, 'text/plain', 'Image not found'),
  'missing.pdf': send(404, 'text/plain', 'Image not found'),
  'page.pdf': send(200, 'text/html', '<!doctype html><html><body>Error</body></html>'),
  'wrong-type.pdf': send(200, 'application/pdf', 'This is not a PDF'),
  'empty.pdf': send(200, 'application/pdf', ''),
  'login.pdf': redirect(LOGIN_PAGE),

  // Never answers.
  'slow.png': () => undefined,
  'slow.pdf': () => undefined,
  // The connection is closed without an answer.
  'cut.pdf': (response) => response.destroy(),
};

export interface FakeGuide {
  origin: string;
  /** The full address of an asset. */
  asset(name: string): string;
  /** How often an asset was requested. */
  visits(name: string): number;
  close(): Promise<void>;
}

/** Starts a guide whose topics have the given content and offer the given PDFs. The first topic is /guide/en/1.html. */
export async function startFakeGuide(topics: string[] = [], pdfs: string[] = []): Promise<FakeGuide> {
  const visits = new Map<string, number>();
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const count = (visits.get(path) ?? 0) + 1;
    visits.set(path, count);

    const topic = /^\/guide\/en\/(\d+)\.html$/.exec(path);
    const asset = path.startsWith(FOLDER) ? ASSETS[path.slice(FOLDER.length)] : undefined;
    if (topic !== null && topics[Number(topic[1]) - 1] !== undefined) {
      send(200, 'text/html; charset=utf-8', topicPage(topics, Number(topic[1]), pdfs))(response, count);
    } else if (path === LOGIN_PAGE) {
      send(200, 'text/html', '<form><input type="password"></form>')(response, count);
    } else if (asset !== undefined) {
      asset(response, count);
    } else {
      send(404, 'text/plain', 'Unknown')(response, count);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    origin,
    asset: (name) => `${origin}${FOLDER}${name}`,
    visits: (name) => visits.get(`${FOLDER}${name}`) ?? 0,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

export function img(name: string, extra = ''): string {
  return `<p><img alt="${name}" width="90" height="90" src="${FOLDER}${name}" ${extra}></p>`;
}

export function background(name: string): string {
  return `<div style="width:90px;height:90px;background-image:url(${FOLDER}${name})"></div>`;
}

/** The parts of a real guide page that the audit relies on. */
function topicPage(topics: string[], number: number, pdfs: string[]): string {
  const address = (topic: number) => `/guide/en/${topic}.html`;
  const contents = topics
    .map((_, index) => `<a class="cmp-navigation__item-link" href="${address(index + 1)}">Topic ${index + 1}</a>`)
    .join('');
  const previous = `<span class="prev-next-topic__pre-topic"><a href="${address(number - 1)}">Previous</a></span>`;
  const next = `<a href="${address(number + 1)}">Next topic</a>`;
  return `<!doctype html><html><body>
<div id="cmp-navigation-wrapper"><nav>${contents}</nav></div>
${pdfs.map((name) => `<button aria-label="Download PDF" data-href="${FOLDER}${name}">Download PDF</button>`).join('\n')}
<main id="section-topic"><h1 id="topic-title">Topic ${number}</h1>
<div class="topic-renderer__content"><p>Text of topic ${number}</p>${topics[number - 1]}</div></main>
<div class="prev-next-topic">${number > 1 ? previous : ''}
<div class="prev-next-topic__next-topic">${number < topics.length ? next : ''}</div></div>
</body></html>`;
}
