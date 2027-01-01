'use strict';
/*
 * Envelope full-chain live check: real Chromium + the REAL hub reference implementation
 * (hub/envelope-intake.js) as a child process. The browser's outlet host is proxied to the
 * hub by the route handler, so the chain is: open queue item -> composer -> POST envelope ->
 * hub writes the queue file -> CLI advances it to done with a summary -> client refresh ->
 * the item thread shows done + the redacted summary. The chairman's words must be in the
 * hub's envelope file and must NOT be in the hub's public status projection.
 * Same loopback harness shape as inbox.live.js. Exits non-zero on any failure.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');
const { chromium } = require('playwright');

const REPO = path.resolve(__dirname, '..', '..');
const HUB = path.join(REPO, 'hub', 'envelope-intake.js');
const FIX = 'https://fixtures.helm.test';
const OUT = 'https://outlet.helm.test';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const CQ01_HASH = 'sha256:fc48438b3f1683c0476d9f8b73d68bc0659ff75b776c8f903fb3375c105e08f5';
const TOKEN = 'tok-hub-live';
const PORT = 18791;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
let BASE = '';

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('PASS ' + name); }
  else { failures += 1; console.log('FAIL ' + name + (extra ? ' :: ' + String(extra).slice(0, 300) : '')); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      const f = path.join(REPO, decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname));
      if (!f.startsWith(REPO + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => { BASE = 'http://127.0.0.1:' + srv.address().port; resolve(srv); });
  });
}
async function nav(page, v) {
  const b = page.locator('nav button[data-v="' + v + '"]');
  if (!(await b.isVisible())) await page.locator('#navMore').click();
  await b.click();
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-hub-live-'));
  const sha = crypto.createHash('sha256').update(TOKEN, 'utf8').digest('hex');
  const hub = spawn('node', [HUB], {
    env: { ...process.env, HELM_HUB_TOKEN_SHA256: sha, HELM_HUB_DIR: dir, HELM_HUB_PORT: String(PORT), HELM_HUB_ORIGIN: 'https://fixtures.helm.test' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let hubLog = '';
  hub.stdout.on('data', (d) => { hubLog += d; });
  hub.stderr.on('data', (d) => { hubLog += d; });
  const srv = await serve();
  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i += 1) {
      try { const r = await fetch('http://127.0.0.1:' + PORT + '/'); up = (r.status === 401); } catch (e) { await sleep(100); }
    }
    check('hub reference implementation is up', up, hubLog.slice(0, 300));

    const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    try {
      const errors = [];
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
      page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
      await page.route(FIX + '/**', async (route) => {
        const u = new URL(route.request().url());
        const f = path.join(REPO, decodeURIComponent(u.pathname));
        if (!f.startsWith(REPO + '/tests/fixtures/') || !fs.existsSync(f)) return route.fulfill({ status: 404, body: 'not found' });
        const body = JSON.parse(fs.readFileSync(f, 'utf8'));
        if (body.generated_at !== undefined || body.generatedAt !== undefined) { delete body.generatedAt; body.generated_at = new Date(Date.now() - 5 * 60000).toISOString(); }
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
      });
      await page.route(OUT + '/**', async (route) => {
        const req = route.request();
        if (req.url().endsWith('/stream')) {
          await route.fulfill({ status: 200, contentType: 'text/event-stream', body: ':ok\n\n' });
          return;
        }
        if (req.url().endsWith('/exchange')) {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: TOKEN, expires_at: new Date(Date.now() + 12 * 3600 * 1000).toISOString(), scopes: ['read', 'write:envelope'] }) });
          return;
        }
        /* Proxy the intake call to the real hub process. */
        const headers = { ...req.headers() };
        delete headers.host;
        const init = { method: req.method(), headers };
        const data = req.postData();
        if (data) init.body = data;
        const res = await fetch('http://127.0.0.1:' + PORT + '/', init);
        await route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
      });
      await page.addInitScript(() => {
        try {
          if (!localStorage.getItem('__seeded')) {
            localStorage.setItem('__seeded', '1');
            localStorage.setItem('fit.snapshot.url', 'https://fixtures.helm.test/tests/fixtures/snapshot.queue.json');
            localStorage.setItem('helm.realtime.stream.url', 'https://outlet.helm.test/stream');
            localStorage.setItem('helm.realtime.intake.url', 'https://outlet.helm.test/intake');
            localStorage.setItem('helm.realtime.exchange.url', 'https://outlet.helm.test/exchange');
          }
        } catch (e) { /* surfaces as failed waits below */ }
      });
      await page.goto(BASE + '/index.html#/actions', { waitUntil: 'load' });
      await page.waitForSelector('#actionsHost [data-obj="queue:cq01"]', { timeout: 25000 });
      await nav(page, 'v-me');
      await page.waitForSelector('#rtCard', { timeout: 20000 });
      await page.fill('#rtCode', 'CODE-HUB');
      const exchanged = page.waitForResponse((r) => r.url().endsWith('/exchange'), { timeout: 20000 });
      await page.click('#rtConnectCode');
      await exchanged;
      await page.waitForTimeout(600);
      await nav(page, 'v-actions');
      await page.locator('#actionsHost [data-obj="queue:cq01"]').first().click();
      await page.locator('#detailBody [data-inbox-open]').click();
      await page.waitForSelector('#inboxSheet [data-fk="envbody"]', { timeout: 20000 });
      await page.fill('#inboxSheet [data-fk="envbody"]', 'HUB CHAIN QUESTION 2b2b');
      await page.click('#inboxSheet [data-env-send]');
      await page.waitForFunction(() => document.querySelector('#inboxSheet').textContent.includes('Delivered to hub · received'), null, { timeout: 20000 });
      check('thread shows the hub receipt (received)', true);
      const files = fs.readdirSync(path.join(dir, 'queue')).filter((f) => f.endsWith('.json'));
      check('hub wrote exactly one envelope file', files.length === 1, files.join(','));
      const stored = JSON.parse(fs.readFileSync(path.join(dir, 'queue', files[0]), 'utf8'));
      check('hub envelope carries body + baseline + route', stored.envelope.body === 'HUB CHAIN QUESTION 2b2b' && stored.envelope.baseline.content_hash === CQ01_HASH && stored.envelope.baseline.generation_seq === 46 && stored.envelope.object_ref.id === 'cq01' && stored.status === 'received', JSON.stringify(stored).slice(0, 300));
      const id = stored.envelope.envelope_id;
      const cliEnv = { ...process.env, HELM_HUB_DIR: dir };
      execFileSync('node', [HUB, 'process', id, 'dispatched'], { stdio: 'pipe', env: cliEnv });
      execFileSync('node', [HUB, 'process', id, 'in_progress'], { stdio: 'pipe', env: cliEnv });
      execFileSync('node', [HUB, 'process', id, 'done', '--summary', 'Hub chain handled 3c3c'], { stdio: 'pipe', env: cliEnv });
      check('CLI advanced the envelope to done', JSON.parse(fs.readFileSync(path.join(dir, 'queue', files[0]), 'utf8')).status === 'done');
      await page.click('#inboxSheet [data-env-refresh]');
      await page.waitForFunction(() => { const s = document.querySelector('#inboxSheet').textContent; return s.includes('Hub chain handled 3c3c') && s.includes('Done'); }, null, { timeout: 20000 });
      check('thread shows done + redacted summary after refresh', true);
      const proj = fs.readFileSync(path.join(dir, 'envelope-status.json'), 'utf8');
      check('hub status projection has no chairman words', !proj.includes('HUB CHAIN QUESTION 2b2b') && proj.includes('Hub chain handled 3c3c'));
      check('zero page errors', errors.length === 0, errors.join(' | '));
      await ctx.close();
    } finally {
      await browser.close();
    }
  } finally {
    hub.kill();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(failures === 0 ? 'ENVELOPE HUB LIVE PASS' : 'ENVELOPE HUB LIVE FAILURES=' + failures);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('ENVELOPE HUB LIVE ERROR', e); process.exit(1); });
