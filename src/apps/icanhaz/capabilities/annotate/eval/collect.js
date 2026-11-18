// SPDX-License-Identifier: AGPL-3.0-only
// Collect real, logged-out YouTube responses for the annotate corpus.
//
//   env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy \
//     node collect.js <raw dir> [plan.json]
//
// A real browser (Playwright's Chromium, no account, no cookies kept) loads
// the pages in `plan.json` (searches of several kinds, channel tabs, watch
// pages, the home page, a few on the mobile site) and scrolls each a few
// times. Every response a feed-rewriting plugin would be offered (a
// document, or a `/youtubei/v1/{search,browse,next}` call) is written to
// the raw directory as `<n>.meta.json` and `<n>.body`.
//
// The raw directory holds visitor ids and must never be committed: point it
// under `tmp/`. `corpus.py` turns it into the fixture, keeping only what
// ytfilter sends to the annotator (title, channel, duration, description
// snippet, views, age, badges, surface), all of it public page text.
//
// Politeness: three pages at a time, a few scrolls each, one pass.
'use strict';

const path = require('path');
const fs = require('fs');

const PLAYWRIGHT =
  process.env.PLAYWRIGHT_MODULE ||
  path.resolve(__dirname, '../../../../../typescript/markdown-editor/node_modules/playwright');
const { chromium, devices } = require(PLAYWRIGHT);

const RAW = path.resolve(process.argv[2] || 'tmp/annotate-eval/raw');
const PLAN = JSON.parse(fs.readFileSync(process.argv[3] || path.join(__dirname, 'plan.json'), 'utf8'));
fs.mkdirSync(RAW, { recursive: true });

const DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

let seq = fs.readdirSync(RAW).filter((f) => f.endsWith('.meta.json')).length;
const log = [];

// Which responses to keep: what ytfilter's `when` scope would be offered.
function interesting(resp) {
  const u = new URL(resp.url());
  if (!/(^|\.)youtube\.com$/.test(u.hostname)) return false;
  if (resp.request().resourceType() === 'document') return true;
  return /^\/youtubei\/v1\/(search|browse|next)$/.test(u.pathname);
}

function attach(page, ref) {
  page.on('response', async (resp) => {
    if (!interesting(resp)) return;
    let body = null;
    try {
      body = await resp.body();
    } catch (e) {
      return; // a redirect or an aborted request has no body
    }
    const n = String(++seq).padStart(4, '0');
    const u = new URL(resp.url());
    const headers = await resp.allHeaders().catch(() => resp.headers());
    const meta = {
      n,
      visit: ref.visit,
      host: u.hostname,
      path: u.pathname,
      status: resp.status(),
      contentType: headers['content-type'] || '',
      bytes: body.length,
    };
    fs.writeFileSync(path.join(RAW, `${n}.meta.json`), JSON.stringify(meta));
    fs.writeFileSync(path.join(RAW, `${n}.body`), body);
    log.push(`${n} ${ref.visit.name} ${meta.status} ${u.pathname} ${meta.bytes}`);
  });
}

async function consent(page) {
  const btn = page.getByRole('button', { name: /^(Reject all|Alle ablehnen|Tout refuser)$/i });
  try {
    if (/consent\./.test(page.url()) || (await btn.count()) > 0) {
      await btn.first().click({ timeout: 5000 });
      await page.waitForLoadState('domcontentloaded');
      await page.waitForTimeout(3000);
      log.push(`consent: rejected at ${page.url()}`);
    }
  } catch (e) {
    log.push(`consent: failed at ${page.url()}: ${e.message}`);
  }
}

async function visit(browser, v) {
  const mobile = v.host === 'm.youtube.com';
  const ctx = await browser.newContext(
    mobile
      ? { ...devices['Pixel 7'], locale: 'en-US' }
      : { userAgent: DESKTOP_UA, locale: 'en-US', viewport: { width: 1400, height: 1000 } },
  );
  const page = await ctx.newPage();
  const ref = { visit: v };
  attach(page, ref);
  try {
    await page.goto(`https://${v.host}${v.url}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await consent(page);
    await page.waitForTimeout(4000);
    for (let i = 0; i < (v.scrolls || 0); i++) {
      // YouTube asks for more when the trailing spinner comes into view.
      for (let s = 0; s < 6; s++) {
        await page.mouse.wheel(0, 2500);
        await page.waitForTimeout(350);
      }
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(3500);
    }
  } catch (e) {
    log.push(`!! ${v.name}: ${e.message.split('\n')[0]}`);
  } finally {
    await ctx.close();
  }
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.COLLECT_CHROMIUM || undefined,
    headless: true,
    args: ['--no-proxy-server', '--autoplay-policy=user-gesture-required', '--mute-audio'],
  });
  const visits = [];
  for (const s of PLAN.searches) {
    visits.push({
      name: `search:${s.kind}:${s.q}`,
      kind: s.kind,
      host: s.mobile ? 'm.youtube.com' : 'www.youtube.com',
      url: `/results?search_query=${encodeURIComponent(s.q)}`,
      scrolls: PLAN.scrolls.search,
    });
  }
  for (const c of PLAN.channels) {
    visits.push({ name: `channel:${c}`, kind: 'channel', host: 'www.youtube.com', url: `/${c}/videos`, scrolls: PLAN.scrolls.channel });
  }
  for (const w of PLAN.watch) {
    visits.push({ name: `watch:${w}`, kind: 'watch', host: 'www.youtube.com', url: `/watch?v=${w}`, scrolls: PLAN.scrolls.watch });
  }
  for (const p of PLAN.pages) {
    visits.push({ name: `page:${p.url}`, kind: p.kind, host: p.host || 'www.youtube.com', url: p.url, scrolls: p.scrolls || 1 });
  }
  let next = 0;
  const worker = async () => {
    while (next < visits.length) {
      const v = visits[next++];
      await visit(browser, v);
      process.stderr.write(`${next}/${visits.length} ${v.name}\n`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  await browser.close();
  fs.writeFileSync(path.join(RAW, 'collect.log'), log.join('\n') + '\n');
})();
