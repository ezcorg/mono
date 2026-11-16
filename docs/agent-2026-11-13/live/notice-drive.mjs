// The browser's half of the notice run: Chromium through witmproxy, on the
// real site, logged out. One search page per call; it reports the notice
// the page drew (YouTube's own `ytd-message-renderer`), how many videos it
// shows, and takes a screenshot.
//
// Usage: node notice-drive.mjs "<search query>" <screenshot path> [settle-ms] [--reload]
//   LIVE_PROXY     the proxy, http://127.0.0.1:<port>
//   LIVE_SPKI      the base64 SHA-256 of the proxy root's public key
//   LIVE_PLAYWRIGHT  the Playwright module (default: the markdown editor's)
//   LIVE_CHROMIUM  the browser binary, when Playwright's own does not run as is
//
// Politeness: one load, or two with --reload (the second after `settle-ms`,
// for answers that were still coming).
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { chromium } = require(
  process.env.LIVE_PLAYWRIGHT ||
    path.join(here, '../../../src/typescript/markdown-editor/node_modules/playwright'),
);

const [query, shot, settle = '0', reload = ''] = process.argv.slice(2);
// Headless Chromium's own user agent says "HeadlessChrome".
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const browser = await chromium.launch({
  executablePath: process.env.LIVE_CHROMIUM || undefined,
  proxy: { server: process.env.LIVE_PROXY },
  args: [`--ignore-certificate-errors-spki-list=${process.env.LIVE_SPKI}`],
});
try {
  const ctx = await browser.newContext({
    userAgent: UA,
    locale: 'en-US',
    viewport: { width: 1280, height: 900 },
  });
  const page = await ctx.newPage();
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  const look = async () => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    // The results, or the notice, whichever the page draws first.
    await page
      .waitForSelector('ytd-video-renderer, ytd-message-renderer', { timeout: 45000 })
      .catch(() => {});
    await page.waitForTimeout(2500);
    return page.evaluate(() => ({
      notices: [...document.querySelectorAll('ytd-message-renderer')]
        .map((n) => n.textContent.trim().replace(/\s+/g, ' '))
        .filter((t) => t.startsWith('ytfilter')),
      videos: document.querySelectorAll('ytd-video-renderer').length,
    }));
  };
  let seen = await look();
  if (reload === '--reload') {
    await page.waitForTimeout(Number(settle));
    seen = { first: seen, ...(await look()) };
  }
  await page.screenshot({ path: shot, type: 'jpeg', quality: 70 });
  console.log(JSON.stringify({ query, ...seen }));
} finally {
  await browser.close();
}
