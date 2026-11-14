// The browser's half of the live run: Chromium through witmproxy, on the
// real site, logged out.
//
// For each surface (a search, a video's watch page) it loads the page twice.
// The first load is cold: the plugin has no decisions, waits `deadline-ms`,
// and lets the response through while the annotation goes on in the
// background: that is the "before". It then waits for the daemon to finish,
// reloads, and the second load is the "after". It records the video titles
// the page shows each time, a screenshot of each, and at the end the
// plugin's own review page (what was removed, the labels, the reason).
//
// Politeness: two loads per surface, no scrolling, no loops.
//
// Usage: run.sh drive "<search query>" <video id>
//   LIVE_PROXY  the proxy, http://127.0.0.1:<port>
//   LIVE_SPKI   the base64 SHA-256 of the proxy root's public key
//   LIVE_OUT    where the screenshots and the record go
//   LIVE_CHROMIUM  the browser binary, when Playwright's own does not run as is

'use strict';

const fs = require('fs');
const path = require('path');
const { chromium } = require(
  path.join(__dirname, '../../../src/typescript/markdown-editor/node_modules/playwright'),
);

const OUT = process.env.LIVE_OUT;
const QUERY = process.argv[2] || 'productivity tips';
const WATCH_ID = process.argv[3] || '6avJHaC3C2U';
// How long the annotation in the background gets before the reload. A call
// of up to 64 items to a small model takes well under a minute.
const SETTLE_MS = Number(process.env.LIVE_SETTLE_MS || 60000);
fs.mkdirSync(OUT, { recursive: true });

// Headless Chromium's own user agent says "HeadlessChrome", which YouTube
// may answer differently from a browser.
const DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const record = { query: QUERY, watch: WATCH_ID, surfaces: [], consent: [] };

// In the EU a logged-out visitor is sent to consent.youtube.com or shown a
// dialog. Reject non-essential cookies when offered.
async function handleConsent(page, label) {
  const btn = page.getByRole('button', { name: /^(Reject all|Alle ablehnen|Tout refuser)$/i });
  try {
    if (/consent\./.test(page.url()) || (await btn.count()) > 0) {
      await btn.first().click({ timeout: 5000 });
      record.consent.push(`${label}: rejected non-essential cookies`);
      await page.waitForLoadState('domcontentloaded');
      await page.waitForTimeout(3000);
    }
  } catch (e) {
    record.consent.push(`${label}: consent handling failed: ${e.message}`);
  }
}

// The videos the page shows, in order, with their ids and titles: read from
// the rendered page, so what counts is what a person would see. YouTube's
// markup differs by surface and changes often, so this does not name its
// elements: every link to a watch page or a Short inside `scope` counts, and a video's
// title is the longest text any of its links carries (the thumbnail's link
// carries a duration, the title's link the title).
async function shown(page, scope) {
  return page.evaluate((scopeSelector) => {
    const root = document.querySelector(scopeSelector) || document.body;
    const byId = new Map();
    for (const a of root.querySelectorAll('a[href*="/watch?v="], a[href*="/shorts/"]')) {
      if (a.closest('ytd-miniplayer, #masthead, ytd-playlist-panel-renderer')) continue;
      const url = new URL(a.href, location.href);
      const short = url.pathname.match(/^\/shorts\/([\w-]{11})$/);
      const id = short ? short[1] : url.searchParams.get('v');
      if (!id) continue;
      const text = (a.getAttribute('title') || a.textContent || '').replace(/\s+/g, ' ').trim();
      const best = byId.get(id);
      if (best === undefined || text.length > best.length) byId.set(id, text);
    }
    return [...byId].map(([id, title]) => ({ id, title: title.slice(0, 200) }));
  }, scope);
}

async function surface(page, name, url, selector) {
  const loads = [];
  for (const pass of ['before', 'after']) {
    const t0 = Date.now();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await handleConsent(page, `${name} ${pass}`);
    await page
      .waitForSelector('a[href*="/watch?v="]', { state: 'attached', timeout: 30000 })
      .catch(() => {});
    await page.waitForTimeout(4000);
    const items = await shown(page, selector);
    // JPEG: a page of thumbnails is over a megabyte as PNG.
    await page.screenshot({ path: path.join(OUT, `${name}-${pass}.jpg`), type: 'jpeg', quality: 70 });
    loads.push({ pass, ms: Date.now() - t0, items });
    console.log(`${name} ${pass}: ${items.length} videos shown`);
    if (pass === 'before') await page.waitForTimeout(SETTLE_MS);
  }
  record.surfaces.push({ name, url, loads });
}

// What the plugin did, as against what merely differs between two loads of
// a feed YouTube composes afresh each time: the plugin's review page names
// every video it removed, and each surface is settled against that list.
// The claim the run makes is `shown_after_although_removed` being empty.
function settle(removedIds) {
  const removed = new Set(removedIds);
  for (const s of record.surfaces) {
    const [before, after] = s.loads.map((l) => l.items);
    const afterIds = new Set(after.map((i) => i.id));
    s.removed_by_the_plugin = before.filter((i) => removed.has(i.id) && !afterIds.has(i.id));
    s.shown_after_although_removed = after.filter((i) => removed.has(i.id));
    s.not_shown_again_by_youtube = before.filter((i) => !removed.has(i.id) && !afterIds.has(i.id)).length;
  }
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.LIVE_CHROMIUM || undefined,
    headless: true,
    proxy: { server: process.env.LIVE_PROXY },
    args: [`--ignore-certificate-errors-spki-list=${process.env.LIVE_SPKI}`],
  });
  try {
    const ctx = await browser.newContext({
      userAgent: DESKTOP_UA,
      locale: 'en-US',
      viewport: { width: 1400, height: 1800 },
    });
    const page = await ctx.newPage();
    await surface(
      page,
      'search',
      `https://www.youtube.com/results?search_query=${encodeURIComponent(QUERY)}`,
      'ytd-search',
    );
    await surface(
      page,
      'watch',
      `https://www.youtube.com/watch?v=${WATCH_ID}`,
      '#secondary, #related',
    );

    // The plugin's own account of what it removed.
    await page.goto('https://www.youtube.com/__witm/ytfilter/review', { timeout: 30000 });
    await page.screenshot({ path: path.join(OUT, 'review.png'), fullPage: true });
    record.review = (await page.evaluate(() => document.body.innerText)).slice(0, 20000);
    const removedIds = await page.evaluate(() =>
      [...document.querySelectorAll('a[href*="watch?v="]')].map((a) =>
        new URL(a.href, location.href).searchParams.get('v'),
      ),
    );
    record.removed_ids = removedIds;
    settle(removedIds);
    for (const s of record.surfaces) {
      console.log(
        `${s.name}: the plugin removed ${s.removed_by_the_plugin.length} of what the first load showed; ` +
          `${s.shown_after_although_removed.length} removed items still shown; ` +
          `${s.not_shown_again_by_youtube} others not offered again by YouTube`,
      );
    }
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(OUT, 'record.json'), JSON.stringify(record, null, 2) + '\n');
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
