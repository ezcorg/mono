// Another site's page asking for YouTube feeds through the user's browser:
// what host review 11 (finding 1) showed could spend the user's annotate
// budget. From a page on example.com, three `no-cors` fetches of YouTube
// searches nobody has made before. The plugin must let them through
// unparsed and unasked; `run.sh cross-site` counts the daemon's model
// calls before and after, and they must be the same.
//
// Usage: run.sh cross-site   (same environment as drive.js)

'use strict';

const path = require('path');
const { chromium } = require(
  path.join(__dirname, '../../../src/typescript/markdown-editor/node_modules/playwright'),
);

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.LIVE_CHROMIUM || undefined,
    headless: true,
    proxy: { server: process.env.LIVE_PROXY },
    args: [`--ignore-certificate-errors-spki-list=${process.env.LIVE_SPKI}`],
  });
  try {
    const page = await (await browser.newContext({ locale: 'en-US' })).newPage();
    await page.goto('https://example.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    const outcomes = await page.evaluate(async () => {
      const out = [];
      for (let i = 0; i < 3; i++) {
        const query = `cross site ${Math.random().toString(36).slice(2)}`;
        try {
          const r = await fetch(
            `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
            { mode: 'no-cors', credentials: 'include' },
          );
          out.push(r.type); // "opaque": the page cannot read it, but it was fetched
        } catch (e) {
          out.push(`failed: ${e.message}`);
        }
      }
      return out;
    });
    console.log(`cross-site fetches from ${page.url()}: ${outcomes.join(', ')}`);
    // Long enough for an annotation started by any of them to be settled.
    await page.waitForTimeout(Number(process.env.LIVE_SETTLE_MS || 40000));
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
