// The live probe for mission 7's notice: which entry, inserted into
// YouTube's own feed data, does YouTube's own client draw as a visible line
// of text, and what does it do with an entry it does not know?
//
// No proxy and no plugin: Playwright's `page.route` stands in for the
// plugin. It fetches YouTube's real response, parses the feed (the
// `ytInitialData` assignment in the document, or the JSON of a
// `youtubei/v1/{search,next,browse}` call), inserts the candidate entries at
// the head of the first item list, re-serialises, and hands the page the
// result. The page is then searched for the sentence (in the DOM, visible,
// with a bounding box) and screenshotted.
//
// Politeness: every candidate goes into the same response, each with its
// own tag (`[doc:msg-simple]`, `[cont:own-section]`...), so that one load
// tests them all; the made-up renderer gets a load of its own, and the
// winner one more for a clean screenshot. A handful of loads per surface.
//
// Usage, from the repository root, inside the dev shell, with the egress
// proxy unset as mission 6's run did (YouTube is reached directly):
//
//   env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy \
//     node docs/agent-2026-11-13/live/notice-probe.mjs <surface> <variant>
//
//   surface: desktop-search | watch-next | mobile-search | desktop-grid |
//            mobile-grid | model (the grids: a channel's Videos tab, host
//            review H6-2, with the grid's own candidates)
//   variant: all (every candidate, tagged) | unknown (the made-up renderer
//            only) | none (nothing inserted: the console-error baseline) |
//            <candidate name> (that one alone, for the screenshot)
//
//   PROBE_OUT       record and raw dumps (default tmp/notice-probe)
//   PROBE_SHOTS     screenshots (default docs/agent-2026-11-13/shots)
//   PROBE_CHROMIUM  the browser (default /work/bin/pw-chromium)
//   PROBE_PLAYWRIGHT  the Playwright module, where this checkout has none
//                   (default src/typescript/markdown-editor/node_modules/playwright)

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.PROBE_PLAYWRIGHT || path.join(ROOT, 'src/typescript/markdown-editor/node_modules/playwright'),
);

const SURFACE = process.argv[2] || 'desktop-search';
const VARIANT = process.argv[3] || 'all';
const OUT = process.env.PROBE_OUT || path.join(ROOT, 'tmp/notice-probe');
const SHOTS = process.env.PROBE_SHOTS || path.join(HERE, '../shots');
const QUERY = 'sourdough bread recipe';
const QUERY2 = 'how to sharpen a kitchen knife';
const WATCH_ID = '6avJHaC3C2U';
const CHANNEL = '@NASA';
fs.mkdirSync(OUT, { recursive: true });

const DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const MOBILE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';

// ============================================================================
// The candidates
// ============================================================================

// The sentence the plugin would carry, with a tag saying which candidate
// and which response (`doc`, `cont`, `nav`) it came in.
const SENTENCE = 'ytfilter is off: icanhaz is not reachable.';
const said = (tag) => `${SENTENCE} [${tag}]`;
const runs = (text) => ({ runs: [{ text }] });

// Each candidate says where it goes: `item` at the head of the item list
// (next to the videos), `section` at the head of the list that holds the
// `itemSectionRenderer`s (where there is one).
const CANDIDATES = [
  { name: 'msg-simple', at: 'item', make: (t) => ({ messageRenderer: { text: { simpleText: said(t) } } }) },
  { name: 'msg-runs', at: 'item', make: (t) => ({ messageRenderer: { text: runs(said(t)) } }) },
  {
    name: 'own-section',
    at: 'section',
    make: (t) => ({ itemSectionRenderer: { contents: [{ messageRenderer: { text: runs(said(t)) } }] } }),
  },
  {
    // YouTube's own "No results found" entry has this shape (see `model`).
    name: 'bg-promo',
    at: 'item',
    make: (t) => ({
      backgroundPromoRenderer: { title: runs(said(t)), bodyText: runs('(body)') },
    }),
  },
  {
    name: 'info-panel',
    at: 'item',
    make: (t) => ({
      infoPanelContainerRenderer: {
        title: runs(said(t)),
        content: { infoPanelContentRenderer: { paragraphs: [runs(said(t) + ' (paragraph)')] } },
      },
    }),
  },
  {
    name: 'clarification',
    at: 'item',
    make: (t) => ({
      clarificationRenderer: { contentTitle: runs(said(t)), text: runs('(text)') },
    }),
  },
  {
    // YouTube's own "Showing results for ..." line (see `model`).
    name: 'showing-results-for',
    at: 'item',
    make: (t) => ({
      showingResultsForRenderer: {
        showingResultsFor: runs(said(t)),
        correctedQuery: runs(''),
        originalQuery: runs(''),
        searchInsteadFor: runs(''),
      },
    }),
  },
];
// In a rich grid (a channel's Videos tab, the home feed) every element of
// the list is wrapped: `richItemRenderer` for a cell, `richSectionRenderer`
// for a full-width row. Which wrapper, if any, does the client draw a
// message in? (Host review H6-2.)
const GRID_CANDIDATES = [
  { name: 'grid-msg', at: 'item', make: (t) => ({ messageRenderer: { text: { simpleText: said(t) } } }) },
  {
    name: 'grid-item-msg',
    at: 'item',
    make: (t) => ({ richItemRenderer: { content: { messageRenderer: { text: { simpleText: said(t) } } } } }),
  },
  {
    name: 'grid-section-msg',
    at: 'item',
    make: (t) => ({ richSectionRenderer: { content: { messageRenderer: { text: { simpleText: said(t) } } } } }),
  },
  // What else draws text on mobile search, wrapped as a grid row or cell.
  {
    name: 'grid-section-promo',
    at: 'item',
    make: (t) => ({ richSectionRenderer: { content: { backgroundPromoRenderer: { title: runs(said(t)), bodyText: runs('(body)') } } } }),
  },
  // The shape chosen: the promo with a title only (no body line).
  {
    name: 'grid-promo',
    at: 'item',
    make: (t) => ({ richSectionRenderer: { content: { backgroundPromoRenderer: { title: runs(said(t)) } } } }),
  },
  {
    name: 'grid-item-promo',
    at: 'item',
    make: (t) => ({ richItemRenderer: { content: { backgroundPromoRenderer: { title: runs(said(t)), bodyText: runs('(body)') } } } }),
  },
  {
    name: 'grid-section-items',
    at: 'item',
    make: (t) => ({ richSectionRenderer: { content: { itemSectionRenderer: { contents: [{ messageRenderer: { text: runs(said(t)) } }] } } } }),
  },
  {
    name: 'grid-section-shelf',
    at: 'item',
    make: (t) => ({ richSectionRenderer: { content: { richShelfRenderer: { title: runs(said(t)), contents: [] } } } }),
  },
];
const GRID_UNKNOWN = {
  name: 'grid-unknown',
  at: 'item',
  make: (t) => ({ richSectionRenderer: { content: { witmNoticeRendererThatDoesNotExist: { text: runs(said(t)) } } } }),
};
const GRID = SURFACE.endsWith('-grid');

const UNKNOWN = {
  name: 'unknown',
  at: 'item',
  make: (t) => ({ witmNoticeRendererThatDoesNotExist: { text: runs(said(t)) } }),
};

function chosen() {
  if (VARIANT === 'all') return GRID ? GRID_CANDIDATES : CANDIDATES;
  if (VARIANT === 'unknown') return [GRID ? GRID_UNKNOWN : UNKNOWN];
  // `none`: nothing inserted, the baseline for console errors.
  if (VARIANT === 'none') return [];
  const one = [...CANDIDATES, ...GRID_CANDIDATES].filter((c) => c.name === VARIANT);
  if (one.length === 0) throw new Error(`no candidate ${VARIANT}`);
  return one;
}

// ============================================================================
// Finding the item list and inserting
// ============================================================================

// A feed item is an object with one of these keys. The first array, in
// document order, that holds one is the item list; the array holding the
// `itemSectionRenderer` that holds it, if any, is the section list. Comments
// (`commentThreadRenderer`) are not items, so `/next`'s comment
// continuations are left alone.
const ITEM_KEYS = [
  'videoRenderer',
  'videoWithContextRenderer',
  'compactVideoRenderer',
  'lockupViewModel',
  'richItemRenderer',
  'gridShelfViewModel',
];

function findList(root) {
  let found = null;
  const walk = (node, p, parents) => {
    if (found || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      if (node.some((e) => e && typeof e === 'object' && ITEM_KEYS.some((k) => k in e))) {
        found = { list: node, path: p, parents };
        return;
      }
      node.forEach((e, i) => walk(e, `${p}[${i}]`, [...parents, { node, path: p, index: i }]));
      return;
    }
    for (const [k, v] of Object.entries(node)) walk(v, p ? `${p}.${k}` : k, parents);
  };
  walk(root, '', []);
  if (!found) return null;
  // The section list: the nearest enclosing array whose element is an
  // `itemSectionRenderer`.
  const section = [...found.parents].reverse().find((a) => a.node[a.index] && 'itemSectionRenderer' in a.node[a.index]);
  return { items: found.list, itemsPath: found.path, section: section?.node, sectionPath: section?.path };
}

// Inserts the chosen candidates, tagged with `where`; returns what was done.
function inject(root, where) {
  const at = findList(root);
  if (!at) return { where, inserted: [], note: 'no item list' };
  const inserted = [];
  // Reverse so that the first candidate ends up first.
  for (const c of [...chosen()].reverse()) {
    const tag = `${where}:${c.name}`;
    if (c.at === 'section') {
      if (!at.section) continue;
      at.section.unshift(c.make(tag));
      inserted.unshift({ tag, path: `${at.sectionPath}[0]` });
    } else {
      at.items.unshift(c.make(tag));
      inserted.unshift({ tag, path: `${at.itemsPath}[0]` });
    }
  }
  return { where, itemsPath: at.itemsPath, sectionPath: at.sectionPath, inserted };
}

// ============================================================================
// The document: the `ytInitialData` assignment
// ============================================================================

// Desktop writes `var ytInitialData = {...};` (an object literal, followed on
// the watch page by more script); mobile writes `var ytInitialData = '...';`,
// a single-quoted string with `\xHH` escapes that a later script parses.
function jsonExtent(s, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  throw new Error('unterminated ytInitialData');
}

function decodeJsString(body) {
  return body.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|.)/g, (_, e) => {
    if (e[0] === 'x' || e[0] === 'u') return String.fromCharCode(parseInt(e.slice(1), 16));
    return { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' }[e] ?? e;
  });
}

// Everything but letters, digits and a few harmless characters as `\xHH` or
// `\uHHHH`, as YouTube itself does: no quote, backslash or `<` survives.
function encodeJsString(text) {
  return text.replace(/[^A-Za-z0-9 _.,:;\-]/g, (ch) => {
    const c = ch.charCodeAt(0);
    return c < 256 ? `\\x${c.toString(16).padStart(2, '0')}` : `\\u${c.toString(16).padStart(4, '0')}`;
  });
}

function rewriteDocument(html, edit) {
  const marker = 'var ytInitialData = ';
  const i = html.indexOf(marker);
  if (i < 0) return { html, result: { note: 'no ytInitialData' } };
  const start = i + marker.length;
  if (html[start] === "'") {
    const end = html.indexOf("';", start + 1);
    const data = JSON.parse(decodeJsString(html.slice(start + 1, end)));
    const result = edit(data);
    return { html: html.slice(0, start + 1) + encodeJsString(JSON.stringify(data)) + html.slice(end), result };
  }
  const end = jsonExtent(html, start);
  const data = JSON.parse(html.slice(start, end));
  const result = edit(data);
  // `</` inside a string would end the script element.
  const text = JSON.stringify(data).replace(/<\//g, '<\\/');
  return { html: html.slice(0, start) + text + html.slice(end), result };
}

// ============================================================================
// The page
// ============================================================================

const record = { surface: SURFACE, variant: VARIANT, at: new Date().toISOString(), responses: [], csp: null, console: [], checks: [] };

// The sentence in the rendered page: every element whose own text holds a
// tag, with its custom-element ancestor (which renderer the client chose),
// whether it is visible and its box. Open shadow roots are searched too.
async function lookFor(page) {
  return page.evaluate((sentence) => {
    const hits = [];
    const visit = (root) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const m = n.textContent.match(/\[((?:doc|cont|nav):[\w-]+)\]/);
        if (!m || !n.textContent.includes(sentence.slice(0, 20))) continue;
        const el = n.parentElement;
        // The renderer the client chose: the nearest `ytd-…-renderer`,
        // `ytm-…-renderer` or `…-view-model` element.
        let host = el;
        while (host && !/-(renderer|view-model)$/i.test(host.tagName)) host = host.parentElement;
        const r = el.getBoundingClientRect();
        hits.push({
          tag: m[1],
          element: el.tagName.toLowerCase(),
          renderer: host ? host.tagName.toLowerCase() : null,
          visible: el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && r.width > 0 && r.height > 0,
          box: [Math.round(r.x), Math.round(r.y + scrollY), Math.round(r.width), Math.round(r.height)],
        });
      }
      for (const e of root.querySelectorAll('*')) if (e.shadowRoot) visit(e.shadowRoot);
    };
    visit(document.body);
    // The page's results still there: links to videos.
    const videos = new Set(
      [...document.querySelectorAll('a[href*="/watch?v="], a[href*="/shorts/"]')].map((a) => a.getAttribute('href').slice(0, 30)),
    ).size;
    // An error overlay's words, with what surrounds them (a video's title
    // can say "oops" too; the player says "An error occurred" when it
    // cannot play, which headless Chromium often cannot).
    const m = document.body.innerText.match(/.{0,60}(something went wrong|an error occurred|oops).{0,60}/is);
    const errorText = m ? m[0].replace(/\s+/g, ' ') : false;
    return { hits, videos, errorText };
  }, SENTENCE);
}

async function check(page, label) {
  const seen = await lookFor(page);
  record.checks.push({ label, url: page.url(), ...seen });
  const drawn = seen.hits.filter((h) => h.visible).map((h) => `${h.tag}<${h.renderer}>`);
  console.log(`${label}: ${seen.videos} video links, error text ${seen.errorText}, drawn: ${drawn.join(' ') || 'none'}`);
  return seen;
}

// A screenshot of the viewport scrolled to the first drawn notice of the
// given response (`doc`, `cont`, `nav`), JPEG if the PNG is over 400 KB
// (and always on the grids).
async function shoot(page, seen, where, name) {
  if (!name || ['all', 'unknown', 'none'].includes(VARIANT)) return;
  const hit = seen.hits.find((h) => h.visible && h.tag.startsWith(`${where}:`));
  if (!hit) return;
  await page.evaluate((y) => window.scrollTo(0, Math.max(0, y - 150)), hit.box[1]);
  await page.waitForTimeout(1500);
  // The grids' shots are JPEG whatever their size (`notice-probe-grid-*.jpg`).
  if (GRID) {
    await page.screenshot({ path: path.join(SHOTS, `${name}.jpg`), type: 'jpeg', quality: 70 });
    return;
  }
  const png = path.join(SHOTS, `${name}.png`);
  await page.screenshot({ path: png });
  if (fs.statSync(png).size > 400 * 1024) {
    fs.unlinkSync(png);
    await page.screenshot({ path: path.join(SHOTS, `${name}.jpg`), type: 'jpeg', quality: 70 });
  }
}

async function consent(page) {
  const btn = page.getByRole('button', { name: /^(Reject all|Alle ablehnen|Tout refuser)$/i });
  if (/consent\./.test(page.url()) || (await btn.count()) > 0) {
    record.consent = 'consent dialog: rejected';
    await btn.first().click({ timeout: 5000 });
    await page.waitForLoadState('domcontentloaded');
  }
}

// Every response the probe rewrites. Documents of the surface's host, and
// the three feed calls; nothing else is touched.
async function routeAll(page, doc) {
  let n = 0;
  const where = () => (n++ === 0 && doc ? 'doc' : null);
  await page.route(/youtube\.com\/((results|watch)\?|@[\w.-]+\/videos)/, async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue();
    const response = await route.fetch();
    const headers = response.headers();
    if (!record.csp) {
      record.csp = {
        url: route.request().url(),
        'content-security-policy': headers['content-security-policy'] ?? null,
        'content-security-policy-report-only': headers['content-security-policy-report-only'] ?? null,
      };
    }
    const original = await response.text();
    fs.writeFileSync(path.join(OUT, `${SURFACE}-doc.html`), original);
    const { html, result } = rewriteDocument(original, (d) => inject(d, where() || 'doc'));
    record.responses.push({ url: route.request().url(), ...result });
    delete headers['content-length'];
    delete headers['content-encoding'];
    await route.fulfill({ response, headers, body: html });
  });
  // The first `youtubei/v1/search` after a client-side navigation is a
  // first feed (`nav`); the rest are continuations (`cont`).
  await page.route(/youtubei\/v1\/(search|next|browse)/, async (route) => {
    const response = await route.fetch();
    const headers = response.headers();
    const original = await response.text();
    let data;
    try {
      data = JSON.parse(original);
    } catch {
      return route.fulfill({ response });
    }
    // A first feed (a typed search) carries `contents`, as the document
    // does; a continuation only the `onResponseReceived…` actions.
    const kind = data.contents ? 'nav' : 'cont';
    const file = `${SURFACE}-${kind}-${record.responses.length}.json`;
    fs.writeFileSync(path.join(OUT, file), original);
    const result = inject(data, kind);
    record.responses.push({ url: route.request().url().split('?')[0], file, ...result });
    delete headers['content-length'];
    delete headers['content-encoding'];
    await route.fulfill({ response, headers, body: JSON.stringify(data) });
  });
}

// Scrolls until the client has fetched a continuation of the feed (one the
// probe found an item list in: `/next` also serves comments, which it
// leaves alone), or 30 s. Where the feed's own continuation sentinel can be
// named, it is scrolled into view: on the watch page the comments below
// grow as fast as the window scrolls, and a fast scroll passes the related
// list's sentinel without the client noticing it.
async function scrollForContinuation(page, sentinel) {
  const feeds = () => record.responses.filter((r) => r.where === 'cont' && r.itemsPath).length;
  const before = feeds();
  const deadline = Date.now() + 30000;
  while (feeds() === before && Date.now() < deadline) {
    const named = sentinel && (await page.locator(sentinel).count()) > 0;
    if (named) await page.locator(sentinel).last().scrollIntoViewIfNeeded().catch(() => {});
    else {
      await page.mouse.wheel(0, 3000);
      await page.evaluate(() => window.scrollBy(0, 3000));
    }
    await page.waitForTimeout(700);
  }
  await page.waitForTimeout(3000);
  return feeds() > before;
}

// ============================================================================
// The surfaces
// ============================================================================

async function desktopSearch(page) {
  await routeAll(page, true);
  await page.goto(`https://www.youtube.com/results?search_query=${encodeURIComponent(QUERY)}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await consent(page);
  await page.waitForSelector('a[href*="/watch?v="]', { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(3000);
  const doc = await check(page, 'desktop search, document');
  await shoot(page, doc, 'doc', 'notice-probe-desktop-search');

  const cont = (await scrollForContinuation(page)) ? await check(page, 'desktop search, continuation') : null;
  if (cont) await shoot(page, cont, 'cont', 'notice-probe-desktop-continuation');
  else console.log('desktop search: no continuation came');

  // A second search typed into the box: its first feed comes as JSON.
  await page.evaluate(() => window.scrollTo(0, 0));
  const box = page.locator('input[name="search_query"]').first();
  await box.fill(QUERY2);
  const nav = page.waitForResponse((r) => /youtubei\/v1\/search/.test(r.url()), { timeout: 30000 }).catch(() => null);
  await box.press('Enter');
  if (await nav) {
    await page.waitForTimeout(4000);
    await check(page, 'desktop search, client-side navigation');
  } else console.log('desktop search: the typed search fetched nothing');
}

async function watchNext(page) {
  await routeAll(page, true);
  await page.goto(`https://www.youtube.com/watch?v=${WATCH_ID}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await consent(page);
  await page.waitForSelector('#secondary a[href*="/watch?v="]', { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(4000);
  const doc = await check(page, 'watch-next, document');
  await shoot(page, doc, 'doc', 'notice-probe-watch-next');
  if (await scrollForContinuation(page, '#secondary ytd-continuation-item-renderer')) {
    const cont = await check(page, 'watch-next, continuation');
    await shoot(page, cont, 'cont', 'notice-probe-watch-next-continuation');
  } else console.log('watch-next: no continuation came');
}

async function mobileSearch(page) {
  await routeAll(page, true);
  await page.goto(`https://m.youtube.com/results?search_query=${encodeURIComponent(QUERY)}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await consent(page);
  await page.waitForSelector('a[href*="/watch?v="], a[href*="/shorts/"]', { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(4000);
  const doc = await check(page, 'mobile search, document');
  await shoot(page, doc, 'doc', 'notice-probe-mobile-search');
  if (await scrollForContinuation(page)) {
    const cont = await check(page, 'mobile search, continuation');
    await shoot(page, cont, 'cont', 'notice-probe-mobile-continuation');
  } else console.log('mobile search: no continuation came');
}

// A channel's Videos tab (a rich grid), desktop or mobile: the document,
// then the grid's first continuation (`youtubei/v1/browse`).
async function grid(page, host, name) {
  await routeAll(page, true);
  await page.goto(`https://${host}/${CHANNEL}/videos`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await consent(page);
  await page.waitForSelector('a[href*="/watch?v="]', { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(4000);
  const doc = await check(page, `${name}, document`);
  await shoot(page, doc, 'doc', `notice-probe-${name}`);
  if (await scrollForContinuation(page)) {
    const cont = await check(page, `${name}, continuation`);
    await shoot(page, cont, 'cont', `notice-probe-${name}-continuation`);
  } else console.log(`${name}: no continuation came`);
}

// YouTube's own text-only entries, as models: a query with no results and a
// misspelt one. Nothing is rewritten; the documents are kept in `OUT`.
async function model(page) {
  for (const [name, q] of [['none', 'zxqvjkwplmrtg qqxzvbnmwlk zzqxv'], ['misspelt', 'sourdouh bred recipie']]) {
    const res = await page.goto(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await consent(page);
    fs.writeFileSync(path.join(OUT, `model-${name}.html`), await res.text());
    console.log(`model ${name}: kept`);
    await page.waitForTimeout(2000);
  }
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.PROBE_CHROMIUM || '/work/bin/pw-chromium',
    headless: true,
  });
  try {
    const mobile = SURFACE.startsWith('mobile');
    const ctx = await browser.newContext(
      mobile
        ? { userAgent: MOBILE_UA, viewport: { width: 412, height: 915 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, locale: 'en-US' }
        : { userAgent: DESKTOP_UA, viewport: { width: 1280, height: 900 }, locale: 'en-US' },
    );
    const page = await ctx.newPage();
    page.on('console', (m) => m.type() === 'error' && record.console.push(`${m.text().slice(0, 200)} ${m.location().url?.split('?')[0] ?? ''}`));
    page.on('pageerror', (e) => record.console.push(`pageerror: ${e.message.slice(0, 300)}`));
    const run = {
      'desktop-search': desktopSearch,
      'watch-next': watchNext,
      'mobile-search': mobileSearch,
      'desktop-grid': (page) => grid(page, 'www.youtube.com', 'grid-desktop'),
      'mobile-grid': (page) => grid(page, 'm.youtube.com', 'grid-mobile'),
      model,
    }[SURFACE];
    if (!run) throw new Error(`no surface ${SURFACE}`);
    await run(page);
  } finally {
    fs.writeFileSync(path.join(OUT, `record-${SURFACE}-${VARIANT}.json`), JSON.stringify(record, null, 2));
    console.log(`console errors: ${record.console.length}; record in ${OUT}`);
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
