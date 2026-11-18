// The browser's half of the soak (mission 9, M5): Chromium through
// witmproxy on the real site, logged out, for a fixed time, doing what a
// person does: searches, scrolling for more, channel pages, watch pages.
//
// Usage: node soak-drive.mjs <minutes> <out dir> <label>
//   LIVE_PROXY, LIVE_SPKI, LIVE_PLAYWRIGHT, LIVE_CHROMIUM as notice-drive.mjs
//   SOAK_PAUSE_MS   the pause between two actions (default 12000)
//   SOAK_DIRECT=N   every Nth action is repeated without the proxy, in a
//                   browser of its own, for the latency the proxy adds
//                   (default 4; 0 turns it off)
//
// Writes <out dir>/<label>.jsonl, one line an action:
//   {t, n, kind, url, via: "proxy"|"direct", ok, ms_dom, ms_first_video,
//    videos, notices: [...], failed_requests, more_ms: [...], error}
// and a screenshot whenever the page shows a ytfilter notice it has not
// shown before, and every 25th action.
//
// Politeness: one page at a time through the proxy, a pause between
// actions, a few scrolls a page.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.LIVE_PLAYWRIGHT ||
    path.join(here, '../../../src/typescript/markdown-editor/node_modules/playwright'),
);

const [minutes = '60', outDir = 'tmp/soak', label = 'soak'] = process.argv.slice(2);
const PAUSE = Number(process.env.SOAK_PAUSE_MS || 12000);
const DIRECT = Number(process.env.SOAK_DIRECT ?? 4);
fs.mkdirSync(outDir, { recursive: true });
const log = fs.createWriteStream(path.join(outDir, `${label}.jsonl`), { flags: 'a' });
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

// What is browsed: not the evaluation corpus's queries, so the soak's
// items are new to the stores.
const QUERIES = [
  'how to tune a guitar', 'best hiking trails documentary', 'python pandas tutorial', 'street food tour',
  'world cup highlights', 'you will not believe this trick', 'history of the internet', 'budget travel tips',
  'home workout no equipment', 'chess opening traps', 'electric car review', 'crazy fails compilation',
  'how bridges are built', 'stock market news today', 'easy dinner recipes', 'space documentary 4k',
  'insane transformation', 'learn spanish in 10 minutes', 'woodturning bowl', 'celebrity interview',
  'top 5 scariest places', 'calculus explained', 'fix a leaking tap', 'marathon training plan',
  'new phone unboxing', 'ocean documentary', 'drama alert', 'how to draw faces', 'jazz piano lesson',
  'conspiracy theories that were true', 'tiny house tour', 'make money online fast', 'sewing for beginners',
  'supercar crash compilation', 'philosophy lecture', 'garden tour spring', 'speedrun world record',
  'mind blowing facts', 'how computers work', 'cute puppies',
];
const CHANNELS = ['@NASA', '@NatGeo', '@freecodecamp', '@BonAppetit', '@Kurzgesagt', '@TEDEd', '@Numberphile', '@SmarterEveryDay'];

const proxied = await chromium.launch({
  executablePath: process.env.LIVE_CHROMIUM || undefined,
  proxy: { server: process.env.LIVE_PROXY },
  args: [`--ignore-certificate-errors-spki-list=${process.env.LIVE_SPKI}`, '--mute-audio', '--autoplay-policy=user-gesture-required'],
});
const direct = DIRECT
  ? await chromium.launch({
      executablePath: process.env.LIVE_CHROMIUM || undefined,
      args: ['--no-proxy-server', '--mute-audio', '--autoplay-policy=user-gesture-required'],
    })
  : null;

const seenNotices = new Set();
let n = 0;

async function act(browser, via, kind, url, scrolls) {
  const row = { t: new Date().toISOString(), n, kind, url, via, ok: false, notices: [], failed_requests: 0, more_ms: [] };
  // A context an action: no cookies or cache carried, as the corpus's
  // collector does, so the proxied and the direct load start equal.
  const ctx = await browser.newContext({ userAgent: UA, locale: 'en-US', viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on('requestfailed', (r) => {
    if (/youtube\.com/.test(r.url()) && !/log_event|stats|ptracking|generate_204/.test(r.url())) row.failed_requests++;
  });
  try {
    const started = Date.now();
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    row.status = resp ? resp.status() : null;
    row.ms_dom = Date.now() - started;
    await page
      .waitForSelector('ytd-video-renderer, ytd-rich-item-renderer, ytd-compact-video-renderer, yt-lockup-view-model, ytd-message-renderer', { timeout: 45000 })
      .then(() => (row.ms_first_video = Date.now() - started))
      .catch(() => {});
    await page.waitForTimeout(2000);
    for (let i = 0; i < scrolls; i++) {
      const before = Date.now();
      const more = page
        .waitForResponse((r) => /\/youtubei\/v1\/(search|browse|next)/.test(r.url()), { timeout: 20000 })
        .then(() => row.more_ms.push(Date.now() - before))
        .catch(() => row.more_ms.push(null));
      for (let s = 0; s < 6; s++) {
        await page.mouse.wheel(0, 2500);
        await page.waitForTimeout(300);
      }
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await more;
      await page.waitForTimeout(1500);
    }
    const seen = await page.evaluate(() => ({
      notices: [...document.querySelectorAll('ytd-message-renderer, ytd-background-promo-renderer')]
        .map((e) => e.textContent.trim().replace(/\s+/g, ' '))
        .filter((t) => t.includes('ytfilter')),
      videos: document.querySelectorAll('ytd-video-renderer, ytd-rich-item-renderer, ytd-compact-video-renderer, yt-lockup-view-model').length,
      first: document.querySelector('ytd-video-renderer a#video-title')?.href || null,
    }));
    row.notices = seen.notices;
    row.videos = seen.videos;
    row.first = seen.first;
    row.ok = row.status === 200 && seen.videos > 0;
    const fresh = seen.notices.filter((t) => !seenNotices.has(t));
    fresh.forEach((t) => seenNotices.add(t));
    if (via === 'proxy' && (fresh.length || n % 25 === 0)) {
      await page.screenshot({ path: path.join(outDir, `${label}-${String(n).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 60 });
    }
  } catch (e) {
    row.error = String(e.message || e).split('\n')[0].slice(0, 300);
  } finally {
    await ctx.close().catch(() => {});
  }
  log.write(JSON.stringify(row) + '\n');
  return row;
}

const deadline = Date.now() + Number(minutes) * 60000;
let lastVideo = null;
try {
  while (Date.now() < deadline) {
    // Of every eight actions: five searches, two channel pages, a watch page.
    const turn = n % 8;
    let kind, url, scrolls;
    if (turn === 3 || turn === 6) {
      kind = 'channel';
      url = `https://www.youtube.com/${CHANNELS[Math.floor(n / 4) % CHANNELS.length]}/videos`;
      scrolls = 1;
    } else if (turn === 7 && lastVideo) {
      kind = 'watch';
      url = lastVideo;
      scrolls = 1;
    } else {
      kind = 'search';
      url = `https://www.youtube.com/results?search_query=${encodeURIComponent(QUERIES[(n * 5 + Math.floor(n / QUERIES.length)) % QUERIES.length] + (n >= QUERIES.length ? ` ${1 + Math.floor(n / QUERIES.length)}` : ''))}`;
      scrolls = 2;
    }
    const row = await act(proxied, 'proxy', kind, url, scrolls);
    if (row.first) lastVideo = row.first;
    if (direct && n % DIRECT === 0) await act(direct, 'direct', kind, url, scrolls);
    n++;
    await new Promise((r) => setTimeout(r, PAUSE));
  }
} finally {
  await proxied.close().catch(() => {});
  if (direct) await direct.close().catch(() => {});
  log.end();
}
