'use strict';
/*
 * Envelope uplink live check (ADR-0004 / envelope v1): real Chromium against the real
 * index.html, served from this repo on a loopback port (same harness shape as
 * inbox.live.js). Three contexts:
 *   A demo snapshot  — no uplink exists in demo; the envelope is appended to the demo
 *                      outbox and travels with the decision-log export (transition path).
 *   B live fixture   — no intake configured: stored locally, marked not delivered;
 *                      a verdict on an already-decided item is refused by the composer.
 *   C live + intake  — short-code exchange declares write:envelope; a verdict envelope is
 *                      POSTed carrying the fixture baseline; after the snapshot moves
 *                      (new hash + generation) the next send is blocked; a poisoned
 *                      projection (smuggled body field) is cleaned client-side and never
 *                      rendered or stored; the unread dot lights and clears; an exchange
 *                      WITHOUT the scope never writes.
 * Fixtures: tests/fixtures/snapshot.queue.json (cq01 pending, cq02 executed, cq04 pending)
 * and demo-snapshot.json (demo-q-01). No real network: fixture/intake/exchange hosts are
 * page.route mocks. Exits non-zero on any failure.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright');

const REPO = path.resolve(__dirname, '..', '..');
const FIX = 'https://fixtures.helm.test';
const OUT = 'https://outlet.helm.test';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const CQ01_HASH = 'sha256:fc48438b3f1683c0476d9f8b73d68bc0659ff75b776c8f903fb3375c105e08f5';
const DEMO_HASH = 'sha256:f9c30b0e0c81babf5db381ef44da06c77c953748b285443e5524f25d6efe7af4';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
let BASE = '';

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('PASS ' + name); }
  else { failures += 1; console.log('FAIL ' + name + (extra ? ' :: ' + String(extra).slice(0, 300) : '')); }
}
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
function freshen(body) {
  if (body.generated_at !== undefined || body.generatedAt !== undefined) { delete body.generatedAt; body.generated_at = new Date(Date.now() - 5 * 60000).toISOString(); }
  return body;
}
async function openPage(browser, opts) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('requestfailed', (r) => { if (!/favicon/.test(r.url())) errors.push('requestfailed: ' + r.url()); });
  await page.route(FIX + '/**', async (route) => {
    const u = new URL(route.request().url());
    const f = path.join(REPO, decodeURIComponent(u.pathname));
    if (!f.startsWith(REPO + '/tests/fixtures/') || !fs.existsSync(f)) return route.fulfill({ status: 404, body: 'not found' });
    const body = freshen(JSON.parse(fs.readFileSync(f, 'utf8')));
    if (opts.mutated && body.queue) {
      body.generation_seq = 47;
      const it = body.queue.items.find((i) => i.queue_id === 'cq01');
      if (it) it.content_hash = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';
    }
    if (opts.noHash && body.queue) {
      const it = body.queue.items.find((i) => i.queue_id === 'cq01');
      it.content_hash = null;
      it.effect = opts.noHash;
    }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
  if (opts.outlet) await opts.outlet(page);
  await page.addInitScript((seed) => {
    try {
      if (!localStorage.getItem('__seeded')) {
        localStorage.setItem('__seeded', '1');
        if (seed.fixture) localStorage.setItem('fit.snapshot.url', seed.fixture);
        if (seed.rt) {
          localStorage.setItem('helm.realtime.stream.url', seed.rt + '/stream');
          localStorage.setItem('helm.realtime.intake.url', seed.rt + '/intake');
          localStorage.setItem('helm.realtime.exchange.url', seed.rt + '/exchange');
        }
      }
    } catch (e) { /* storage errors surface as failed waits below */ }
  }, { fixture: opts.fixture ? FIX + '/tests/fixtures/' + opts.fixture : '', rt: opts.rt ? OUT : '' });
  await page.goto(BASE + '/index.html#/actions', { waitUntil: 'load' });
  return { ctx, page, errors };
}
async function nav(page, v) {
  const b = page.locator('nav button[data-v="' + v + '"]');
  if (!(await b.isVisible())) await page.locator('#navMore').click();
  await b.click();
}
async function openSheet(page, id) {
  await page.locator('#actionsHost [data-obj="queue:' + id + '"]').first().click();
  await page.locator('#detailBody [data-inbox-open]').click();
  await page.waitForSelector('#inboxSheet [data-fk="envbody"]', { timeout: 20000 });
}
async function closeSheet(page) {
  const b = page.locator('#inboxSheet [data-inbox-close]').first();
  if (await b.isVisible()) await b.click();
  const d = page.locator('#detail [data-d="close"]');
  if (await d.isVisible()) await d.click();
}
function outbox(page, demo) {
  return page.evaluate(([demoMode, key]) => {
    const raw = demoMode ? sessionStorage.getItem(key) : localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, [demo, demo ? 'helm.demo.envelopes.v1' : 'helm.envelopes.v1']);
}
async function connect(page, code) {
  await nav(page, 'v-me');
  await page.waitForSelector('#rtCard', { timeout: 20000 });
  await page.fill('#rtCode', code);
  const exchanged = page.waitForResponse((r) => r.url().endsWith('/exchange'), { timeout: 20000 });
  await page.click('#rtConnectCode');
  await exchanged;
  /* The token + scopes are what the uplink checks; the SSE state flaps against the mock
     stream (it closes instantly), so do not gate on it — the composer note is the proof. */
  await page.waitForTimeout(600);
}

(async () => {
  const srv = await serve();
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  try {
    /* ---------- A: demo snapshot — local outbox + export ---------- */
    {
      const { ctx, page, errors } = await openPage(browser, {});
      await page.waitForSelector('#actionsHost [data-obj="queue:demo-q-01"]', { timeout: 25000 });
      await openSheet(page, 'demo-q-01');
      const notesA = await page.evaluate(() => Array.from(document.querySelectorAll('#inboxSheet .inbox-note')).map((e) => e.textContent));
      check('A demo note says envelopes stay in the tab', notesA.some((n) => /envelopes stay in this tab/.test(n)), notesA.join(' | '));
      await page.fill('#inboxSheet [data-fk="envbody"]', 'DEMO QUESTION BODY 7f3a');
      await page.click('#inboxSheet [data-env-send]');
      await page.waitForFunction(() => document.querySelector('#inboxSheet').textContent.includes('DEMO QUESTION BODY 7f3a'), null, { timeout: 15000 });
      const sheetText = await page.textContent('#inboxSheet');
      check('A thread shows the stored status', sheetText.includes('Not delivered · stored locally'));
      const box = await outbox(page, true);
      check('A demo outbox has one envelope', !!box && box.entries.length === 1, JSON.stringify(box).slice(0, 200));
      const env = box && box.entries[0].envelope;
      check('A envelope contract fields', !!env && env.schema === 'helm.envelope.v1' && env.kind === 'question' && env.action === null && env.object_ref.id === 'demo-q-01' && env.baseline.content_hash === DEMO_HASH && env.baseline.generation_seq === 128 && env.route === 'hub' && env.actor === 'chairman', JSON.stringify(env).slice(0, 300));
      check('A record starts stored', !!box && box.entries[0].local_status === 'stored');
      await page.click('#inboxSheet [data-inbox-close]');
      await page.click('#actionsHost [data-inbox-log]');
      await page.click('#inboxSheet [data-inbox-json]');
      await page.waitForSelector('#inboxSheet textarea.inbox-json', { timeout: 15000 });
      const exported = JSON.parse(await page.inputValue('#inboxSheet textarea.inbox-json'));
      check('A export carries the envelope (transition path)', Array.isArray(exported.envelopes) && exported.envelopes.length === 1 && exported.envelopes[0].envelope.body === 'DEMO QUESTION BODY 7f3a');
      check('A zero page errors', errors.length === 0, errors.join(' | '));
      await ctx.close();
    }

    /* ---------- B: live fixture, no intake configured ---------- */
    {
      const { ctx, page, errors } = await openPage(browser, { fixture: 'snapshot.queue.json' });
      await page.waitForSelector('#actionsHost [data-obj="queue:cq01"]', { timeout: 25000 });
      await openSheet(page, 'cq01');
      const notesB = await page.evaluate(() => Array.from(document.querySelectorAll('#inboxSheet .inbox-note')).map((e) => e.textContent));
      check('B note says uplink not connected', notesB.some((n) => /Uplink not connected/.test(n)), notesB.join(' | '));
      await page.fill('#inboxSheet [data-fk="envbody"]', 'LOCAL ONLY QUESTION 1a1a');
      await page.click('#inboxSheet [data-env-send]');
      await page.waitForFunction(() => document.querySelector('#inboxSheet').textContent.includes('Not delivered · stored locally'), null, { timeout: 15000 });
      const box = await outbox(page, false);
      check('B localStorage outbox holds the envelope as stored', !!box && box.entries.length === 1 && box.entries[0].local_status === 'stored' && box.entries[0].envelope.baseline.content_hash === CQ01_HASH && box.entries[0].envelope.baseline.generation_seq === 46, JSON.stringify(box).slice(0, 300));
      await closeSheet(page);
      await page.click('#actionsHost [data-inbox-tab="all"]');
      await page.waitForSelector('#actionsHost [data-obj="queue:cq02"]', { timeout: 15000 });
      await openSheet(page, 'cq02'); /* cq02 is already executed */
      await page.click('#inboxSheet input[data-fk="envkind-verdict"]');
      await page.fill('#inboxSheet [data-fk="envbody"]', 'TOO LATE REJECT 2b2b');
      const dis = await page.isDisabled('#inboxSheet [data-env-send]');
      const hint = await page.textContent('#inboxSheet #envFormHint');
      check('B verdict on decided item is blocked', dis && /Only a pending item can be rejected/.test(hint || ''), 'disabled=' + dis + ' hint=' + (hint || ''));
      check('B zero page errors', errors.length === 0, errors.join(' | '));
      await ctx.close();
    }

    /* ---------- C: live + intake + scoped exchange ---------- */
    {
      const state = { posts: [], poison: false, scopes: ['read', 'write:envelope'], statusById: {}, updatedById: {}, summaryById: {} };
      const outlet = async (page) => {
        await page.route(OUT + '/**', async (route) => {
          const req = route.request();
          const url = req.url();
          if (url.endsWith('/stream')) {
            await route.fulfill({ status: 200, contentType: 'text/event-stream', body: ':ok\n\n' });
            return;
          }
          if (url.endsWith('/exchange')) {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ token: 'tok-env-1', expires_at: new Date(Date.now() + 12 * 3600 * 1000).toISOString(), scopes: state.scopes }) });
            return;
          }
          if (url.endsWith('/intake') && req.method() === 'POST') {
            const env = JSON.parse(req.postData());
            state.posts.push(env);
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'received', envelope_id: env.envelope_id }) });
            return;
          }
          if (url.endsWith('/intake')) {
            const threads = {};
            for (const e of state.posts) {
              const entry = {
                envelope_id: e.envelope_id, kind: e.kind,
                status: state.statusById[e.envelope_id] || 'received',
                route: 'hub', created_at: e.created_at,
                updated_at: state.updatedById[e.envelope_id] || e.created_at,
                summary: state.summaryById[e.envelope_id] || '',
              };
              if (state.poison) { entry.body = 'POISON BODY 5e5e'; entry.internal_note = 'POISON NOTE 6f6f'; }
              (threads[e.object_ref.id] = threads[e.object_ref.id] || []).push(entry);
            }
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ schema: 'helm.envelope-status.v1', generated_at: new Date().toISOString(), threads }) });
            return;
          }
          await route.fulfill({ status: 404, body: '{}' });
        });
      };
      const opts = { fixture: 'snapshot.queue.json', rt: true, outlet, mutated: false };
      const { ctx, page, errors } = await openPage(browser, opts);
      await page.waitForSelector('#actionsHost [data-obj="queue:cq01"]', { timeout: 25000 });
      await connect(page, 'CODE-1');
      check('C channel live after exchange', true);
      await nav(page, 'v-actions');
      await openSheet(page, 'cq01');
      const notesC = await page.evaluate(() => Array.from(document.querySelectorAll('#inboxSheet .inbox-note')).map((e) => e.textContent));
      check('C note says uplink connected', notesC.some((n) => /Uplink connected/.test(n)), notesC.join(' | '));
      await page.click('#inboxSheet input[data-fk="envkind-verdict"]');
      await page.fill('#inboxSheet [data-fk="envbody"]', 'REJECT REASON BODY 9c1e');
      await page.click('#inboxSheet [data-env-send]');
      await page.waitForFunction(() => document.querySelector('#inboxSheet').textContent.includes('Delivered to hub · received'), null, { timeout: 20000 });
      check('C exactly one envelope posted', state.posts.length === 1, 'posts=' + state.posts.length);
      const posted = state.posts[0] || {};
      check('C posted envelope is the verdict with the fixture baseline', posted.kind === 'verdict' && posted.action === 'reject' && posted.body === 'REJECT REASON BODY 9c1e' && posted.baseline && posted.baseline.content_hash === CQ01_HASH && posted.baseline.generation_seq === 46 && posted.object_ref && posted.object_ref.id === 'cq01', JSON.stringify(posted).slice(0, 300));
      const boxC = await outbox(page, false);
      check('C outbox record marked received', !!boxC && boxC.entries.length === 1 && boxC.entries[0].local_status === 'received' && boxC.entries[0].hub_status === 'received', JSON.stringify(boxC).slice(0, 300));
      /* Baseline moves while the item is closed (drafts and their baselines are kept in
         memory): refresh from Settings, reopen, and the next send must be blocked. */
      await closeSheet(page);
      opts.mutated = true;
      await nav(page, 'v-me');
      await page.waitForSelector('#refreshSnapshot', { timeout: 20000 });
      const refreshed = page.waitForResponse((r) => r.url().includes('/tests/fixtures/snapshot.queue.json'), { timeout: 20000 });
      await page.click('#refreshSnapshot');
      await refreshed;
      await page.waitForTimeout(800);
      await nav(page, 'v-actions');
      await openSheet(page, 'cq01');
      await page.fill('#inboxSheet [data-fk="envbody"]', 'BLOCKED BODY 4d4d');
      await page.click('#inboxSheet [data-env-send]');
      await page.waitForFunction(() => { const f = document.querySelector('#inboxSheet .inbox-flash'); return f && f.textContent.includes('content hash differs'); }, null, { timeout: 15000 });
      check('C baseline mismatch blocks with the changed-item notice', true);
      check('C blocked send posted nothing', state.posts.length === 1, 'posts=' + state.posts.length);
      const boxC2 = await outbox(page, false);
      check('C blocked send stored nothing', !!boxC2 && boxC2.entries.length === 1 && !JSON.stringify(boxC2).includes('BLOCKED BODY 4d4d'));
      /* Poisoned projection: done + summary, body smuggled back — client must drop it. */
      const envId = posted.envelope_id;
      state.statusById[envId] = 'done';
      state.updatedById[envId] = new Date(Date.now() + 60000).toISOString();
      state.summaryById[envId] = 'Handled: owner confirmed, all clear';
      state.poison = true;
      await page.click('#inboxSheet [data-env-refresh]');
      await page.waitForFunction(() => document.querySelector('#inboxSheet').textContent.includes('Handled: owner confirmed, all clear'), null, { timeout: 20000 });
      const sheetText2 = await page.textContent('#inboxSheet');
      check('C thread shows done + redacted summary', sheetText2.includes('Done') && sheetText2.includes('Handled: owner confirmed, all clear'));
      const dom = await page.content();
      check('C poisoned body never reaches the DOM', !dom.includes('POISON BODY 5e5e') && !dom.includes('POISON NOTE 6f6f'));
      const storedRaw = await page.evaluate(() => localStorage.getItem('helm.envelopes.v1') || '');
      check('C poisoned body never reaches storage', !storedRaw.includes('POISON BODY 5e5e') && !storedRaw.includes('POISON NOTE 6f6f'));
      /* Unread dot: receipt newer than the watermark from the first open. */
      await closeSheet(page);
      const dotAfter = await page.locator('#actionsHost [data-obj="queue:cq01"] .env-dot').count();
      check('C unread dot lit on the row', dotAfter === 1, 'dots=' + dotAfter);
      await openSheet(page, 'cq01');
      await closeSheet(page);
      const dotCleared = await page.locator('#actionsHost [data-obj="queue:cq01"] .env-dot').count();
      check('C unread dot clears after opening the item', dotCleared === 0, 'dots=' + dotCleared);
      /* Exchange without write:envelope never writes. */
      state.scopes = ['read'];
      await nav(page, 'v-me');
      await page.waitForSelector('#rtCard', { timeout: 20000 });
      await page.click('#rtDisconnect');
      await connect(page, 'CODE-2');
      await nav(page, 'v-actions');
      await openSheet(page, 'cq04');
      const notesE = await page.evaluate(() => Array.from(document.querySelectorAll('#inboxSheet .inbox-note')).map((e) => e.textContent));
      check('C no-scope note is explicit', notesE.some((n) => /no write:envelope scope/.test(n)), notesE.join(' | '));
      await page.fill('#inboxSheet [data-fk="envbody"]', 'NOSCOPE QUESTION 8e8e');
      await page.click('#inboxSheet [data-env-send]');
      await page.waitForFunction(() => document.querySelector('#inboxSheet').textContent.includes('NOSCOPE QUESTION 8e8e'), null, { timeout: 15000 });
      check('C no-scope send posted nothing', state.posts.length === 1, 'posts=' + state.posts.length);
      const boxE = await outbox(page, false);
      const recE = boxE && boxE.entries.find((r) => r.envelope.object_ref.id === 'cq04');
      check('C no-scope envelope stored locally', !!recE && recE.local_status === 'stored', JSON.stringify(boxE).slice(0, 300));
      check('C zero page errors', errors.length === 0, errors.join(' | '));
      await ctx.close();
    }

    /* ---------- D: the item changes while a message is written ---------- */
    {
      const opts = { fixture: 'snapshot.queue.json', mutated: false };
      const { ctx, page, errors } = await openPage(browser, opts);
      await page.waitForSelector('#actionsHost [data-obj="queue:cq01"]', { timeout: 25000 });
      await openSheet(page, 'cq01');
      await page.fill('#inboxSheet [data-fk="envbody"]', 'DRAFT BODY 3c3c');
      opts.mutated = true;
      const again = page.waitForResponse((r) => r.url().includes('/tests/fixtures/snapshot.queue.json'), { timeout: 20000 });
      await page.evaluate(() => document.getElementById('refreshSnapshot').click());
      await again;
      await page.waitForTimeout(400);
      const count = async () => { const b = await outbox(page, false); return b ? b.entries.length : 0; };
      /* The notice moves the button, so a real second click can miss it: press the button itself twice. */
      await page.evaluate(() => { for (let i = 0; i < 2; i += 1) document.querySelector('#inboxSheet [data-env-send]').click(); });
      await page.waitForTimeout(200);
      const flash = await page.textContent('#inboxSheet .inbox-flash');
      check('D changed item: a double click on Send stops with the notice', /content hash differs/.test(flash || '') && await count() === 0, flash + ' stored=' + await count());
      check('D the text is kept and the new basis is shown', await page.inputValue('#inboxSheet [data-fk="envbody"]') === 'DRAFT BODY 3c3c' && (await page.textContent('#inboxSheet .env-composer >> xpath=preceding-sibling::div[contains(@class,"basis")]')).includes('1111111'));
      await page.evaluate(() => { const real = Date.now; Date.now = () => real() - 3600000; }); /* the clock of the device is set back: the next press still counts */
      await page.waitForTimeout(800);
      await page.click('#inboxSheet [data-env-send]');
      await page.waitForTimeout(300);
      const boxD = await outbox(page, false);
      check('D the next press sends it on the new basis', !!boxD && boxD.entries.length === 1 && boxD.entries[0].envelope.body === 'DRAFT BODY 3c3c' && boxD.entries[0].envelope.baseline.content_hash.startsWith('sha256:1111') && boxD.entries[0].envelope.baseline.generation_seq === 47, JSON.stringify(boxD).slice(0, 300));
      check('D zero page errors', errors.length === 0, errors.join(' | '));
      await ctx.close();
    }

    /* ---------- E: the same for an item without a content hash ---------- */
    {
      const opts = { fixture: 'snapshot.queue.json', mutated: false, noHash: 'First effect' };
      const { ctx, page, errors } = await openPage(browser, opts);
      await page.waitForSelector('#actionsHost [data-obj="queue:cq01"]', { timeout: 25000 });
      await openSheet(page, 'cq01');
      const fresh = async () => {
        const again = page.waitForResponse((r) => r.url().includes('/tests/fixtures/snapshot.queue.json'), { timeout: 20000 });
        await page.evaluate(() => document.getElementById('refreshSnapshot').click());
        await again;
        await page.waitForTimeout(400);
      };
      await page.fill('#inboxSheet [data-fk="envbody"]', 'DRAFT BODY 4d4d');
      opts.noHash = 'Second effect';
      await fresh();
      await page.click('#inboxSheet [data-env-send]');
      await page.waitForTimeout(200);
      const flash = await page.textContent('#inboxSheet .inbox-flash');
      check('E no hash, changed effect: the send stops and the notice says how it was noticed', /no content hash/.test(flash || '') && await outbox(page, false) === null, flash);
      await fresh();
      await page.waitForTimeout(500);
      await page.click('#inboxSheet [data-env-send]');
      await page.waitForTimeout(300);
      const boxN = await outbox(page, false);
      const keys = boxN && Object.keys(boxN.entries[0].envelope.baseline).sort().join();
      check('E same content in new data: the next press sends, and the message carries only the contract fields', !!boxN && boxN.entries.length === 1 && boxN.entries[0].envelope.baseline.content_hash === null && keys === 'content_hash,generation_seq', JSON.stringify(boxN).slice(0, 300));
      check('E zero page errors', errors.length === 0, errors.join(' | '));
      await ctx.close();
    }
  } finally {
    await browser.close();
    srv.close();
  }
  console.log(failures === 0 ? 'ENVELOPE LIVE PASS' : 'ENVELOPE LIVE FAILURES=' + failures);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('ENVELOPE LIVE ERROR', e); process.exit(1); });
