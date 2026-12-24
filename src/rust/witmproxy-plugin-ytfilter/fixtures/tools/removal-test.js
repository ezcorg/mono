// Does YouTube's client still render a feed after items are removed from
// the JSON it is served? Answers the "what does removal require" question
// empirically, using Playwright request interception as a stand-in for the
// proxy plugin.
//
// Usage (dev shell, proxy env unset):
//   env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy \
//     node /work/wt/youtube-capture/removal-test.js
//
// Two page loads (desktop search, desktop channel Videos tab) plus one
// continuation each. For each, the script removes items from the arrays
// (no placeholder left behind), lets the real page render, and checks the
// DOM: removed ids absent, kept ids present, no page error, and the
// continuation still fires and renders. Prints a JSON summary.

'use strict';

const path = require('path');
// The editor's Playwright, or another by `PLAYWRIGHT`.
const { chromium } = require(
  process.env.PLAYWRIGHT ||
    path.join(__dirname, '../../../../typescript/markdown-editor/node_modules/playwright'),
);

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

// ==============================================================================
// The "plugin": filter arrays of feed items in place
// ==============================================================================

const removed = new Set();
const kept = new Set();
let shelvesRemoved = 0;

function idOf(el) {
  if (el.videoRenderer) return el.videoRenderer.videoId;
  if (el.lockupViewModel) return el.lockupViewModel.contentId;
  if (el.richItemRenderer && el.richItemRenderer.content && el.richItemRenderer.content.lockupViewModel)
    return el.richItemRenderer.content.lockupViewModel.contentId;
  return null;
}

// Removes every second video item, and every Shorts shelf, from every
// array; leaves wrappers (itemSectionRenderer), ads and the trailing
// continuationItemRenderer alone.
function filterTree(node) {
  if (Array.isArray(node)) {
    let n = 0;
    const out = [];
    for (const el of node) {
      if (el && el.gridShelfViewModel) {
        shelvesRemoved++;
        continue;
      }
      const id = el && typeof el === 'object' ? idOf(el) : null;
      if (id) {
        if (n++ % 2 === 1) {
          removed.add(id);
          continue;
        }
        kept.add(id);
      }
      out.push(filterTree(el));
    }
    return out;
  }
  if (node && typeof node === 'object') {
    for (const k of Object.keys(node)) {
      if (k === 'frameworkUpdates' || k === 'topbar' || k === 'header') continue;
      node[k] = filterTree(node[k]);
    }
  }
  return node;
}

// Desktop HTML: `var ytInitialData = {...};` in its own <script>.
function rewriteHtml(html) {
  const marker = 'var ytInitialData = ';
  const a = html.indexOf(marker);
  if (a < 0) return html;
  const start = a + marker.length;
  const end = html.indexOf(';</script>', start);
  const data = filterTree(JSON.parse(html.slice(start, end)));
  // `<` must not appear raw inside a script element.
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return html.slice(0, start) + json + html.slice(end);
}

// ==============================================================================
// Drive the page
// ==============================================================================

async function run(browser, label, url, apiPath, domItem) {
  removed.clear();
  kept.clear();
  shelvesRemoved = 0;
  const ctx = await browser.newContext({ userAgent: UA, locale: 'en-US', viewport: { width: 1400, height: 1000 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));
  let continuations = 0;
  await page.route(
    (u) => u.pathname === new URL(url).pathname,
    async (route) => {
      if (route.request().resourceType() !== 'document') return route.continue();
      const resp = await route.fetch();
      const body = rewriteHtml(await resp.text());
      const headers = { ...resp.headers() };
      delete headers['content-length'];
      delete headers['content-encoding'];
      await route.fulfill({ status: resp.status(), headers, body });
    },
  );
  await page.route(`**${apiPath}?*`, async (route) => {
    const resp = await route.fetch();
    const data = filterTree(await resp.json());
    continuations++;
    const headers = { ...resp.headers() };
    delete headers['content-length'];
    delete headers['content-encoding'];
    await route.fulfill({ status: resp.status(), headers, body: JSON.stringify(data) });
  });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(6000);
  const firstRemoved = [...removed];
  const firstKept = [...kept];
  const countBefore = await page.locator(domItem).count();
  for (let s = 0; s < 6; s++) {
    await page.mouse.wheel(0, 2500);
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(5000);
  const countAfter = await page.locator(domItem).count();
  const hrefs = await page.$$eval('a[href*="/watch?v="], a[href^="/shorts/"]', (as) => as.map((a) => a.getAttribute('href')));
  const present = (id) => hrefs.some((h) => h.includes(id));
  const result = {
    label,
    shelvesRemoved,
    removedInitial: firstRemoved.length,
    keptInitial: firstKept.length,
    removedRendered: firstRemoved.filter(present).length,
    keptRendered: firstKept.filter(present).length,
    domItemsBeforeScroll: countBefore,
    domItemsAfterScroll: countAfter,
    continuationsServedFiltered: continuations,
    removedTotal: removed.size,
    removedRenderedTotal: [...removed].filter(present).length,
    shortsLinksInDom: hrefs.filter((h) => h.startsWith('/shorts/')).length,
    pageErrors: errors,
  };
  await ctx.close();
  return result;
}

(async () => {
  const browser = await chromium.launch({
    executablePath: '/work/bin/pw-chromium',
    headless: true,
    args: ['--no-proxy-server', '--mute-audio'],
  });
  const out = [];
  try {
    out.push(
      await run(
        browser,
        'desktop search',
        'https://www.youtube.com/results?search_query=' + encodeURIComponent('top 10 shocking moments'),
        '/youtubei/v1/search',
        'ytd-video-renderer',
      ),
    );
    out.push(
      await run(browser, 'desktop channel videos', 'https://www.youtube.com/@veritasium/videos', '/youtubei/v1/browse', 'ytd-rich-item-renderer'),
    );
  } finally {
    await browser.close();
  }
  console.log(JSON.stringify(out, null, 1));
})();
