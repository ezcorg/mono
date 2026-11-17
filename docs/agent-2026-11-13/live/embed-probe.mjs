// The live check for host review H6-1: does YouTube's embedded player, in
// an iframe on another site, call `youtubei/v1/*` with headers that
// ytfilter's `requested_by_user` would accept (`sec-fetch-site:
// same-origin`), and would the response read as a feed?
//
// No proxy and no plugin. Playwright serves a stand-in for a hostile site
// (`https://embedder.example/`, fulfilled by `page.route`) holding three
// `www.youtube.com/embed/<id>` iframes, clicks each player, and records
// every request any frame makes to YouTube: the path, the frame, the
// resource type, `sec-fetch-*`, `referer`, `x-youtube-client-name` and
// `-version`, and for `youtubei/v1/*` whether the JSON holds a feed item
// renderer.
//
// Usage, from the repository root, inside the dev shell, the egress proxy
// unset:
//
//   env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy \
//     PROBE_PLAYWRIGHT=/work/mono/src/typescript/markdown-editor/node_modules/playwright \
//     node docs/agent-2026-11-13/live/embed-probe.mjs
//
// The record goes to `tmp/embed-probe/record.json`.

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
const OUT = process.env.PROBE_OUT || path.join(ROOT, 'tmp/embed-probe');
fs.mkdirSync(OUT, { recursive: true });

const IDS = ['6avJHaC3C2U', 'dQw4w9WgXcQ', 'jNQXAC9IVRw'];
const ITEM_KEYS = ['videoRenderer', 'videoWithContextRenderer', 'compactVideoRenderer', 'lockupViewModel', 'richItemRenderer', 'shortsLockupViewModel'];
const PAGE = `<!doctype html><title>embedder</title>
${IDS.map((id) => `<iframe width="560" height="315" src="https://www.youtube.com/embed/${id}" allow="autoplay; encrypted-media" referrerpolicy="strict-origin-when-cross-origin"></iframe>`).join('\n')}`;

const record = { at: new Date().toISOString(), requests: [] };

// The request headers Chromium sent, from its net log: HTTP/2 and
// HTTP/1.1 header events carry them as `name: value` lines.
function printSent(file) {
  // The log of a browser that just closed may lack its closing brackets:
  // each `"headers":[…]` array is read on its own.
  const text = fs.readFileSync(file, 'utf8');
  const seen = new Map();
  for (const m of text.matchAll(/"headers":(\[[^\]]*\])/g)) {
    let lines;
    try {
      lines = JSON.parse(m[1]);
    } catch {
      continue;
    }
    if (!lines.every((l) => typeof l === 'string')) continue;
    const h = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf(':', 1)).toLowerCase(), l.slice(l.indexOf(':', 1) + 1).trim()]));
    const p = h[':path'];
    if (!p || !/^\/(youtubei\/v1|embed)\//.test(p) || p.includes('log_event')) continue;
    const key = `${p.split('?')[0]} site=${h['sec-fetch-site']} mode=${h['sec-fetch-mode']} dest=${h['sec-fetch-dest']} referer=${h.referer} client=${h['x-youtube-client-name']}`;
    seen.set(key, (seen.get(key) || 0) + 1);
  }
  for (const [k, n] of seen) console.log(`sent ${n}x ${k}`);
}

(async () => {
  // The net log has every request's headers as sent, whatever process or
  // frame made it (`sec-fetch-*` included).
  const browser = await chromium.launch({
    executablePath: process.env.PROBE_CHROMIUM || '/work/bin/pw-chromium',
    headless: true,
    args: [
      `--log-net-log=${path.join(OUT, 'netlog.json')}`,
      '--net-log-capture-mode=IncludeSensitive',
    ],
  });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 1100 }, locale: 'en-US' });
    const page = await ctx.newPage();
    await page.route('https://embedder.example/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: PAGE }));
    ctx.on('requestfinished', async (req) => {
      const url = new URL(req.url());
      if (!/(^|\.)youtube(-nocookie)?\.com$/.test(url.hostname)) return;
      // Playwright's view of the headers lacks `sec-fetch-*` (the network
      // stack adds them): those come from the net log, at the end.
      const h = await req.allHeaders();
      const entry = {
        path: url.pathname,
        method: req.method(),
        type: req.resourceType(),
        frame: req.frame()?.url().split('?')[0] ?? null,
        referer: h.referer ?? null,
        'x-youtube-client-name': h['x-youtube-client-name'] ?? null,
        'x-youtube-client-version': h['x-youtube-client-version'] ?? null,
      };
      if (url.pathname.startsWith('/youtubei/v1/') || entry.type === 'document') {
        const res = await req.response();
        const text = res ? await res.text().catch(() => '') : '';
        entry.status = res?.status() ?? null;
        entry.contentType = res?.headers()['content-type'] ?? null;
        entry.feedItems = ITEM_KEYS.filter((k) => text.includes(`"${k}"`));
        if (url.pathname.startsWith('/youtubei/v1/')) {
          let body = null;
          try {
            body = JSON.parse(req.postData() || 'null');
          } catch {}
          entry.clientName = body?.context?.client?.clientName ?? null;
          fs.writeFileSync(path.join(OUT, `${record.requests.length}-${url.pathname.replace(/\//g, '_')}.json`), text);
        }
        record.requests.push(entry);
      }
    });
    await page.goto('https://embedder.example/', { waitUntil: 'load', timeout: 60000 });
    await page.waitForTimeout(8000);
    // Each player clicked: the embed fetches more once it starts.
    for (const frame of page.frames().filter((f) => f.url().includes('/embed/'))) {
      await frame.locator('.ytp-large-play-button, button[aria-label^="Play"]').first().click({ timeout: 8000 }).catch((e) => console.log(`click: ${e.message.split('\n')[0]}`));
    }
    await page.waitForTimeout(15000);
    await page.screenshot({ path: path.join(OUT, 'embedder.png') });
  } finally {
    fs.writeFileSync(path.join(OUT, 'record.json'), JSON.stringify(record, null, 2));
    for (const r of record.requests) {
      console.log(`${r.type} ${r.method} ${r.path} frame=${r.frame} client=${r['x-youtube-client-name']}/${r.clientName ?? ''} status=${r.status} feed items=${(r.feedItems || []).join(',') || 'none'}`);
    }
    await browser.close();
    printSent(path.join(OUT, 'netlog.json'));
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
