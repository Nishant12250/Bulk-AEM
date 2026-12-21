import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { URL_RULES, type AssetStatus } from './assetRules';
import { FAILURE_REASONS } from './availability';
import { excelFile } from './excelReport';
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
import {
  ASSET_SECTIONS,
  countOf,
  details,
  failureReason,
  isPdf,
  type AssetSection,
  type Check,
} from './reportSections';
import { siteName } from './sites';

/**
 * Writes the report of this run. It is called only in Playwright's main process, at regular times and
 * at the end, so an interrupted run still has a report. Every run has its own file.
 */
export function saveReport(run: RunResult, file: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, renderReport(run, path.basename(file)), 'utf8');
}

function renderReport(run: RunResult, fileName: string): string {
  const guides = allPages(run);
  const complete = isComplete(run);
  const checks = guides.flatMap((guide) => guide.assets.map((asset) => ({ site: guide, asset })));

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
${renderSites(guides)}
${renderReasons(checks)}
${ASSET_SECTIONS.map((section) => renderSection(section, checks)).join('\n')}
${renderPassed(guides)}
${renderCoverage(guides)}
${renderHeadingOnly(guides)}
${renderRunDetails(run, complete, fileName)}
</body>
</html>
`;
}

function renderSummary(guides: PageResult[], checks: Check[]): string {
  const count = (pdf: boolean, status: AssetStatus) =>
    checks.filter(({ asset }) => isPdf(asset) === pdf && asset.status === status).length;
  const notOpened = guides.filter((guide) => guide.problem !== undefined);
  const visited = guides.reduce((total, guide) => total + (guide.traversal?.steps.length ?? 0), 0);
  const opened = guides.filter((guide) => guide.traversal !== undefined);
  const confirmed = opened.filter((guide) => guide.traversal?.firstTopic?.confirmed);
  const blocked = guides.flatMap((guide) => guide.traversal?.steps ?? []).filter((step) => step.result === 'BLOCKED');
  const contents = guides.flatMap((guide) => guide.traversal?.contents ?? []);
  const listed = contents.reduce((total, toc) => total + toc.total, 0);
  const missed = contents.reduce((total, toc) => total + toc.missed.length + toc.beforeStart.length, 0);
  const skipped = contents.reduce((total, toc) => total + toc.beforeStart.length, 0);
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
  <dt>First topic confirmed</dt><dd>${confirmed.length} of ${opened.length} opened guides</dd>
  <dt>Topics visited</dt><dd>${visited}</dd>
  <dt>Blocked topics</dt><dd>${blocked.length === 0 ? 'None' : blocked.length}</dd>
  <dt>Table of contents</dt><dd>${contents.length === 0 ? 'Not compared' : `${listed - missed} of ${listed} listed topics visited${contents.length < guides.length ? `, compared for ${contents.length} of ${guides.length} guides` : ''}`}</dd>
  <dt>Topics skipped before the starting topic</dt><dd>${contents.length === 0 ? 'Not compared' : skipped === 0 ? 'None' : skipped}</dd>
  <dt>Coverage issues</dt><dd>${issues === 0 ? 'None' : issues}</dd>
</dl>
</section>`;
}

function renderRunDetails(run: RunResult, complete: boolean, fileName: string): string {
  return `<section id="details">
<h2>Run details</h2>
<dl class="summary">
  <dt>Run result</dt><dd>${complete ? 'Complete' : '<strong>Partial: this run did not finish every guide</strong>'}</dd>
  <dt>Report file</dt><dd>${escape(fileName)}</dd>
  <dt>Excel file</dt><dd>${run.finishedAt === undefined ? 'Written when the run ends' : `<a href="${escape(excelFile(fileName))}">${escape(excelFile(fileName))}</a>`}</dd>
  <dt>Started</dt><dd>${escape(run.startedAt.toLocaleString())}</dd>
  <dt>Finished</dt><dd>${escape(run.finishedAt?.toLocaleString() ?? 'Not finished')}</dd>
  <dt>Image and PDF rules</dt><dd>${Object.entries(URL_RULES).map(([name, text]) => `<strong>${escape(name)}:</strong> ${escape(text)}`).join('<br>')}<br>Any other URL fails.</dd>
  <dt>Image availability</dt><dd>A correct URL is not enough. The browser must really show the image. If it does not, the image is requested, and its HTTP status and content decide the reason.</dd>
  <dt>PDF availability</dt><dd>A correct URL is not enough. The PDF is opened with the test browser's session, and its content must start with %PDF-.</dd>
  <dt>Repeats</dt><dd>Each site is listed once. An asset is listed once for each topic it is on.</dd>
  <dt>Unverified</dt><dd>A timeout, network error, sign-in page, refused access or temporary server error (such as HTTP 503) prevented the check. Temporary problems are tried twice.</dd>
</dl>
</section>`;
}

/** Counts every problem by its reason. */
function renderReasons(checks: Check[]): string {
  const count = (reason: string, pdf: boolean, ...statuses: AssetStatus[]) =>
    String(
      checks.filter(
        ({ asset }) => asset.category === reason && isPdf(asset) === pdf && statuses.includes(asset.status),
      ).length,
    );
  const rows = FAILURE_REASONS.map((reason) => [
    escape(reason),
    count(reason, false, 'FAIL', 'ERROR'),
    count(reason, true, 'FAIL', 'ERROR'),
    count(reason, false, 'UNVERIFIED'),
    count(reason, true, 'UNVERIFIED'),
  ]);
  return `<section id="reasons">
<h2>Problems by Reason</h2>
${renderTable(['Reason', 'Images failed', 'PDFs failed', 'Images unverified', 'PDFs unverified'], rows)}
</section>`;
}

function renderSection(section: AssetSection, checks: Check[]): string {
  const listed = checks.filter(({ asset }) => section.includes(asset));
  return `<section id="${section.id}">
<h2>${badge(section.badge)} ${escape(section.title)} (${listed.length})</h2>
${section.repeated && listed.length > 0 ? '<p class="muted">These are also in Image Failures or PDF Failures. They are not counted twice.</p>' : ''}
${renderByReason(listed, section.none, checks.length > 0)}
</section>`;
}

/** One table per reason, always in the same order. */
function renderByReason(checks: Check[], none: string, anyChecked: boolean): string {
  if (checks.length === 0) return `<p>${none}${anyChecked ? '' : ', because nothing was checked'}</p>`;
  return FAILURE_REASONS.map((reason) => ({ reason, group: checks.filter(({ asset }) => asset.category === reason) }))
    .filter(({ group }) => group.length > 0)
    .map(({ reason, group }) => `<h3>${escape(reason)} (${group.length})</h3>\n${renderAssets(group)}`)
    .join('\n');
}

function renderAssets(checks: Check[]): string {
  const rows = checks.map(({ site, asset }) => [
    escape(siteName(site)),
    link(site.pageUrl),
    asset.topic === undefined
      ? '<span class="muted">Not found on any visited topic</span>'
      : `${escape(asset.topic.heading)}<br>${link(asset.topic.url)}`,
    `${renderAssetUrl(asset)}${isPdf(asset) ? '' : renderPreview(asset)}`,
    escape(asset.type),
    ...renderResults(asset),
    `<strong>${escape(failureReason(asset))}</strong><br>${escape(details(asset))}`,
    badge(asset.status),
  ]);
  return renderTable(
    ['Site name', 'Guide page URL', 'Topic name', 'Asset URL', 'Asset type', 'URL validation status', 'Actual availability', 'HTTP status', 'Failure reason', 'Final status'],
    rows,
  );
}

/** The URL check, the availability and the HTTP status, always as separate cells. */
function renderResults(asset: FoundAsset): string[] {
  const { availability } = asset;
  const why = availability.result === 'Not checked' ? `<br><span class="muted">${escape(availability.reason)}</span>` : '';
  return [
    badge(asset.urlCheck),
    `${escape(availability.result)}${why}`,
    availability.httpStatus === undefined ? '<span class="muted">None</span>' : String(availability.httpStatus),
  ];
}

function renderAssetUrl(asset: FoundAsset): string {
  const { finalUrl } = asset.availability;
  if (finalUrl === '' || finalUrl === asset.url) return link(asset.url);
  return `${link(asset.url)}<br><span class="muted">Final URL after redirects:</span> ${link(finalUrl)}`;
}

/** One row for every site, including those that were not opened. */
function renderSites(guides: PageResult[]): string {
  const kinds = [
    ['FAIL', 'failed'],
    ['ERROR', 'without a URL'],
    ['UNVERIFIED', 'unverified'],
    ['PASS', 'passed'],
  ] as const;
  const summary = (guide: PageResult, pdf: boolean) => {
    const found = kinds
      .map(([status, word]) => ({
        status,
        word,
        count: countOf(guide, pdf, status),
      }))
      .filter(({ count }) => count > 0);
    const [worst] = found;
    if (worst === undefined) return '<span class="muted">None checked</span>';
    return `${badge(worst.status)}<br>${found.map(({ count, word }) => `${count} ${word}`).join(', ')}`;
  };
  const other = (guide: PageResult) => {
    if (guide.problem !== undefined) return guide.problem.reason;
    return guide.coverageIssues.length === 0 ? 'None' : `${guide.coverageIssues.length} coverage issue(s), see Topic Coverage`;
  };
  const rows = guides.map((guide) => [
    escape(siteName(guide)),
    [guide.pageUrl, ...(guide.alsoListedAs ?? [])].map(link).join('<br><span class="muted">Also listed as:</span> '),
    badge(pageStatus(guide)),
    summary(guide, false),
    summary(guide, true),
    String(guide.traversal?.steps.length ?? 0),
    escape(other(guide)),
  ]);
  return `<section id="sites">
<h2>All Sites (${guides.length})</h2>
${rows.length === 0 ? '<p>No site was checked</p>' : renderTable(['Site name', 'Guide page URL', 'Site status', 'Images', 'Download PDF', 'Topics visited', 'Other problems'], rows)}
</section>`;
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
<summary><strong>${escape(siteName(guide))}</strong>: ${assets.length} passed</summary>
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
${images.length === 0 ? '' : renderTable(['Image description or filename', 'Image preview', 'Image URL', 'URL validation status', 'Actual availability', 'HTTP status', 'Rule matched', 'Final status'], images.map((asset) => [renderImageName(asset), renderPreview(asset), renderAssetUrl(asset), ...renderResults(asset), escape(asset.rule ?? 'None'), badge(asset.status)]))}
${pdfs.length === 0 ? '' : renderTable(['PDF link', 'PDF URL', 'URL validation status', 'Actual availability', 'HTTP status', 'Rule matched', 'Final status'], pdfs.map((asset) => [escape(asset.description || 'No label'), renderAssetUrl(asset), ...renderResults(asset), escape(asset.rule ?? 'None'), badge(asset.status)]))}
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

/** Information only. It is not a failure and is not in any count above. */
function renderHeadingOnly(guides: PageResult[]): string {
  const rows = guides.flatMap((guide) =>
    guide.headingOnly.map((topic) => [escape(siteName(guide)), escape(topic.title), link(topic.url)]),
  );
  const unconfirmed = guides.reduce((total, guide) => total + guide.headingOnlyUnconfirmed.length, 0);
  return `<section id="heading-only">
<h2>Heading-only Topics (${rows.length})</h2>
<p class="muted">For information only. These topics show a heading and nothing else, and the table of contents shows no child topics under them. They are not failures and are not counted anywhere else in this report.</p>
${rows.length === 0 ? '<p>No heading-only topics found.</p>' : renderTable(['Guide name', 'Topic heading', 'Page URL'], rows)}
${unconfirmed === 0 ? '' : `<p class="muted">${unconfirmed} other topic(s) show only a heading, but are not listed because the table of contents could not confirm that they have no child topics.</p>`}
</section>`;
}

function renderGuideCoverage(guide: PageResult): string {
  return `<h3>${badge(pageStatus(guide))} ${escape(siteName(guide))}</h3>
<p>Supplied URL: ${link(guide.pageUrl)}</p>
${renderFirstTopic(guide)}
${guide.problem === undefined ? '' : `<p class="banner"><strong>${escape(guide.problem.status)}:</strong> ${escape(guide.problem.reason)}. ${guide.assets.length === 0 ? 'No assets were checked in this guide.' : 'Results collected before that are shown above.'}</p>`}
${guide.coverageIssues.map((issue) => `<p class="banner"><strong>Coverage issue:</strong> ${escape(issue)}</p>`).join('\n')}
${guide.traversal === undefined ? '' : renderTraversal(guide.traversal)}
${renderExcluded(guide)}`;
}

function renderFirstTopic({ traversal }: PageResult): string {
  const first = traversal?.firstTopic;
  if (first === undefined) return '';
  const topic = first.url === undefined ? 'Not identified' : `${escape(first.title ?? '')}: ${link(first.url)}`;
  const status = first.confirmed ? 'Yes' : `No. First topic could not be verified: ${escape(first.reason ?? '')}`;
  return `<p>First topic: ${topic}</p>\n<p>First topic confirmed: <strong>${status}</strong></p>`;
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
<p><strong>${traversal.complete ? 'Stopped at the end' : traversal.firstTopic?.confirmed === false ? 'Incomplete, because the first topic was not verified. Stopped' : 'Stopped early'}:</strong> ${escape(traversal.stopReason ?? 'The run was interrupted, or is still in progress')}.</p>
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
  return `<p><strong>Table of contents:</strong> ${total - missed.length - beforeStart.length} of ${total} listed topics were visited. Topics skipped before the starting topic: ${beforeStart.length === 0 ? 'none' : beforeStart.length}.</p>
${list('Missed topics', missed)}
${list('Topics skipped before the starting topic', beforeStart)}
${list('Visited topics that the table of contents does not list', notListed)}`;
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
