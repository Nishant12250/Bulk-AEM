import type { ImageInfo } from '../utils/assetRules';

/**
 * Reads every <img> and CSS background image, and says which ones are shared page UI.
 *
 * This function runs inside the browser page, so it must not use anything
 * defined outside itself. It only reads the page.
 *
 * An image is treated as guide content unless its location shows otherwise.
 * Everything excluded is listed in the report, so a wrong exclusion is visible.
 * Names such as "logo" are not used: the guide gives them to ordinary product images.
 */
export function readImages(elements: Element[]): ImageInfo[] {
  const MAIN = 'main, [role="main"], article';
  const SMALL = 64;

  // Class names are compared word by word: "siteHeader__logo" becomes "site-header-logo".
  const PREFIX =
    '(?:(?:cmp|site|page|guide|header|footer|top|global|icon|btn|button|tool|tools|toolbar|nav|benq|main|mobile|desktop|js|c|m)-){0,2}';
  const SUFFIX =
    '(?:-(?:box|bar|icon|icons|btn|button|buttons|form|input|field|container|wrapper|wrap|inner|top|bottom|left|right|content|switch|switcher|select|selector|nav|menu|list|item|link|links|dropdown|picker|tool|tools|component|section|panel|widget|media|logo|image|img))*';
  const named = (words: string) => new RegExp(`^${PREFIX}(?:${words})${SUFFIX}$`);
  const AREA = named('header|footer|navbar|nav|navigation|sidenav|topnav|menu|megamenu|offcanvas|sidebar|toc');
  const SITE_AREA = /^(site|global|main|top)-(header|footer|nav|navigation|menu)(-|$)/;
  const WIDGET = named(
    'breadcrumbs?|language|languages|languagenavigation|lang|locale|search|share|sharing|social|print|feedback|rating|helpful|cookie|cookies|consent|onetrust',
  );
  const PRINT_UTILITY = /(^|-)(no|d|hidden|visible)-print|print-(none|hide|hidden|only|block)/;
  const CONTROL_LABEL =
    /^(print|share|search|feedback|language|home|menu|close|facebook|twitter|x|youtube|linkedin|instagram|whatsapp|line|weibo|e-?mail|copy link|like|dislike|yes|no)\b/i;

  const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
  const classWords = (el: Element) =>
    clean(el.getAttribute('class'))
      .split(' ')
      .map((word) =>
        word
          .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
          .toLowerCase()
          .replace(/[-_]+/g, '-'),
      )
      .filter((word) => word !== '' && !PRINT_UTILITY.test(word));
  const parentOf = (el: Element): Element | null => {
    if (el.parentElement !== null) return el.parentElement;
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };

  /** Why an image at this place is shared UI, or an empty string for guide content. */
  const sharedUiReason = (start: Element | null, width: number, height: number): string => {
    const isSmall = width > 0 && height > 0 && width <= SMALL && height <= SMALL;
    let reason = '';

    for (let node = start; node !== null && node !== document.body; node = parentOf(node)) {
      const tag = node.tagName.toLowerCase();
      const role = node.getAttribute('role') ?? '';

      // An icon inside instruction text is guide content, even if it is called "icon-print".
      if (['p', 'td', 'figure', 'ol', 'dd'].includes(tag)) reason = '';

      if (tag === 'nav' || role === 'navigation') return 'navigation';
      if (tag === 'search' || role === 'search') return 'search';
      if (role === 'banner' || role === 'contentinfo') return 'page header or footer';
      if ((tag === 'header' || tag === 'footer') && node.closest(MAIN) === null) return `page ${tag}`;

      const isButton = tag === 'button' || tag === 'summary' || role === 'button';
      if (isButton && isSmall) return 'icon on a button';
      if (tag === 'a' && isSmall) {
        const label =
          clean(node.getAttribute('aria-label')) ||
          clean(node.getAttribute('title')) ||
          clean(node.textContent) ||
          clean(node.querySelector('img')?.alt);
        if (label.length <= 30 && CONTROL_LABEL.test(label)) return `"${label}" control`;
      }

      if (reason !== '') continue;
      // A wrapper around the whole guide is never a shared component, whatever its class is.
      if (node.querySelector(MAIN) !== null) continue;
      const insideMain = node.closest(MAIN) !== null;
      const words = classWords(node);
      const area = words.find((word) => (insideMain ? SITE_AREA : AREA).test(word));
      const widget = words.find((word) => WIDGET.test(word));
      const match = area ?? (node.querySelector('h1') === null ? widget : undefined);
      if (match !== undefined) reason = `shared component "${match}"`;
    }
    return reason;
  };

  const absolute = (value: string, el: Element): string => {
    const first = clean(value).split(/,?\s/)[0] ?? '';
    try {
      return first === '' ? '' : new URL(first, el.baseURI).href;
    } catch {
      return '';
    }
  };
  const firstAttribute = (el: Element, names: string[]): string =>
    names.map((name) => el.getAttribute(name) ?? '').find((value) => value.trim() !== '') ?? '';

  /** URLs in a CSS background-image value; for image-set() only the one the browser picks. */
  const backgroundUrls = (css: string): string[] => {
    const urls: string[] = [];
    const withoutSets = css.replace(/(?:-webkit-)?image-set\(((?:url\("(?:[^"\\]|\\.)*"\)|[^()]|\([^()]*\))*)\)/g, (_all, body: string) => {
      const options = [...body.matchAll(/url\("((?:[^"\\]|\\.)*)"\)\s*([\d.]+)?/g)]
        .map((match) => ({ url: match[1] ?? '', scale: Number(match[2] ?? 1) }))
        .sort((a, b) => a.scale - b.scale);
      const chosen = options.find((option) => option.scale >= devicePixelRatio) ?? options.at(-1);
      if (chosen !== undefined) urls.push(chosen.url);
      return '';
    });
    for (const match of withoutSets.matchAll(/url\("((?:[^"\\]|\\.)*)"\)/g)) urls.push(match[1] ?? '');
    return urls.map((url) => url.replace(/\\(.)/g, '$1')).filter((url) => url !== '');
  };

  const images: ImageInfo[] = [];
  for (const el of elements) {
    if (el instanceof HTMLImageElement) {
      const lazyNames = ['data-src', 'data-lazy-src', 'data-lazy', 'data-original', 'data-srcset'];
      const lazySource = el.parentElement?.querySelector(':scope > source[data-srcset]');
      let pending =
        firstAttribute(el, lazyNames) ||
        (el.parentElement instanceof HTMLPictureElement ? (lazySource?.getAttribute('data-srcset') ?? '') : '');
      if (pending === '' && el.currentSrc === '') pending = firstAttribute(el, ['src', 'srcset']);

      const box = el.getBoundingClientRect();
      const width = box.width || el.naturalWidth;
      const height = box.height || el.naturalHeight;

      let sharedUi = sharedUiReason(parentOf(el), width, height);
      if (sharedUi === '' && pending === '' && el.naturalWidth === 1 && el.naturalHeight === 1) {
        sharedUi = 'invisible 1x1 tracking image';
      }

      images.push({
        type: 'Image',
        url: el.currentSrc,
        pendingUrl: absolute(pending, el),
        description: clean(el.alt).slice(0, 200),
        loadState: !el.complete ? 'loading' : el.naturalWidth > 0 && el.naturalHeight > 0 ? 'loaded' : 'failed',
        sharedUi,
      });
      continue;
    }

    for (const pseudo of [null, '::before', '::after']) {
      const style = getComputedStyle(el, pseudo);
      if (pseudo !== null && (style.content === 'none' || style.content === 'normal')) continue;

      let urls = style.backgroundImage === 'none' ? [] : backgroundUrls(style.backgroundImage);
      let pending = '';
      if (urls.length === 0 && pseudo === null) {
        const lazy = firstAttribute(el, ['data-bg', 'data-background', 'data-background-image']);
        if (!/[/.]/.test(lazy)) continue;
        pending = absolute(lazy.replace(/^url\(["']?|["']?\)$/g, ''), el);
        urls = [''];
      }
      if (urls.length === 0) continue;

      const box = el.getBoundingClientRect();
      const width = pseudo === null ? box.width : parseFloat(style.width) || 0;
      const height = pseudo === null ? box.height : parseFloat(style.height) || 0;
      const sharedUi = el === document.body ? 'page background' : sharedUiReason(el, width, height);
      for (const url of urls) {
        images.push({
          type: 'Background image',
          url,
          pendingUrl: pending,
          description: clean(el.getAttribute('aria-label') ?? el.getAttribute('title')).slice(0, 200),
          loadState: 'unknown',
          sharedUi,
        });
      }
    }
  }
  return images;
}

/**
 * Describes what the topic shows besides its heading. Runs inside the browser page and only reads it.
 * Hidden text, for example in a closed accordion, still counts as content.
 * Returns an empty `content` only when nothing meaningful is there.
 */
export function readTopicBody(
  container: Element,
  { heading, body }: { heading: string; body: string },
): { headingVisible: boolean; content: string } {
  // Shared page UI inside the topic area, which is the same on every topic.
  const SHARED_UI =
    'script, style, template, noscript, button, [role="button"], nav, [role="navigation"], [role="toolbar"], .cmp-breadcrumb, .topic-renderer__toolbar';
  const MEDIA = 'img, picture, svg, video, audio, iframe, object, embed, canvas, input[type="image"]';

  const title = container.querySelector(heading);
  const headingVisible = title !== null && (title.textContent ?? '').trim() !== '' && title.checkVisibility();
  const area = container.querySelector(body);
  if (area === null) return { headingVisible, content: 'the topic body area was not found' };

  const counts = (el: Element) => el.closest(SHARED_UI) === null && (title === null || !title.contains(el));
  const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = (node.textContent ?? '').replace(/[\s ​-‍﻿]+/g, ' ').trim();
    if (text !== '' && node.parentElement !== null && counts(node.parentElement)) {
      return { headingVisible, content: `text "${text.slice(0, 40)}"` };
    }
  }
  if ([...area.querySelectorAll('a[href]')].some(counts)) return { headingVisible, content: 'a link' };
  if ([...area.querySelectorAll(MEDIA)].some(counts)) return { headingVisible, content: 'an image or other media' };
  return { headingVisible, content: '' };
}
