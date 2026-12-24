// Capture real, logged-out YouTube responses with a real browser.
//
// Usage (from the repo's dev shell, proxy env unset):
//   env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy \
//     node /work/wt/youtube-capture/capture.js [desktop|mobile|all]
//
// Every response from a youtube.com host that is either a document or a
// `/youtubei/v1/*` call is written to raw/ as two files: `<n>.meta.json`
// (URL, method, status, headers, surface) and `<n>.body` (the body as the
// browser decoded it, i.e. after content-encoding was removed). raw/ holds
// session identifiers and must never be committed; scrub.py turns it into
// fixtures/.
//
// Politeness: one page load per surface, at most two scrolls each, no loops.

'use strict';

const path = require('path');
const fs = require('fs');
// The editor's Playwright, or another by `PLAYWRIGHT`.
const { chromium, devices } = require(
  process.env.PLAYWRIGHT ||
    path.join(__dirname, '../../../../typescript/markdown-editor/node_modules/playwright'),
);

const ROOT = __dirname;
// In the plugin crate this script lives in `fixtures/tools/`; raw/ is
// `fixtures/raw/` (git-ignored, never committed) unless YT_CAPTURE_RAW says.
const RAW = process.env.YT_CAPTURE_RAW || path.join(ROOT, '..', 'raw');
fs.mkdirSync(RAW, { recursive: true });

const mode = process.argv[2] || 'all';

// A current desktop Chrome UA. Headless Chromium's default UA says
// "HeadlessChrome", which YouTube may treat differently from a browser.
const DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const log = [];
// Continue numbering after any earlier run so desktop and mobile runs can
// be made separately without overwriting each other.
let seq = fs.readdirSync(RAW).filter((f) => f.endsWith('.meta.json')).length;

// ==============================================================================
// Response recording
// ==============================================================================

// Which responses are worth keeping: HTML navigations and innertube JSON.
// Telemetry endpoints (`log_event`, `att/*`, stats pings) are dropped here
// so raw/ only holds things a feed-rewriting plugin would see and care about.
function interesting(resp) {
  const u = new URL(resp.url());
  if (!/(^|\.)youtube\.com$/.test(u.hostname)) return false;
  const rt = resp.request().resourceType();
  if (rt === 'document') return true;
  if (!u.pathname.startsWith('/youtubei/v1/')) return false;
  if (/\/(log_event|att\/|feedback|stats)/.test(u.pathname)) return false;
  return true;
}

function attach(page, surfaceRef) {
  page.on('response', async (resp) => {
    if (!interesting(resp)) return;
    const n = String(++seq).padStart(3, '0');
    let body;
    try {
      body = await resp.body();
    } catch (e) {
      // Redirects and aborted requests have no body.
      body = null;
    }
    const req = resp.request();
    const u = new URL(resp.url());
    u.searchParams.delete('key');
    const meta = {
      n,
      surface: surfaceRef.name,
      url: u.toString(),
      method: req.method(),
      status: resp.status(),
      resourceType: req.resourceType(),
      responseHeaders: await resp.allHeaders().catch(() => resp.headers()),
      requestPostData: req.postData() || null,
      bodyBytes: body ? body.length : 0,
    };
    fs.writeFileSync(path.join(RAW, `${n}.meta.json`), JSON.stringify(meta, null, 2));
    if (body) fs.writeFileSync(path.join(RAW, `${n}.body`), body);
    log.push(`${n} ${surfaceRef.name} ${meta.method} ${meta.status} ${u.pathname} ${meta.bodyBytes}`);
  });
}

// ==============================================================================
// Consent interstitial
// ==============================================================================

// In the EU a logged-out visitor is redirected to consent.youtube.com, or a
// consent dialog is overlaid. Reject non-essential cookies if offered, and
// remember that we did, so REPORT.md can say so.
const consentEvents = [];
async function handleConsent(page, label) {
  const url = page.url();
  const btn = page.getByRole('button', { name: /^(Reject all|Alle ablehnen|Tout refuser)$/i });
  try {
    if (/consent\./.test(url) || (await btn.count()) > 0) {
      await btn.first().click({ timeout: 5000 });
      consentEvents.push(`${label}: clicked "Reject all" at ${url}`);
      await page.waitForLoadState('domcontentloaded');
      await page.waitForTimeout(3000);
    }
  } catch (e) {
    consentEvents.push(`${label}: consent handling failed at ${url}: ${e.message}`);
  }
}

// ==============================================================================
// Surfaces
// ==============================================================================

async function visit(page, surfaceRef, name, url, { scrolls = 1, waitFor } = {}) {
  surfaceRef.name = name;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await handleConsent(page, name);
      await page.waitForTimeout(5000);
      break;
    } catch (e) {
      log.push(`!! ${name} attempt ${attempt} failed: ${e.message}`);
      if (attempt === 2) return;
    }
  }
  for (let i = 0; i < scrolls; i++) {
    const wait = waitFor
      ? page
          .waitForResponse((r) => r.url().includes(waitFor), { timeout: 20000 })
          .catch(() => log.push(`!! ${name}: no ${waitFor} after scroll ${i + 1}`))
      : null;
    // Scroll in steps: YouTube's continuation trigger is an intersection
    // observer on the trailing continuationItemRenderer's spinner.
    for (let s = 0; s < 6; s++) {
      await page.mouse.wheel(0, 2500);
      await page.waitForTimeout(400);
    }
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    if (wait) await wait;
    await page.waitForTimeout(3000);
  }
}

const SEARCHES = [
  'how to sharpen a kitchen knife',
  'rust programming tutorial',
  'top 10 shocking moments',
];
// Dylan Beattie, "The Art of Code", NDC London 2017: long-form, stable, public.
const WATCH_ID = '6avJHaC3C2U';
const CHANNEL = '/@veritasium/videos';

async function desktop(browser) {
  const ctx = await browser.newContext({
    userAgent: DESKTOP_UA,
    locale: 'en-US',
    viewport: { width: 1400, height: 1000 },
  });
  const page = await ctx.newPage();
  const ref = { name: '' };
  attach(page, ref);
  const base = 'https://www.youtube.com';
  await visit(page, ref, 'desktop-home', `${base}/`, { scrolls: 1, waitFor: '/youtubei/v1/browse' });
  for (const [i, q] of SEARCHES.entries()) {
    await visit(page, ref, `desktop-search-${i + 1}`, `${base}/results?search_query=${encodeURIComponent(q)}`, {
      scrolls: 1,
      waitFor: '/youtubei/v1/search',
    });
  }
  await visit(page, ref, 'desktop-watch', `${base}/watch?v=${WATCH_ID}`, { scrolls: 1, waitFor: '/youtubei/v1/next' });
  await visit(page, ref, 'desktop-channel', `${base}${CHANNEL}`, { scrolls: 1, waitFor: '/youtubei/v1/browse' });
  await ctx.close();
}

async function mobile(browser) {
  const ctx = await browser.newContext({ ...devices['Pixel 7'], locale: 'en-US' });
  const page = await ctx.newPage();
  const ref = { name: '' };
  attach(page, ref);
  const base = 'https://m.youtube.com';
  await visit(page, ref, 'mobile-home', `${base}/`, { scrolls: 1, waitFor: '/youtubei/v1/browse' });
  await visit(page, ref, 'mobile-search-1', `${base}/results?search_query=${encodeURIComponent(SEARCHES[0])}`, {
    scrolls: 1,
    waitFor: '/youtubei/v1/search',
  });
  await visit(page, ref, 'mobile-watch', `${base}/watch?v=${WATCH_ID}`, { scrolls: 1, waitFor: '/youtubei/v1/next' });
  await visit(page, ref, 'mobile-channel', `${base}${CHANNEL}`, { scrolls: 1, waitFor: '/youtubei/v1/browse' });
  await ctx.close();
}

(async () => {
  const browser = await chromium.launch({
    executablePath: '/work/bin/pw-chromium',
    headless: true,
    // The environment's proxy is for other tools; go direct.
    args: ['--no-proxy-server', '--autoplay-policy=user-gesture-required', '--mute-audio'],
  });
  try {
    if (mode === 'desktop' || mode === 'all') await desktop(browser);
    if (mode === 'mobile' || mode === 'all') await mobile(browser);
  } finally {
    await browser.close();
    fs.writeFileSync(
      path.join(RAW, `capture-log-${mode}.txt`),
      [...log, '', 'consent:', ...(consentEvents.length ? consentEvents : ['none seen'])].join('\n') + '\n',
    );
    console.log(log.join('\n'));
    console.log('consent:', consentEvents.length ? consentEvents : 'none seen');
  }
})();
