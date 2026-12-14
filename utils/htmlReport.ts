import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { URL_RULES, type AssetStatus } from './assetRules';
import {
  allPages,
  incompleteReason,
  isComplete,
  isWebUrl,
  pageStatus,
  type FoundAsset,
  type PageResult,
  type RunResult,
  type Traversal,
} from './report';

export const REPORT_FILE = path.resolve(__dirname, '..', 'reports', 'dynamic-media-report.html');

/** One asset together with the guide it belongs to. */
interface Check {
  guide: PageResult;
  asset: FoundAsset;
}

/** Writes the report. It is called after every page, so an interrupted run still has one. */
export function saveReport(run: RunResult, file: string = REPORT_FILE): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, renderReport(run), 'utf8');
}

function renderReport(run: RunResult): string {
  const guides = allPages(run);
  const complete = isComplete(run);
  const checks = guides.flatMap((guide) => guide.assets.map((asset) => ({ guide, asset })));

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Dynamic Media report${complete ? '' : ' (incomplete)'}</title>
<style>${STYLES}</style>
<script>
  // Replace any preview the browser cannot load with a short message.
  addEventListener('error', function (event) {
    if (!(event.target instanceof HTMLImageElement)) return;
    var text = document.createElement('span');
    text.className = 'muted';
    text.textContent = 'Preview unavailable';
    event.target.replaceWith(text);
  }, true);
</script>
</head>
<body>
<h1>Dynamic Media report</h1>
${complete ? '' : `<p class="banner"><strong>INCOMPLETE REPORT.</strong> ${escape(incompleteReason(run))} Results collected so far are shown below.</p>`}
${renderSummary(guides, checks)}
${renderFailed(checks)}
${renderPassed(guides)}
${renderUnverified(checks)}
${renderCoverage(guides)}
${renderRunDetails(run)}
</body>
</html>
`;
}

function renderSummary(guides: PageResult[], checks: Check[]): string {
  const count = (pdf: boolean, status: AssetStatus) =>
    checks.filter(({ asset }) => isPdf(asset) === pdf && asset.status === status).length;
  const notOpened = guides.filter((guide) => guide.problem !== undefined);
  const visited = guides.reduce((total, guide) => total + (guide.traversal?.steps.length ?? 0), 0);
  const blocked = guides.flatMap((guide) => guide.traversal?.steps ?? []).filter((step) => step.result === 'BLOCKED');
  const contents = guides.flatMap((guide) => guide.traversal?.contents ?? []);
  const listed = contents.reduce((total, toc) => total + toc.total, 0);
  const missed = contents.reduce((total, toc) => total + toc.missed.length + toc.beforeStart.length, 0);
  const issues = guides.reduce((total, guide) => total + guide.coverageIssues.length, 0);

  return `<section id="summary">
<h2>Summary</h2>
${notOpened.map((guide) => `<p class="banner"><strong>${escape(pageStatus(guide))}:</strong> ${link(guide.pageUrl)} ${escape(guide.problem?.reason ?? '')}</p>`).join('\n')}
<h3>Asset results</h3>
<dl class="summary">
  <dt>Image checks</dt><dd>${count(false, 'PASS')} passed, ${count(false, 'FAIL')} failed</dd>
  <dt>PDF checks</dt><dd>${count(true, 'PASS')} passed, ${count(true, 'FAIL')} failed</dd>
  <dt>Unverified checks</dt><dd>${count(false, 'UNVERIFIED')} image(s), ${count(true, 'UNVERIFIED')} PDF(s)</dd>
  <dt>Missing or unresolved URLs</dt><dd>${count(false, 'ERROR')} image(s), ${count(true, 'ERROR')} PDF(s)</dd>
</dl>
<h3>Topic coverage</h3>
<dl class="summary">
  <dt>Guides checked</dt><dd>${guides.length - notOpened.length} of ${guides.length}</dd>
  <dt>Topics visited</dt><dd>${visited}</dd>
  <dt>Blocked topics</dt><dd>${blocked.length === 0 ? 'None' : blocked.length}</dd>
  <dt>Table of contents</dt><dd>${contents.length === 0 ? 'Not compared' : `${listed - missed} of ${listed} listed topics visited${contents.length < guides.length ? `, compared for ${contents.length} of ${guides.length} guides` : ''}`}</dd>
  <dt>Coverage issues</dt><dd>${issues === 0 ? 'None' : issues}</dd>
</dl>
</section>`;
}

function renderRunDetails(run: RunResult): string {
  return `<section id="details">
<h2>Run details</h2>
<dl class="summary">
  <dt>Started</dt><dd>${escape(run.startedAt.toLocaleString())}</dd>
  <dt>Finished</dt><dd>${escape(run.finishedAt?.toLocaleString() ?? 'Not finished')}</dd>
  <dt>Image and PDF rules</dt><dd>${Object.entries(URL_RULES).map(([name, text]) => `<strong>${escape(name)}:</strong> ${escape(text)}`).join('<br>')}<br>Any other URL fails.</dd>
</dl>
</section>`;
}

function renderFailed(checks: Check[]): string {
  const failed = checks.filter(({ asset }) => asset.status === 'FAIL');
  return `<section id="failed">
<h2>${badge('FAIL')} Failed Checks (${failed.length})</h2>
${renderProblemTables(failed, 'failures', 'Failure reason', checks.length > 0)}
</section>`;
}

function renderUnverified(checks: Check[]): string {
  const errors = checks.filter(({ asset }) => asset.status === 'ERROR');
  const unverified = checks.filter(({ asset }) => asset.status === 'UNVERIFIED');
  return `<section id="unverified">
<h2>${badge('ERROR')} Missing or Unresolved URLs (${errors.length})</h2>
${renderProblemTables(errors, 'URL errors', 'Error reason', checks.length > 0)}
<h2>${badge('UNVERIFIED')} Unverified Checks (${unverified.length})</h2>
${renderProblemTables(unverified, 'unverified checks', 'Why it is unverified', checks.length > 0)}
</section>`;
}

/** Separate image and PDF tables, used for every kind of problem. */
function renderProblemTables(checks: Check[], what: string, reason: string, anyChecked: boolean): string {
  const images = checks.filter(({ asset }) => !isPdf(asset));
  const pdfs = checks.filter(({ asset }) => isPdf(asset));
  const none = (kind: string) => `<p>No ${kind} ${what}${anyChecked ? '' : ', because nothing was checked'}</p>`;

  const imageRows = images.map(({ guide, asset }) => [
    escape(guideName(guide)),
    escape(asset.topic?.heading ?? 'Unknown'),
    link(asset.topic?.url ?? ''),
    renderImageName(asset),
    renderPreview(asset),
    link(asset.url),
    escape(asset.issue),
  ]);
  const pdfRows = pdfs.map(({ guide, asset }) => [
    escape(guideName(guide)),
    link(guide.pageUrl),
    asset.topic === undefined
      ? '<span class="muted">Not found on any visited topic</span>'
      : `${escape(asset.topic.heading)}<br>${link(asset.topic.url)}`,
    link(asset.url),
    escape(asset.issue),
  ]);

  return `<h3>Images</h3>
${images.length === 0 ? none('image') : renderTable(['Guide name', 'Topic heading', 'Topic page URL', 'Image description or filename', 'Image preview', 'Image URL', reason], imageRows)}
<h3>PDFs</h3>
${pdfs.length === 0 ? none('PDF') : renderTable(['Guide name', 'Guide URL', 'Page where the PDF link was found', 'PDF URL', reason], pdfRows)}`;
}

function renderPassed(guides: PageResult[]): string {
  const passed = guides
    .map((guide) => ({ guide, assets: guide.assets.filter((asset) => asset.status === 'PASS') }))
    .filter(({ assets }) => assets.length > 0);
  const total = passed.reduce((sum, { assets }) => sum + assets.length, 0);

  return `<section id="passed">
<h2>${badge('PASS')} Passed Checks (${total})</h2>
${passed.length === 0 ? '<p>No passed checks</p>' : ''}
${passed
  .map(
    ({ guide, assets }) => `<details${passed.length === 1 ? ' open' : ''}>
<summary><strong>${escape(guideName(guide))}</strong>: ${assets.length} passed</summary>
<div class="group">
<p>Guide: ${link(guide.pageUrl)}</p>
${groupByTopic(assets).map(renderPassedTopic).join('\n')}
</div>
</details>`,
  )
  .join('\n')}
</section>`;
}

function renderPassedTopic(assets: FoundAsset[]): string {
  const images = assets.filter((asset) => !isPdf(asset));
  const pdfs = assets.filter(isPdf);
  const counts = [
    images.length > 0 ? `${images.length} image(s)` : '',
    pdfs.length > 0 ? `${pdfs.length} PDF(s)` : '',
  ].filter((text) => text !== '');
  const topic = assets[0]?.topic;

  return `<details>
<summary>${escape(topic?.heading ?? 'Unknown topic')}: ${counts.join(', ')}</summary>
<div class="group">
<p>Topic page: ${link(topic?.url ?? '')}</p>
${images.length === 0 ? '' : renderTable(['Image description or filename', 'Image preview', 'Image URL', 'Rule matched'], images.map((asset) => [renderImageName(asset), renderPreview(asset), link(asset.url), escape(asset.rule ?? 'None')]))}
${pdfs.length === 0 ? '' : renderTable(['PDF link', 'PDF URL', 'Rule matched'], pdfs.map((asset) => [escape(asset.description || 'No label'), link(asset.url), escape(asset.rule ?? 'None')]))}
</div>
</details>`;
}

/** Keeps the visiting order. Topics are told apart by URL and heading, because either can repeat. */
function groupByTopic(assets: FoundAsset[]): FoundAsset[][] {
  const groups = new Map<string, FoundAsset[]>();
  for (const asset of assets) {
    const key = `${asset.topic?.url}\n${asset.topic?.heading}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [asset]);
    else group.push(asset);
  }
  return [...groups.values()];
}

function renderCoverage(guides: PageResult[]): string {
  return `<section id="coverage">
<h2>Topic Coverage</h2>
${guides.map(renderGuideCoverage).join('\n')}
</section>`;
}

function renderGuideCoverage(guide: PageResult): string {
  return `<h3>${badge(pageStatus(guide))} ${escape(guideName(guide))}</h3>
<p>Guide: ${link(guide.pageUrl)}</p>
${guide.problem === undefined ? '' : `<p class="banner"><strong>${escape(guide.problem.status)}:</strong> ${escape(guide.problem.reason)}. ${guide.assets.length === 0 ? 'No assets were checked in this guide.' : 'Results collected before that are shown above.'}</p>`}
${guide.coverageIssues.map((issue) => `<p class="banner"><strong>Coverage issue:</strong> ${escape(issue)}</p>`).join('\n')}
${guide.traversal === undefined ? '' : renderTraversal(guide.traversal)}
${renderExcluded(guide)}`;
}

function renderTraversal(traversal: Traversal): string {
  const blocked = traversal.steps.filter((step) => step.result === 'BLOCKED');
  const rows = traversal.steps.map(
    (step) =>
      `<tr><td>${step.step}</td><td>${escape(step.heading)}</td><td class="url">${link(step.url)}</td><td>${escape(step.reachedBy)}</td><td>${step.imageCount}</td><td>${badge(step.result)}</td></tr>`,
  );
  return `${blocked.map((step) => `<p class="banner"><strong>Blocked topic:</strong> ${escape(step.heading)}: ${escape(step.blockedReason ?? '')}. It was not scanned.</p>`).join('\n')}
<p>Images were scanned only inside <code>${escape(traversal.container)}</code>.</p>
<div class="scroll"><table>
<thead><tr><th>Step</th><th>Topic heading</th><th>Page URL</th><th>How it was reached</th><th>Image count</th><th>Result</th></tr></thead>
<tbody>
${rows.join('\n')}
</tbody></table></div>
<p><strong>${traversal.complete ? 'Stopped at the end' : 'Stopped early'}:</strong> ${escape(traversal.stopReason ?? 'The run was interrupted, or is still in progress')}.</p>
${renderContents(traversal)}`;
}

function renderContents({ contents, steps, complete, stopReason }: Traversal): string {
  if (contents === undefined) {
    if (!complete && stopReason === undefined) return '';
    return `<p>${steps.length} topic(s) were visited through Next topic. The guide has no reliable table of contents to compare with, so this does not prove that every topic was covered.</p>`;
  }
  const { total, missed, beforeStart, notListed } = contents;
  const list = (title: string, items: { title: string; url: string }[]) =>
    items.length === 0
      ? ''
      : `<p><strong>${escape(title)} (${items.length}):</strong></p><ul>${items.map((item) => `<li>${escape(item.title)}: <span class="url">${link(item.url)}</span></li>`).join('')}</ul>`;
  return `<p><strong>Table of contents:</strong> ${total - missed.length - beforeStart.length} of ${total} listed topics were visited.</p>
${list('Missed topics', missed)}
${list('Topics before the starting URL, not reachable with Next topic', beforeStart)}
${list('Visited topics that the table of contents does not list', notListed)}`;
}

function guideName(guide: PageResult): string {
  return guide.guideName ?? guide.traversal?.steps[0]?.heading ?? 'Unknown guide';
}

function isPdf(asset: FoundAsset): boolean {
  return asset.type === 'Download PDF';
}

/** The description and the filename, so an image can be identified even without a preview. */
function renderImageName(asset: FoundAsset): string {
  const names = [...new Set([asset.description, fileName(asset.url)])].filter((name) => name !== '');
  const [first = 'No description or filename', second] = names;
  const background = asset.type === 'Background image' ? '<br><span class="muted">Background image</span>' : '';
  return `${escape(first)}${second === undefined ? '' : `<br><span class="muted">${escape(second)}</span>`}${background}`;
}

function fileName(url: string): string {
  if (!isWebUrl(url)) return '';
  // AEM adds the rendition after the file: photo.png/_jcr_content/renditions/original
  const [file = ''] = new URL(url).pathname.split(/\/(?:_jcr_content|jcr:content)\//);
  const name = file.split('/').at(-1) ?? '';
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** The preview is loaded from the original address. No image is copied into the report. */
function renderPreview(asset: FoundAsset): string {
  return isWebUrl(asset.url)
    ? `<img src="${escape(asset.url)}" alt="" loading="lazy">`
    : '<span class="muted">Preview unavailable</span>';
}

/** The cells must already be safe HTML. */
function renderTable(headings: string[], rows: string[][]): string {
  return `<div class="scroll"><table>
<thead><tr>${headings.map((heading) => `<th>${escape(heading)}</th>`).join('')}</tr></thead>
<tbody>
${rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('\n')}
</tbody></table></div>`;
}

function renderExcluded(page: PageResult): string {
  if (page.excluded.length === 0) return '';
  const items = page.excluded.map((item) => `<li>${escape(item.reason)}${item.count > 1 ? `, found ${item.count} times` : ''}: <span class="url">${link(item.url)}</span></li>`);
  return `<details><summary>${page.excluded.length} different image(s) inside the topic area excluded as shared UI</summary><ul>${items.join('')}</ul></details>`;
}

function badge(status: string): string {
  const kind = status === 'PASS' ? 'pass' : ['UNVERIFIED', 'NOT CHECKED', 'NO IMAGES'].includes(status) ? 'warn' : 'fail';
  return `<span class="badge ${kind}">${escape(status)}</span>`;
}

function link(url: string): string {
  if (url === '') return '<span class="muted">No URL</span>';
  if (!isWebUrl(url)) return escape(url.length > 120 ? `${url.slice(0, 120)}...` : url);
  return `<a class="url" href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(url)}</a>`;
}

/** Page text is untrusted, so it must never be read as HTML. */
function escape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const STYLES = `
  :root { color-scheme: light dark; --line: light-dark(#d5d9df, #444a52); --soft: light-dark(#f5f6f8, #23272c); }
  body { font: 15px/1.5 "Segoe UI", sans-serif; margin: 2rem auto; padding: 0 1.5rem; max-width: 1400px; }
  h3 { font-size: 1rem; margin-top: 1.5rem; }
  h2 { font-size: 1.05rem; overflow-wrap: anywhere; }
  section { border-top: 1px solid var(--line); margin-top: 2rem; padding-top: .5rem; }
  .summary { display: grid; grid-template-columns: max-content 1fr; gap: .25rem 1.5rem; }
  .summary dt { font-weight: 600; } .summary dd { margin: 0; overflow-wrap: anywhere; }
  .scroll { overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; min-width: 900px; }
  th, td { border: 1px solid var(--line); padding: .5rem .6rem; text-align: left; vertical-align: top; }
  th { background: var(--soft); }
  td img { display: block; max-width: 160px; max-height: 110px; background: #fff; }
  .url { overflow-wrap: anywhere; } td:has(> .url) { min-width: 200px; }
  .muted { color: light-dark(#5c6570, #a4adb8); }
  .banner { border-left: 4px solid #b26a00; background: var(--soft); padding: .6rem .9rem; overflow-wrap: anywhere; }
  .badge { display: inline-block; padding: 0 .5rem; border-radius: 4px; color: #fff; font-size: .8rem; font-weight: 600; white-space: nowrap; }
  .pass { background: #1c7a3e; } .fail { background: #b3261e; } .warn { background: #8a5300; }
  details { margin-top: .6rem; } summary { cursor: pointer; }
  .group { margin: .25rem 0 1rem .4rem; padding-left: 1rem; border-left: 2px solid var(--line); }
`;
