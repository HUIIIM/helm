// Live test for the ontology console and its action queue: two widths (390 / 1440), every queue fixture, zero-PAGEERROR gate.
// Run from anywhere:  node tests/live/inbox.live.js [shots-dir]
// Needs: Node 18+ and Playwright with Chromium (require('playwright')). The script serves the repo itself on a free
// 127.0.0.1 port; nothing is written outside the shots directory (default: <tmp>/helm-live-shots).
// Exit code: 0 = all assertions pass, 1 = at least one assertion failed, 2 = harness error.
const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const REPO = path.resolve(__dirname, '..', '..');
const { createHandler } = require('../../server/index.js');
let BASE = '';
let SERVER = null; // firstFrameFlow: null, { html } (a newer deploy) or { down: true } (offline)
// The app accepts https snapshot URLs only (F-1), so fixtures are served under an https test host and fulfilled from the repo by a route.
const FIX = 'https://fixtures.helm.test';
let API = null; // liveFlow: the real handler of server/index.js over a test adapter; null = this origin has no live service
const SW_VERSION = (fs.readFileSync(path.join(REPO, 'sw.js'), 'utf8').match(/SW_VERSION = '([^']+)'/) || [])[1];
const SHOTS = process.argv[2] || path.join(os.tmpdir(), 'helm-live-shots');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
function serve() {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      if (SERVER && SERVER.down) return req.socket.destroy();
      const u = new URL(req.url, 'http://x');
      if (API && /^\/(api\/|health$)/.test(u.pathname)) return API(req, res);
      if (SERVER && SERVER.html && /^\/(index\.html)?$/.test(u.pathname)) { res.writeHead(200, { 'Content-Type': TYPES['.html'] }); return res.end(SERVER.html); }
      const f = path.join(REPO, decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname));
      if (!f.startsWith(REPO + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
      fs.createReadStream(f).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => { BASE = 'http://127.0.0.1:' + srv.address().port; resolve(srv); });
  });
}
let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ok   ' + name); }
  else { fail++; failures.push(name); console.log('  FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); }
}
// Fixtures are static files with fixed dates; the app judges freshness on generated_at (ADR-0001 §4.4). A fixture that
// carries generated_at is served with "5 minutes ago" so it reads as live; pass opts.generatedAt to serve a chosen value
// (null removes the field). Fixtures without generated_at are served unchanged.
function freshen(body, override) {
  if (override !== undefined) { if (override === null) { delete body.generated_at; delete body.generatedAt; } else body.generated_at = override; return body; }
  if (body.generated_at !== undefined || body.generatedAt !== undefined) { delete body.generatedAt; body.generated_at = new Date(Date.now() - 5 * 60000).toISOString(); }
  return body;
}
// The key of an activity: the source gives none, so the app makes one from its content. The demo moves its times, so there they do not count. Equal ones are counted.
const actKeys = (list, demo) => { const seen = {}; return list.map(a => { const s = JSON.stringify([a.display_title || null, a.type || null, null, a.subject_ref || null, null, demo ? null : a.date || null]); let x = 0xdeadbeef, y = 0x41c6ce57; for (const c of Array.from({ length: s.length }, (_, i) => s.charCodeAt(i))) { x = Math.imul(x ^ c, 2654435761); y = Math.imul(y ^ c, 1597334677); }
  x = Math.imul(x ^ (x >>> 16), 2246822507) ^ Math.imul(y ^ (y >>> 13), 3266489909); y = Math.imul(y ^ (y >>> 16), 2246822507) ^ Math.imul(x ^ (x >>> 13), 3266489909); const k = 'activity:h' + (4294967296 * (2097151 & y) + (x >>> 0)).toString(36); seen[k] = (seen[k] || 0) + 1; return k + (seen[k] > 1 ? '-' + seen[k] : ''); }); };
async function open(browser, w, h, fixture, opts) {
  opts = opts || {};
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: opts.dsf || 1, locale: opts.locale || 'zh-CN', acceptDownloads: true, hasTouch: !!opts.touch });
  const page = await ctx.newPage();
  const errs = [], reqs = [];
  page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text()); });
  page.on('request', r => reqs.push(r.method() + ' ' + r.url()));
  await page.route(FIX + '/**', async r => { const u = new URL(r.request().url()); const f = path.join(REPO, decodeURIComponent(u.pathname)); if (!f.startsWith(REPO + '/tests/fixtures/') || !fs.existsSync(f)) return r.fulfill({ status: 404, body: 'not found' }); await r.fulfill({ contentType: 'application/json', body: JSON.stringify(freshen(JSON.parse(fs.readFileSync(f, 'utf8')), opts.generatedAt)) }); });
  // Record every CSP violation the page reports (the page ships a meta CSP; see tests/node-check.js).
  await page.addInitScript(() => { window.__rtStates = []; new MutationObserver(ms => ms.forEach(m => { const v = m.target.getAttribute && m.target.getAttribute('data-rt-state'); if (v && window.__rtStates[window.__rtStates.length - 1] !== v) window.__rtStates.push(v); })).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-rt-state'] }); });
  await page.addInitScript(() => { window.__cspv = []; document.addEventListener('securitypolicyviolation', e => window.__cspv.push(e.violatedDirective + ' ' + e.blockedURI)); });
  // The link a point of the graph belongs to, worked out from the drawn lines: the nearest one; of lines within a pixel, the one whose own object (the start of the line) is nearer. Null when something else is on top.
  await page.addInitScript(() => { window.__linkOf = (x, y, lim = 1, top = true) => { const t = document.elementFromPoint(x, y); if (top && (!t || !t.matches('#gBody .hit,#gBody .wd'))) return null;
    const c = [...document.querySelectorAll('#gBody path.hit')].map(e => { const [a, b] = [0, e.getTotalLength()].map(l => e.getPointAtLength(l).matrixTransform(e.getScreenCTM())), dx = b.x - a.x, dy = b.y - a.y, u = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1))); return [Math.hypot(a.x + u * dx - x, a.y + u * dy - y), Math.hypot(a.x - x, a.y - y), e]; }), m = Math.min(...c.map(v => v[0]));
    return c.filter(v => v[0] <= m + lim).sort((v, w) => v[1] - w[1])[0][2]; }; });
  if (opts.route) await opts.route(page);
  await page.addInitScript((u) => { if (!localStorage.getItem('__seeded')) { localStorage.setItem('__seeded', '1'); if (u) localStorage.setItem('fit.snapshot.url', u); } }, fixture ? FIX + '/tests/fixtures/' + fixture : '');
  await page.goto(BASE + '/index.html#/' + (opts.view || 'actions'));
  await page.waitForTimeout(700);
  return { ctx, page, errs, reqs };
}
// The demo answers with JSON null: the page then has no snapshot at all and falls back to true local-only.
const NO_DEMO = { route: page => page.route('**/demo-snapshot.json', q => q.fulfill({ contentType: 'application/json', body: 'null' })) };
const HOST = '#actionsHost';
// Device views sit behind "More" on the phone's bottom bar.
async function nav(page, v) { const b = page.locator(`nav button[data-v="${v}"]`); if (!(await b.isVisible())) await page.locator('#navMore').click(); await b.click(); }
async function closeDetail(page) { const b = page.locator('#detail [data-d="close"]'); if (await b.isVisible()) await b.click(); }
async function closeSheet(page) { const b = page.locator('#inboxSheet [data-inbox-close]').first(); if (await b.isVisible()) await b.click(); await closeDetail(page); }
// The way to the local decision sheet: select the queue item (first listed without an id), then its Action panel button.
async function openSheet(page, id) {
  await closeSheet(page);
  await page.locator(id ? `${HOST} [data-obj="queue:${id}"]` : `${HOST} [data-obj]`).first().click();
  await page.locator('#detailBody [data-inbox-open]').click();
}
const log = page => page.evaluate(() => { const r = localStorage.getItem('helm.decisions.v1'); return r ? JSON.parse(r) : null; });
const logLen = async page => { const l = await log(page); return l ? l.entries.length : 0; };
// Two-step decision: step 1 (choice + reason, "next") never writes; step 2 is a separate confirm button.
async function decide(page, S, choice, reason) {
  const before = await logLen(page);
  if (choice) await S.locator('.inbox-opt').nth(choice === 'approve' ? 0 : 1).click();
  await S.locator('#inboxReason').fill(reason);
  await S.locator('#inboxSubmit').click();
  await S.locator('#inboxConfirm').waitFor();
  const mid = await logLen(page);
  await S.locator('#inboxConfirm').click();
  return { before, mid, after: await logLen(page) };
}

async function mainFlow(browser, w, h) {
  console.log(`\n== main fixture @ ${w}x${h}`);
  const { ctx, page, errs, reqs } = await open(browser, w, h, 'snapshot.queue.json', { dsf: 2 });
  const host = HOST;
  const H = page.locator(host);
  ok(await H.isVisible(), 'inbox host visible');
  const badge = () => page.locator('#navActN').textContent();
  ok((await badge()) === '31', 'signal capsule shows 31 awaiting decision');
  ok((await H.locator('.inbox-sum').textContent()).includes('队列 40 件 · 待你决定 31 · 待封印 0'), 'summary line 40 / 31 / 0');
  ok((await H.locator('.inbox-tab[aria-pressed="true"]').textContent()).startsWith('待决'), 'default tab is pending');
  const rowsTodo = await H.locator('[data-obj]').count();
  ok(rowsTodo === 31, 'all 31 pending rows listed', rowsTodo);
  await page.screenshot({ path: path.join(SHOTS, `inbox-list-${w}.png`), fullPage: w < 1024 });
  const allText = await H.textContent();
  ok(allText.includes('cq18 · ceo_ruling'), 'title fallback "cq18 · ceo_ruling"');
  ok(allText.includes('Tooling budget cap'), 'title_map title shown when present (cq01)');
  ok(allText.includes('effect 未记录'), 'null effect rendered as words');
  ok(allText.includes('actor 未记录'), 'null actor rendered as words');
  ok(allText.includes('提请时间未记录'), 'null requested_at rendered as words');
  // first row is the longest-waiting item
  const firstId = await H.locator('[data-obj]').first().getAttribute('data-obj');
  const expectFirst = await page.evaluate(async () => { const d = await (await fetch('/tests/fixtures/snapshot.queue.json')).json(); const p = d.queue.items.filter(i => i.state === 'pending' && i.requested_at).sort((a, b) => a.requested_at < b.requested_at ? -1 : 1); return p[0].queue_id; });
  ok(firstId === 'queue:' + expectFirst, 'pending sorted longest-waiting first', [firstId, expectFirst]);
  // tabs
  await H.locator('[data-inbox-tab="approved"]').click();
  ok(await H.locator('[data-obj]').count() === 4, 'approved tab: 4');
  await H.locator('[data-inbox-tab="rejected"]').click();
  ok(await H.locator('[data-obj]').count() === 2, 'rejected tab: 2');
  await H.locator('[data-inbox-tab="executed"]').click();
  ok(await H.locator('[data-obj]').count() === 2, 'executed tab: 2');
  await H.locator('[data-inbox-tab="unknown"]').click();
  ok(await H.locator('[data-obj]').count() === 1, 'unknown tab: 1');
  await H.locator('[data-inbox-tab="all"]').click();
  ok(await H.locator('[data-obj]').count() === 40, 'all tab: 40');
  ok((await H.locator('[data-inbox-tab="logged"]').count()) === 0, 'logged tab hidden while empty');
  await H.locator('[data-inbox-tab="todo"]').click();

  // detail: cq18
  await openSheet(page, 'cq18');
  const S = page.locator('#inboxSheet');
  ok(await S.isVisible(), 'detail sheet opens');
  ok((await S.locator('#inboxSheetTitle').textContent()) === 'cq18 · ceo_ruling', 'detail title uses fallback');
  ok((await S.textContent()).includes('无显示标题（title_map 无此件）'), 'fallback note shown');
  ok(await S.locator('.inbox-f').count() === 13, 'all 13 fields listed (decided_by included)');
  const fields = await S.locator('.inbox-fields').textContent();
  ok(fields.includes('decided_by待决') && fields.includes('decided_at待决') && fields.includes('decided_via待决') && fields.includes('decision_note待决'), 'decided_* null shown as 待决');
  ok(fields.includes('无关联对象'), 'null subject_ref shown as words');
  ok((await S.locator('.inbox-verbatim').first().textContent()) === 'Record the ruling on external issue references in the decision register', 'text effect rendered verbatim');
  ok(await S.locator('.inbox-diff').count() === 0, 'no diff table for a text effect');
  ok((await S.textContent()).includes('决定记录于本地日志、经日志回写中枢确认队列'), 'local-log notice present in detail');
  // D-09 reason gate
  const submit = S.locator('#inboxSubmit');
  ok(await submit.isDisabled(), 'submit disabled initially');
  await S.locator('#inboxReason').fill('reason only');
  ok(await submit.isDisabled(), 'submit disabled with reason but no choice');
  await S.locator('#inboxReason').fill('');
  await S.locator('.inbox-opt').first().click();
  ok(await submit.isDisabled(), 'submit disabled with choice but no reason');
  await S.locator('#inboxReason').fill('   \n  ');
  ok(await submit.isDisabled(), 'submit disabled with whitespace-only reason');
  // forced submit without a reason must not write
  await page.evaluate(() => { document.getElementById('inboxForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); });
  ok((await log(page)) === null, 'forced submit without a reason writes nothing');
  await page.screenshot({ path: path.join(SHOTS, `inbox-detail-gate-${w}.png`) });
  await S.locator('#inboxReason').fill('Rule recorded; external issue refs stay out of the projection.');
  ok(await submit.isEnabled(), 'submit enabled with choice + reason');
  ok((await submit.textContent()) === '下一步：确认批准', 'step-1 label names the action and says it is not the final step');
  await submit.click();
  ok(await S.locator('#inboxConfirm').isVisible() && await S.locator('#inboxForm').count() === 0, 'step 2 is a separate review panel');
  ok((await log(page)) === null, 'step 1 writes nothing');
  ok((await S.locator('.inbox-confirm').textContent()).includes('Rule recorded; external issue refs stay out of the projection.'), 'review panel restates the reason verbatim');
  await page.screenshot({ path: path.join(SHOTS, `inbox-detail-review-${w}.png`) });
  await S.locator('[data-inbox-back]').click();
  ok((await S.locator('#inboxReason').inputValue()).startsWith('Rule recorded') && await S.locator('.inbox-opt input[value="approve"]').isChecked(), 'back to edit keeps choice and reason');
  ok((await log(page)) === null, 'back to edit writes nothing');
  await S.locator('#inboxSubmit').click();
  await S.locator('[data-inbox-step="1"]').click();
  await S.locator('[data-inbox-step="-1"]').click();
  ok(await S.locator('#inboxConfirm').count() === 0 && await S.locator('#inboxForm').count() === 1, 'leaving the item drops the review step (back at step 1)');
  ok((await log(page)) === null, 'navigating away from step 2 writes nothing');
  await S.locator('#inboxSubmit').click();
  await S.locator('#inboxConfirm').click();
  let lg = await log(page);
  ok(lg && lg.schema === 'helm.decision-log.v1' && lg.entries.length === 1, 'one entry appended to helm.decisions.v1');
  const e1 = lg.entries[0];
  ok(e1.queue_id === 'cq18' && e1.action === 'approve' && e1.proposed_state === 'approved' && e1.decision_note.startsWith('Rule recorded') && e1.delivery === 'local_only' && e1.decided_via === 'helm-pwa-local-log', 'entry fields', e1);
  ok(e1.basis && /^sha256:[0-9a-f]{64}$/.test(e1.basis.content_hash) && e1.basis.generation_seq === 46 && e1.basis.snapshot_state === 'live', 'entry bound to content_hash + generation', e1.basis);
  ok(typeof e1.reviewed_at === 'string' && Date.parse(e1.reviewed_at) <= Date.parse(e1.decided_at), 'entry carries both step timestamps (reviewed_at <= decided_at)');
  ok((await S.locator('.inbox-flash').textContent()).includes('已记入本地日志并回读确认。尚未回写中枢'), 'saved flash states not written back');
  ok((await S.locator('.inbox-entry .tags').first().textContent()).includes('待封印 · 未回写'), 'entry tagged awaiting seal, not written back');
  await page.screenshot({ path: path.join(SHOTS, `inbox-detail-saved-${w}.png`) });
  ok((await badge()) === '30', 'capsule drops to 30 after local decision');
  ok((await H.locator('.inbox-sum').textContent()).includes('待你决定 30 · 待封印 1'), 'summary 30 / 1');
  // next pending
  await S.locator('[data-inbox-nexttodo]').click();
  const nextTitle = await S.locator('#inboxSheetTitle').textContent();
  ok(nextTitle !== 'cq18 · ceo_ruling', 'next-pending moves to another item', nextTitle);
  await page.keyboard.press('Escape');
  ok(!(await S.isVisible()) && await page.locator('#detail').isVisible(), 'Esc closes the sheet only; the object stays open');
  await page.keyboard.press('Escape');
  ok(!(await page.locator('#detail').isVisible()), 'a second Esc closes the object');
  // logged tab + re-decide + withdraw
  await H.locator('[data-inbox-tab="logged"]').click();
  ok(await H.locator('[data-obj]').count() === 1 && (await H.locator('.inbox-local').textContent()).includes('本地已记录：批准 · 待封印（未回写）'), 'logged tab shows the item with a not-written-back marker');
  await openSheet(page, 'cq18');
  await S.locator('[data-inbox-mode="redecide"]').click();
  ok(await S.locator('#inboxSubmit').isDisabled(), 're-decide form starts disabled');
  let st = await decide(page, S, 'reject', 'Changed my mind: reject.');
  ok(st.mid === st.before && st.after === st.before + 1, 're-decide: step 1 writes nothing, step 2 writes one entry', st);
  lg = await log(page);
  ok(lg.entries.length === 2 && lg.entries[1].action === 'reject' && lg.entries[1].supersedes === lg.entries[0].log_id && lg.entries[0].action === 'approve', 're-decide appends and links supersedes; first entry kept');
  ok(await S.locator('.inbox-entry').count() === 2 && (await S.locator('.inbox-entry.is-old').count()) === 1, 'item history shows both, older marked superseded');
  await S.locator('[data-inbox-mode="withdraw"]').click();
  ok(await S.locator('#inboxSubmit').isDisabled(), 'withdraw needs a reason too');
  st = await decide(page, S, null, 'Withdrawn pending the upstream ruling.');
  ok(st.mid === st.before && st.after === st.before + 1, 'withdraw: two steps as well', st);
  lg = await log(page);
  ok(lg.entries.length === 3 && lg.entries[2].action === 'withdraw' && lg.entries[2].proposed_state === null, 'withdraw appended (append-only log, 3 entries)');
  ok(await S.locator('#inboxForm').count() === 1 && await S.locator('.inbox-choice').count() === 1, 'after withdraw the decide form is back');
  await closeSheet(page);
  ok((await badge()) === '31', 'capsule back to 31 after withdraw');
  // hub-decided and unknown items are closed
  await H.locator('[data-inbox-tab="approved"]').click();
  await openSheet(page);
  ok(await S.locator('#inboxForm').count() === 0 && (await S.textContent()).includes('中枢队列已有决定，不在此改写'), 'approved item: no form');
  ok(!(await S.locator('.inbox-fields').textContent()).includes('decided_at待决'), 'approved item shows its decided_at');
  await closeSheet(page);
  await H.locator('[data-inbox-tab="unknown"]').click();
  await openSheet(page);
  ok(await S.locator('#inboxForm').count() === 0 && (await S.textContent()).includes('fail-closed'), 'unknown-state item: closed (fail-closed)');
  await closeSheet(page);
  // subject link -> object detail
  await H.locator('[data-inbox-tab="all"]').click();
  await openSheet(page, 'cq01');
  ok((await S.locator('#inboxSheetTitle').textContent()) === 'Tooling budget cap', 'titled item uses title_map title');
  ok((await S.locator('.inbox-d-sub').textContent()).includes('cq01'), 'queue_id still shown next to a display title');
  await S.locator('[data-inbox-subject-type]').click();
  ok(!(await S.isVisible()), 'subject link closes the sheet');
  ok(await page.locator('#dTitle').textContent() === 'Ship Helm overview', 'subject link opens the goal object');
  await closeDetail(page);
  // decision log sheet + export
  await H.locator('[data-inbox-log]').click();
  ok((await S.locator('#inboxSheetTitle').textContent()) === '决策日志' && await S.locator('.inbox-entry').count() === 3, 'log sheet lists 3 entries');
  ok((await S.textContent()).includes('PWA 阶段不接令牌，本日志不含任何凭据'), 'log sheet states no token / no credentials');
  const [dl] = await Promise.all([page.waitForEvent('download'), S.locator('[data-inbox-export]').click()]);
  const dlPath = path.join(SHOTS, `export-${w}.json`);
  await dl.saveAs(dlPath);
  const ex = JSON.parse(fs.readFileSync(dlPath, 'utf8'));
  ok(/^helm-decision-log-\d{8}-\d{6}\.json$/.test(dl.suggestedFilename()) && ex.schema === 'helm.decision-log.v1' && ex.delivery === 'local_only' && ex.entries.length === 3 && ex.shell_version === SW_VERSION, 'export file parses: schema, delivery=local_only, 3 entries', dl.suggestedFilename());
  await S.locator('[data-inbox-json]').click();
  ok(JSON.parse(await S.locator('.inbox-json').inputValue()).entries.length === 3, 'JSON text view matches');
  await page.screenshot({ path: path.join(SHOTS, `inbox-log-${w}.png`) });
  await closeSheet(page);
  // command surface -> object -> item sheet
  await page.locator('#searchBtn').click();
  await page.locator('#cmd-input').fill('cq27');
  ok(await page.locator('#cmd-list .st').count() === 1, 'search by queue_id finds one item');
  await page.keyboard.press('Enter');
  ok((await page.locator('#dTitle').textContent()) === 'cq27 · ceo_ruling', 'search result opens the object');
  await page.locator('#detailBody [data-inbox-open]').click();
  ok((await S.locator('#inboxSheetTitle').textContent()) === 'cq27 · ceo_ruling', 'its action opens the item sheet');
  await closeSheet(page);
  // Me view card
  await nav(page, 'v-me');
  ok((await page.locator('#inboxLogCard').textContent()).includes('3 条记录'), 'Me view log card shows the count');
  // persistence across reload + storage hygiene
  await page.reload(); await page.waitForTimeout(700);
  lg = await log(page);
  ok(lg.entries.length === 3, 'log survives reload');
  const keys = await page.evaluate(() => Object.keys(localStorage).sort());
  ok(keys.every(k => !/token|secret|auth|credential|key$/i.test(k)), 'no token-like localStorage keys', keys);
  const dump = await page.evaluate(() => JSON.stringify(localStorage));
  ok(!/bearer|ghp_|\bsk-|authorization/i.test(dump), 'no credential-looking values in localStorage');
  console.log('  localStorage keys: ' + keys.join(', '));
  // network hygiene
  const nonGet = reqs.filter(r => !r.startsWith('GET '));
  const offOrigin = reqs.filter(r => !r.includes(BASE) && !r.includes(FIX + '/tests/fixtures/'));
  ok(nonGet.length === 0, 'no non-GET request was made', nonGet);
  ok(offOrigin.length === 0, 'no off-origin request was made', offOrigin);
  ok((await page.evaluate(() => window.__cspv)).length === 0, `zero CSP violations across the main flow @ ${w}`, await page.evaluate(() => window.__cspv));
  ok(errs.length === 0, `zero PAGEERROR / console errors @ ${w}`, errs);
  await ctx.close();
}

async function staleHashFlow(browser, w, h) {
  console.log(`\n== content_hash change after a local decision @ ${w}x${h}`);
  let mutate = false;
  const route = async page => {
    await page.route('**/tests/fixtures/snapshot.queue.json', async r => {
      const body = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/snapshot.queue.json'), 'utf8'));
      if (mutate) { const it = body.queue.items.find(i => i.queue_id === 'cq18'); it.effect = 'CHANGED effect text'; it.content_hash = 'sha256:' + 'ab'.repeat(32); body.generation_seq = 50; }
      await r.fulfill({ contentType: 'application/json', body: JSON.stringify(freshen(body)) });
    });
  };
  const { ctx, page, errs } = await open(browser, w, h, 'snapshot.queue.json', { route });
  const H = page.locator(HOST), S = page.locator('#inboxSheet');
  await openSheet(page, 'cq18');
  await decide(page, S, 'approve', 'Approve v1 content.');
  await closeSheet(page);
  ok((await H.locator('.inbox-sum').textContent()).includes('待你决定 30'), 'logged before the change (30 pending)');
  mutate = true;
  await page.reload(); await page.waitForTimeout(700);
  ok((await H.locator('.inbox-sum').textContent()).includes('待你决定 31 · 待封印 0'), 'after hash change the item is back in pending (31)');
  ok((await H.locator('[data-obj="queue:cq18"] .inbox-local').textContent()).includes('本地记录基于旧内容'), 'row flags the stale local record');
  await openSheet(page, 'cq18');
  ok((await S.textContent()).includes('此件内容哈希已变化'), 'detail warns about the hash change');
  ok(await S.locator('#inboxForm').count() === 1 && await S.locator('#inboxSubmit').isDisabled(), 'decision form is offered again, gated');
  ok(errs.length === 0, 'zero page errors', errs);
  await ctx.close();
}

async function sealFlow(browser, w, h) {
  console.log(`\n== seal: hub state catches up with the local record @ ${w}x${h}`);
  let hub = 'pending';
  const route = async page => {
    await page.route('**/tests/fixtures/snapshot.queue.json', async r => {
      const body = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/snapshot.queue.json'), 'utf8'));
      const it = body.queue.items.find(i => i.queue_id === 'cq20');
      if (hub !== 'pending') { it.state = hub; it.decided_at = '2026-11-13T09:00:00Z'; it.decided_via = 'ceo_chat'; it.decision_note = null; body.generation_seq = 51; }
      await r.fulfill({ contentType: 'application/json', body: JSON.stringify(freshen(body)) });
    });
  };
  const { ctx, page, errs } = await open(browser, w, h, 'snapshot.queue.json', { route });
  const H = page.locator(HOST), S = page.locator('#inboxSheet');
  await openSheet(page, 'cq20');
  await decide(page, S, 'approve', 'Approve cq20.');
  ok((await S.locator('.inbox-local-now .eyebrow').textContent()).includes('待封印 · 未回写'), 'pending hub item: local record awaiting seal');
  await closeSheet(page);
  hub = 'approved';
  await page.reload(); await page.waitForTimeout(700);
  await H.locator('[data-inbox-tab="approved"]').click();
  ok(await H.locator('[data-obj]').count() === 5, 'hub approved: item moves to the approved tab (5)');
  ok((await H.locator('[data-obj="queue:cq20"] .inbox-local').textContent()).includes('中枢已定 · 与本地记录一致（已批准）'), 'row: hub state matches the local record');
  await openSheet(page, 'cq20');
  ok(await S.locator('#inboxForm').count() === 0 && (await S.locator('.inbox-local-now').textContent()).includes('与本地记录一致'), 'detail: closed, seal line shown');
  ok((await S.locator('.inbox-entry .tags').first().textContent()).includes('与本地记录一致'), 'history entry tagged with the seal');
  await page.screenshot({ path: path.join(SHOTS, `inbox-sealed-${w}.png`) });
  await closeSheet(page);
  hub = 'rejected';
  await page.reload(); await page.waitForTimeout(700);
  await H.locator('[data-inbox-tab="rejected"]').click();
  ok((await H.locator('[data-obj="queue:cq20"] .inbox-local').textContent()).includes('中枢已定 · 与本地记录不同（中枢：已否决）'), 'row: hub decision differs from the local record');
  await H.locator('[data-inbox-log]').click();
  ok((await S.locator('.inbox-entry .tags').first().textContent()).includes('与本地记录不同'), 'log sheet shows the differing seal');
  ok(errs.length === 0, 'zero page errors', errs);
  await ctx.close();
}

async function freshnessFlow(browser, w, h) {
  console.log(`\n== freshness from generated_at (ADR-0001 §4.4) @ ${w}x${h}`);
  const top = page => page.locator('#topSignalText').textContent();
  const dataLine = page => page.locator('#pvAge').textContent();
  const iso = ms => new Date(Date.now() + ms).toISOString();
  let r = await open(browser, w, h, 'snapshot.queue.json');
  ok((await top(r.page)).startsWith('已连接'), 'generated 5 min ago: Live', await top(r.page));
  ok((await dataLine(r.page)).includes('数据生成于 5 分钟前'), 'data age shown (5 min)', await dataLine(r.page));
  ok(r.errs.length === 0, 'zero page errors (fresh)', r.errs); await r.ctx.close();

  r = await open(browser, w, h, 'snapshot.queue.json', { generatedAt: iso(-8 * 86400000) });
  ok((await top(r.page)).startsWith('快照较旧'), 'fetched just now but generated 8 days ago: Stale, not Live', await top(r.page));
  ok((await dataLine(r.page)).includes('数据生成于 8 天前'), 'data age shown (8 days)', await dataLine(r.page));
  await nav(r.page, 'v-me');
  ok((await r.page.locator('#snapshotStatus').textContent()).includes('数据生成于 8 天前'), 'Me view states the data age');
  await nav(r.page, 'v-actions');
  const H = r.page.locator(HOST), S = r.page.locator('#inboxSheet');
  await openSheet(r.page);
  ok((await S.locator('.inbox-warn').first().textContent()).includes('当前显示的不是实时快照（快照较旧'), 'inbox detail warns on stale data');
  ok((await S.locator('.inbox-warn').first().textContent()).includes('数据生成于 8 天前'), 'the warning names the data age, not the fetch age');
  await decide(r.page, S, 'approve', 'Decided on stale data.');
  const lg = await log(r.page);
  ok(lg.entries[0].basis.snapshot_state === 'stale', 'decision basis records snapshot_state=stale', lg.entries[0].basis);
  await r.page.screenshot({ path: path.join(SHOTS, `freshness-stale-${w}.png`) });
  ok(r.errs.length === 0, 'zero page errors (stale)', r.errs); await r.ctx.close();

  r = await open(browser, w, h, 'snapshot.queue.json', { generatedAt: null });
  ok((await top(r.page)).startsWith('快照较旧'), 'no generated_at: never Live', await top(r.page));
  ok((await dataLine(r.page)).includes('数据生成时间未知'), 'missing generated_at stated in words', await dataLine(r.page));
  ok(r.errs.length === 0, 'zero page errors (missing)', r.errs); await r.ctx.close();

  r = await open(browser, w, h, 'snapshot.queue.json', { generatedAt: iso(2 * 3600000) });
  ok((await top(r.page)).startsWith('快照较旧') && (await dataLine(r.page)).includes('晚于本机时间'), 'generated_at in the future: not Live, stated');
  ok(r.errs.length === 0, 'zero page errors (future)', r.errs); await r.ctx.close();

  r = await open(browser, w, h, 'snapshot.queue.json', { generatedAt: iso(-23 * 3600000) });
  ok((await top(r.page)).startsWith('已连接'), 'generated 23 h ago: still within the 24 h threshold');
  ok(r.errs.length === 0, 'zero page errors (23 h)', r.errs); await r.ctx.close();

  r = await open(browser, w, h, 'snapshot.queue.json', { generatedAt: 'not-a-date' });
  ok((await top(r.page)).startsWith('快照较旧') && (await dataLine(r.page)).includes('数据生成时间未知'), 'unparsable generated_at treated as missing');
  ok(r.errs.length === 0, 'zero page errors (unparsable)', r.errs); await r.ctx.close();

  r = await open(browser, w, h, 'snapshot.sample.json');
  ok((await top(r.page)).startsWith('已连接'), 'legacy camelCase generatedAt is read (sample fixture)', await top(r.page));
  ok(r.errs.length === 0, 'zero page errors (sample)', r.errs); await r.ctx.close();
}

async function cspFlow(browser, w, h) {
  console.log(`\n== content security policy @ ${w}x${h}`);
  const r = await open(browser, w, h, 'snapshot.queue.json');
  const p = r.page;
  const csp = await p.evaluate(() => { const m = document.querySelector('meta[http-equiv="Content-Security-Policy"]'); return m ? m.content : null; });
  ok(!!csp && /script-src 'sha256-[A-Za-z0-9+/=]+'/.test(csp) && !/unsafe-eval/.test(csp) && !/script-src[^;]*unsafe-inline/.test(csp), 'meta CSP present; scripts allowed by hash only', csp);
  ok((await p.locator(HOST + ' [data-obj]').count()) > 0 && (await p.locator('#topSignalText').textContent()).startsWith('已连接'), 'app runs and loads the https snapshot under the CSP');
  ok((await p.evaluate(() => window.__cspv)).length === 0, 'no violation during normal load', await p.evaluate(() => window.__cspv));
  const sw = await p.evaluate(() => Promise.race([navigator.serviceWorker.ready.then(r => r.active ? r.active.scriptURL : 'no-active'), new Promise(res => setTimeout(() => res('timeout'), 5000))]));
  ok(typeof sw === 'string' && sw.endsWith('/sw.js'), 'the service worker registers and activates under the CSP (worker-src)', sw);
  const injected = await p.evaluate(() => { const s = document.createElement('script'); s.textContent = 'window.__cspProbe = 1'; document.head.appendChild(s); return window.__cspProbe; });
  ok(injected === undefined, 'an injected inline script does not run');
  const httpFetch = await p.evaluate(() => fetch('http://127.0.0.2:9/x').then(() => 'loaded', () => 'blocked'));
  ok(httpFetch === 'blocked', 'a non-https, non-self fetch is blocked');
  await p.waitForTimeout(200);
  const v = await p.evaluate(() => window.__cspv);
  ok(v.some(x => x.startsWith('script-src')) && v.some(x => x.startsWith('connect-src')), 'both probes were refused by the CSP (script-src, connect-src)', v);
  const real = r.errs.filter(e => !/Content Security Policy|Failed to fetch/.test(e));
  ok(real.length === 0, 'no other page errors', real);
  await r.ctx.close();
}

// Mock projection outlet for the realtime channel (ADR-0002). `plan` is a queue of stream responses; when it is empty the
// stream answers one heartbeat and ends (so the client keeps reconnecting with backoff until the token is dropped).
const OUT = 'https://outlet.helm.test';
async function outlet(page, plan, log) {
  const cors = { 'Access-Control-Allow-Origin': BASE, 'Access-Control-Allow-Headers': 'Authorization, Last-Event-ID, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST' };
  await page.route(OUT + '/**', async r => {
    const q = r.request(), u = new URL(q.url()), hd = await q.allHeaders();
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    if (u.pathname === '/token') {
      const body = JSON.parse(q.postData() || '{}');
      log.exchange.push({ body, cookie: hd.cookie || null, credentialsHeader: hd.authorization || null });
      const ttl = { GOOD1: 13 * 3600000, SHORT2: 3000 }[body.code];
      if (!ttl) return r.fulfill({ status: 400, headers: cors, body: 'bad code' });
      return r.fulfill({ status: 200, headers: { ...cors, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: body.code === 'GOOD1' ? 'tok-SECRET-abc123' : 'tok-SECRET-short', expires_at: new Date(Date.now() + ttl).toISOString() }) });
    }
    log.stream.push({ url: q.url(), auth: hd.authorization || null, lastEventId: hd['last-event-id'] || null, cookie: hd.cookie || null, at: Date.now() });
    const step = plan.shift() || { status: 200, body: ': heartbeat\n\n' };
    return r.fulfill({ status: step.status, headers: { ...cors, 'Content-Type': step.status === 200 ? 'text/event-stream' : 'text/plain' }, body: step.body || '' });
  });
}
async function realtimeFlow(browser, w, h) {
  console.log(`\n== realtime channel (ADR-0002 hookup) @ ${w}x${h}`);
  const plan = [
    { status: 200, body: 'id: 1\nevent: projection\ndata: {"generation_seq":47}\n\nid: 2\ndata: {}\n\nid: 2\ndata: {"duplicate":true}\n\n: heartbeat comment\n\n' },
    { status: 200, body: 'id: 3\ndata: {}\n\nid: 5\ndata: {}\n\nevent: heartbeat\ndata: x\n\n' },
    { status: 401 },
  ];
  const log = { exchange: [], stream: [] };
  let snapFetches = 0;
  const r = await open(browser, w, h, 'snapshot.queue.json', { route: async page => { await outlet(page, plan, log); page.on('request', q => { if (q.url().includes('/tests/fixtures/snapshot.queue.json')) snapFetches++; }); } });
  const p = r.page;
  const state = () => p.locator('#rtState').textContent();
  await nav(p, 'v-me');
  ok(await p.locator('#rtCard').isVisible() && (await state()).startsWith('实时通道未连接'), 'Me view: realtime card, not connected by default');
  ok(log.stream.length === 0 && log.exchange.length === 0, 'no outlet request without a token');
  // URL guards
  await p.locator('#rtStreamUrl').fill('http://outlet.helm.test/stream'); await p.locator('#rtSaveUrls').click();
  ok((await p.locator('#rtMsg').textContent()).includes('必须是 https'), 'non-https stream URL refused');
  await p.locator('#rtStreamUrl').fill(OUT + '/stream?access_token=abc'); await p.locator('#rtSaveUrls').click();
  ok((await p.locator('#rtMsg').textContent()).includes('令牌形态'), 'token-shaped stream URL refused');
  await p.locator('#rtStreamUrl').fill(OUT + '/stream'); await p.locator('#rtExchangeUrl').fill(OUT + '/token'); await p.locator('#rtSaveUrls').click();
  const ls0 = await p.evaluate(() => [localStorage.getItem('helm.realtime.stream.url'), localStorage.getItem('helm.realtime.exchange.url')]);
  ok(ls0[0] === OUT + '/stream' && ls0[1] === OUT + '/token', 'https outlet URLs saved (URLs only)', ls0);
  const snapUrlBefore = await p.evaluate(() => localStorage.getItem('fit.snapshot.url'));
  await p.locator('#snapshotUrl').fill(FIX + '/tests/fixtures/snapshot.queue.json?token=xyz'); await p.locator('#saveSnapshotUrl').click();
  ok((await p.locator('#snapshotStatus').textContent()).includes('不能带令牌形态的参数') && (await p.evaluate(() => localStorage.getItem('fit.snapshot.url'))) === snapUrlBefore, 'snapshot URL with a token parameter refused, stored URL unchanged');
  await p.locator('#snapshotUrl').fill(FIX + '/tests/fixtures/snapshot.queue.json#sig=abc'); await p.locator('#saveSnapshotUrl').click();
  ok((await p.locator('#snapshotStatus').textContent()).includes('不能带令牌形态的参数'), 'token-shaped fragment refused too');
  // Connect with a short code
  const snap0 = snapFetches;
  await p.locator('#rtCode').fill('GOOD1');
  await p.locator('#rtConnectCode').click();
  ok((await p.locator('#rtCode').inputValue()) === '', 'short-code input cleared as soon as it is read');
  await p.waitForFunction(() => (document.getElementById('rtState') || {}).textContent && document.getElementById('rtState').textContent.includes('401'), null, { timeout: 15000 });
  ok(log.exchange.length === 1 && log.exchange[0].body.code === 'GOOD1' && !log.exchange[0].cookie, 'exchange: POST {code}, no cookie sent', log.exchange);
  ok(log.stream.length === 3, 'three stream requests: open, resume, resume', log.stream.length);
  const s1 = log.stream[0], s2 = log.stream[1], s3 = log.stream[2];
  ok(s1.auth === 'Bearer tok-SECRET-abc123' && !s1.url.includes('tok-') && !s1.cookie, 'token sent only in the Authorization header; not in the URL; no cookie', s1);
  ok(s1.lastEventId === null && s2.lastEventId === '2' && s3.lastEventId === '5', 'Last-Event-ID resume: none, 2 (duplicate id 2 dropped), 5', [s1.lastEventId, s2.lastEventId, s3.lastEventId]);
  ok(s2.at - s1.at >= 900, 'reconnect waits for backoff (>= 1 s)', s2.at - s1.at);
  ok((await state()).includes('令牌无效或已被吊销（401）'), '401: token dropped, state says why');
  ok(await p.locator('#rtDisconnect').isDisabled(), 'no token left: disconnect disabled');
  ok((await p.locator('#rtDetail').textContent()).includes('已收 4 条 · 断档 1 次'), 'events counted (heartbeat and duplicate excluded), one gap detected', await p.locator('#rtDetail').textContent());
  ok(snapFetches - snap0 >= 2, 'events trigger snapshot refetch (gap: immediate full refetch)', snapFetches - snap0);
  const states = await p.evaluate(() => window.__rtStates);
  ok(['connecting', 'live', 'reconnecting', 'revoked'].every(x => states.includes(x)), 'state path: connecting → live → reconnecting → revoked', states);
  await p.waitForTimeout(2500);
  ok(log.stream.length === 3, 'after 401 no further stream request');
  // Nowhere to be found: storage, cookies, IndexedDB, DOM, Cache Storage
  const leak = await p.evaluate(async () => {
    const blob = JSON.stringify(localStorage) + JSON.stringify(sessionStorage) + document.cookie + document.documentElement.outerHTML + JSON.stringify(history.state);
    const dbs = indexedDB.databases ? (await indexedDB.databases()).map(d => d.name) : [];
    let cached = '';
    for (const k of await caches.keys()) for (const q of await (await caches.open(k)).keys()) cached += q.url + ' ';
    return { inBlob: /tok-SECRET|abc123/.test(blob), dbs, outletCached: cached.includes('outlet.helm.test') };
  });
  ok(!leak.inBlob && leak.dbs.length === 0 && !leak.outletCached, 'token absent from storage, cookies, IndexedDB, history.state and DOM; outlet never in Cache Storage', leak);
  ok((await p.locator('#pvStream').textContent()).includes('401'), 'provenance strip states the realtime state separately');
  await p.screenshot({ path: path.join(SHOTS, `realtime-me-${w}.png`), fullPage: true });
  // Expiry (exchange grants 3 s; client honours the earlier of expires_at and 12 h)
  await p.locator('#rtCode').fill('SHORT2'); await p.locator('#rtConnectCode').click();
  await p.waitForFunction(() => document.getElementById('rtState').textContent.includes('已到期'), null, { timeout: 10000 });
  const nExp = log.stream.length;
  await p.waitForTimeout(2500);
  ok(log.stream.length === nExp && log.stream.slice(3).every(x => x.auth === 'Bearer tok-SECRET-short'), 'expiry: token dropped, no request after expiry');
  // Pasted token, 403
  plan.push({ status: 403 });
  await p.locator('#rtToken').fill('pasted-TOKEN-xyz'); await p.locator('#rtConnectToken').click();
  ok((await p.locator('#rtToken').inputValue()) === '' && (await p.locator('#rtToken').getAttribute('type')) === 'password', 'token input: password type, cleared after read');
  await p.waitForFunction(() => document.getElementById('rtState').textContent.includes('403'), null, { timeout: 8000 });
  ok(log.stream[log.stream.length - 1].auth === 'Bearer pasted-TOKEN-xyz', 'pasted token sent as Bearer; 403 drops it');
  // Refresh drops the token
  plan.push({ status: 200, body: 'id: 9\ndata: {}\n\n' });
  await p.locator('#rtToken').fill('pasted-TOKEN-2'); await p.locator('#rtConnectToken').click();
  await p.waitForFunction(() => window.__rtStates.includes('live') && document.getElementById('rtDisconnect') && document.getElementById('rtDisconnect').getAttribute('aria-disabled') === 'false', null, { timeout: 8000 });
  await p.reload(); await p.waitForTimeout(900);
  const nAfterReload = log.stream.length;
  await nav(p, 'v-me');
  ok((await state()).startsWith('实时通道未连接') && (await p.locator('#rtDetail').textContent()).includes('刷新或重新打开页面后需要重新提供令牌'), 'refresh: token gone, state says why');
  await p.waitForTimeout(1500);
  ok(log.stream.length === nAfterReload, 'refresh: no stream request without a new token');
  // Disconnect pressed with the keyboard: it is disabled then, keeps the focus, and another press changes nothing
  await p.locator('#rtCode').fill('GOOD1'); await p.locator('#rtConnectCode').click(); const dis = p.locator('#rtDisconnect'); await p.waitForFunction(() => document.getElementById('rtDisconnect').getAttribute('aria-disabled') === 'false', null, { timeout: 8000 }); const live = await dis.isEnabled();
  await dis.focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(100); const off = await state(); await p.keyboard.press('Enter'); await p.waitForTimeout(100);
  ok(live && await dis.isDisabled() && await dis.evaluate(e => e === document.activeElement) && await state() === off, 'Disconnect keeps the focus after it was pressed; pressing it again changes nothing', [live, off, await state()]);
  ok((await p.evaluate(() => window.__cspv)).length === 0, 'zero CSP violations in the realtime flow', await p.evaluate(() => window.__cspv));
  const real = r.errs.filter(e => !/Failed to load resource/.test(e));
  ok(real.length === 0, 'no page errors (expected 400/401/403 resource logs excluded)', real);
  await r.ctx.close();
}

async function honestStatesFlow(browser, w, h) {
  console.log(`\n== honest loading / failure / null counts (#18 DES-6, INT-4) @ ${w}x${h}`);
  const host = '#v-ops';
  const text = async p => (await p.locator(host).innerText()).replace(/\s+/g, ' ');
  const top = p => p.locator('#topSignalText').textContent();
  // 1. configured snapshot still loading (fixture held back 3 s)
  let r = await open(browser, w, h, 'snapshot.queue.json', { view: 'ops', route: async page => { await page.route('**/tests/fixtures/snapshot.queue.json', async q => { await new Promise(res => setTimeout(res, 3000)); await q.fallback(); }); } });
  let tx = await text(r.page);
  ok((await top(r.page)).startsWith('正在加载'), 'loading: top bar says loading, not "not connected"', await top(r.page));
  ok(tx.includes('正在加载') && !tx.includes('本地模式'), 'loading: panels say loading, never "local-only"', tx.slice(0, 200));
  ok(!/目标总数 0/.test(tx) && /目标总数 —/.test(tx), 'loading: figures show —, not 0', tx.slice(0, 80));
  await r.page.waitForFunction(() => document.getElementById('topSignalText').textContent.startsWith('已连接'), null, { timeout: 8000 });
  ok(!(await text(r.page)).includes('正在加载'), 'after load: loading text gone');
  ok(r.errs.length === 0, 'zero page errors (loading)', r.errs); await r.ctx.close();
  // 2. configured snapshot whose fetch fails, no cache
  r = await open(browser, w, h, 'snapshot.queue.json', { view: 'ops', route: async page => { await page.route('**/tests/fixtures/snapshot.queue.json', q => q.abort()); } });
  tx = await text(r.page);
  ok((await top(r.page)).startsWith('未连接') && tx.includes('快照未取得') && !tx.includes('本地模式') && !tx.includes('正在加载'), 'failed fetch, no cache: says "not obtained", not local-only or loading', tx.slice(0, 200));
  ok(r.errs.filter(e => !/Failed to load resource|ERR_FAILED/.test(e)).length === 0, 'zero page errors (failed fetch)'); await r.ctx.close();
  // 3. true local-only (no URL configured, demo not available): local-only is the honest word here
  r = await open(browser, w, h, '', { ...NO_DEMO, view: 'ops' });
  ok((await text(r.page)).includes('本地模式') && (await top(r.page)).startsWith('本地模式'), 'no URL: local-only stated');
  ok(r.errs.length === 0, 'zero page errors (local-only)', r.errs); await r.ctx.close();
  // 4. counts the snapshot does not carry render as —, never 0
  r = await open(browser, w, h, 'snapshot.queue.json', { view: 'ops', route: async page => { await page.route('**/tests/fixtures/snapshot.queue.json', async q => {
    const body = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/snapshot.queue.json'), 'utf8'));
    body.overview.goals_total = null; body.overview.goals_named = null; body.overview.goals_activity_buckets.updated_last_24h = null; body.overview.staleness = null; body.fleet_health.degraded = null; delete body.fleet_health.down;
    await q.fulfill({ contentType: 'application/json', body: JSON.stringify(freshen(body)) }); }); } });
  const kp = (await r.page.locator('.kpis').innerText()).replace(/\s+/g, ' ');
  ok(/目标总数 — 已命名 —/.test(kp) && /过期目标 — —/.test(kp), 'null total, named and stale show —', kp);
  const fr = (await r.page.locator('.panel:has(.hb.plain)').innerText()).replace(/\s+/g, ' ');
  ok(/24 小时内更新 — 7 天内更新 1/.test(fr) && /过期 —/.test(fr), 'freshness chart: null bucket shows —, carried value unchanged', fr);
  const hl = (await r.page.locator('.panel:has(.tiles)').innerText()).replace(/\s+/g, ' ');
  ok(/健康智能体 3 降级 — · 宕机 —/.test(kp) && /宕机 — 降级 — 健康 3/.test(hl), 'health: null and missing counts show —', [kp, hl]);
  ok(r.errs.length === 0, 'zero page errors (null counts)', r.errs);
  await r.page.screenshot({ path: path.join(SHOTS, `honest-nulls-${w}.png`) });
  await r.ctx.close();
}

async function imeFlow(browser, w, h) {
  console.log(`\n== IME composition guard (#18 INT-7) @ ${w}x${h}`);
  const r = await open(browser, w, h, 'snapshot.queue.json');
  const p = r.page;
  const send = (key, composing, target) => p.evaluate(([k, c, sel]) => (sel ? document.querySelector(sel) : document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, isComposing: c, keyCode: c ? 229 : 0, bubbles: true, cancelable: true })), [key, composing, target || null]);
  {
    const focus = () => p.evaluate(() => location.hash);
    const pal = () => p.evaluate(() => document.getElementById('cmd-palette').classList.contains('open'));
    const f0 = await focus();
    const act = () => p.evaluate(() => { const a = document.activeElement; return a ? (a.id || a.className || a.tagName) : ''; });
    const a0 = await act();
    await send('P', true); ok((await focus()) === f0 && (await act()) === a0, 'composing P: no jump to pending (selection and keyboard focus unchanged)', [await focus(), await act()]);
    await send('/', true); ok(!(await pal()), 'composing /: palette stays closed');
    await send('k', true); ok(!(await pal()), 'composing k: no shortcut');
    await send('/', false); ok(await pal(), 'control: plain / opens the palette');
    await send('Escape', true); ok(await pal(), 'composing Escape: palette stays open (composition owns Escape)');
    await send('Escape', false); ok(!(await pal()), 'control: plain Escape closes the palette');
  }
  const H = p.locator(HOST), S = p.locator('#inboxSheet');
  await openSheet(p);
  await S.locator('#inboxReason').fill('typing a reason');
  await send('Escape', true, '#inboxReason');
  ok(await S.isVisible() && (await S.locator('#inboxReason').inputValue()) === 'typing a reason', 'composing Escape in the reason field: sheet stays open, draft kept');
  await send('Escape', false, '#inboxReason');
  ok(!(await S.isVisible()), 'control: plain Escape closes the sheet');
  ok(r.errs.length === 0, 'zero page errors (IME)', r.errs);
  await r.ctx.close();
}

async function epochFlow(browser, w, h) {
  console.log(`\n== event ids with epochs (ADR-0003) @ ${w}x${h}`);
  const plan = [
    { status: 200, body: 'id: e0:8\ndata: {}\n\nid: e0:8\ndata: {"dup":true}\n\nid: e0:10\ndata: {}\n\n' },
    { status: 200, body: 'id: e1:1\ndata: {}\n\nid: e1:2\ndata: {}\n\nevent: reset\ndata: {}\n\n' },
    // gap then a normal event: the pending urgent refetch must not be downgraded to the debounced one
    { status: 200, body: 'id: e1:4\ndata: {}\n\nid: e1:5\ndata: {}\n\n' },
    // explicit reset carrying a stale same-epoch id: still a reset (unconditional), position adopted
    { status: 200, body: 'event: reset\nid: e1:3\ndata: {}\n\n' },
    // epoch change seen only on a heartbeat, then only on an id-only frame: both force the refetch
    { status: 200, body: 'event: heartbeat\nid: e2:1\ndata: {}\n\n' },
    { status: 200, body: 'id: e3:1\n\n' },
    // a plain heartbeat (comment line and an id-less heartbeat event): not an event, and must not schedule any refetch
    { status: 200, body: ': keep-alive\n\nevent: heartbeat\ndata: {}\n\n' },
    { status: 401 },
  ];
  const log = { exchange: [], stream: [] };
  let snapFetches = 0;
  const r = await open(browser, w, h, 'snapshot.queue.json', { route: async page => {
    // Record the delay of every snapshot-refetch timer the realtime block schedules, and whether it fired.
    await page.addInitScript(() => {
      window.__rf = []; const st = window.setTimeout, ct = window.clearTimeout;
      window.setTimeout = function (fn, ms) { const isRf = typeof fn === 'function' && /rtRefetchUrgent=false/.test(String(fn)); let rec; const id = st.call(window, function () { if (rec) rec.fired = true; return fn.apply(this, arguments); }, ms); if (isRf) { rec = { id, ms: ms || 0, fired: false }; window.__rf.push(rec); } return id; };
      window.clearTimeout = function (id) { return ct.call(window, id); };
    });
    await outlet(page, plan, log);
    await page.route('**/tests/fixtures/snapshot.queue.json', async q => {
      snapFetches++;
      const body = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/snapshot.queue.json'), 'utf8'));
      body.stream_position = 'e0:7';
      await q.fulfill({ contentType: 'application/json', body: JSON.stringify(freshen(body)) });
    });
  } });
  const p = r.page;
  await nav(p, 'v-me');
  await p.locator('#rtStreamUrl').fill(OUT + '/stream'); await p.locator('#rtExchangeUrl').fill(OUT + '/token'); await p.locator('#rtSaveUrls').click();
  const snap0 = snapFetches;
  await p.locator('#rtCode').fill('GOOD1'); await p.locator('#rtConnectCode').click();
  await p.waitForFunction(() => document.getElementById('rtState').textContent.includes('401'), null, { timeout: 60000 });
  await p.waitForTimeout(600);
  const ids = log.stream.map(x => x.lastEventId);
  const want = ['e0:7', 'e0:10', 'e1:2', 'e1:5', 'e1:3', 'e2:1', 'e3:1', 'e3:1'];
  ok(JSON.stringify(ids) === JSON.stringify(want), 'Last-Event-ID: seeded from stream_position (e0:7), then e0:10, e1:2, e1:5, the reset-adopted e1:3, then e2:1 and e3:1 from a heartbeat and an id-only frame', ids);
  const detail = await p.locator('#rtDetail').textContent();
  ok(detail.includes('已收 8 条 · 断档 2 次 · 纪元切换 5 次'), 'duplicate dropped; 2 gaps; 5 resets: epoch change, reset event, reset with a stale id, epoch change on a heartbeat and on an id-only frame', detail);
  ok(snapFetches - snap0 === 6, 'one snapshot refetch per burst (6 bursts with a gap or a reset); the plain-heartbeat burst refetches nothing', snapFetches - snap0);
  const rf = await p.evaluate(() => window.__rf.filter(x => x.fired).map(x => x.ms));
  ok(rf.length === 6 && rf.every(ms => ms === 0), 'every refetch that fired was immediate: a pending urgent refetch is never downgraded to the debounced one', rf);
  // Every refetch timer scheduled, in order (superseded ones included). Burst 1's normal event schedules the only debounced
  // one (400 ms), which its gap then replaces; the plain-heartbeat burst must add nothing.
  const sched = await p.evaluate(() => window.__rf.map(x => x.ms));
  ok(JSON.stringify(sched) === JSON.stringify([400, 0, 0, 0, 0, 0, 0, 0]), 'refetch timers scheduled match the bursts exactly; a plain heartbeat schedules none', sched);
  ok((await p.evaluate(() => window.__cspv)).length === 0, 'zero CSP violations (epoch flow)');
  ok(r.errs.filter(e => !/Failed to load resource/.test(e)).length === 0, 'no page errors (epoch flow)', r.errs);
  await r.ctx.close();
}

async function boundsFlow(browser, w, h) {
  console.log(`\n== resource bounds (#18 ARCH-4) @ ${w}x${h}`);
  const status = p => p.locator('#snapshotStatus').textContent();
  const top = p => p.locator('#topSignalText').textContent();
  // 1. a fetch that never answers gives up after 10 s
  let r = await open(browser, w, h, 'snapshot.queue.json', { route: async page => { await page.route('**/tests/fixtures/snapshot.queue.json', () => {}); } });
  ok((await top(r.page)).startsWith('正在加载'), 'hung fetch: loading at first');
  await r.page.waitForFunction(() => !document.getElementById('topSignalText').textContent.startsWith('正在加载'), null, { timeout: 13000 }).catch(() => {});
  ok((await status(r.page)).includes('超时（10 秒未返回）') && (await top(r.page)).startsWith('未连接'), 'hung fetch: gives up after 10 s and says so', await status(r.page));
  ok(r.errs.length === 0, 'zero page errors (timeout)', r.errs); await r.ctx.close();
  // 2. an oversized snapshot is refused; the last good one stays
  let big = false;
  r = await open(browser, w, h, 'snapshot.queue.json', { route: async page => { await page.route('**/tests/fixtures/snapshot.queue.json', async q => {
    const body = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/snapshot.queue.json'), 'utf8'));
    if (big) { body.generation_seq = 99; body.padding = 'x'.repeat(600 * 1024); }
    await q.fulfill({ contentType: 'application/json', body: JSON.stringify(freshen(body)) }); }); } });
  ok((await top(r.page)).includes('#46'), 'normal snapshot loads (generation 46)');
  big = true; await r.page.reload(); await r.page.waitForTimeout(1200);
  ok((await status(r.page)).includes('快照过大') && (await status(r.page)).includes('上限 512 KB'), 'oversized body refused with the size and the limit', await status(r.page));
  ok((await top(r.page)).includes('#46') && !(await top(r.page)).includes('#99'), 'the last good snapshot (46) stays; the oversized one (99) is never shown', await top(r.page));
  const cachedSeq = await r.page.evaluate(() => { try { const c = JSON.parse(localStorage.getItem('fit.snapshot.cache.v1')); return c && c.snapshot ? (c.snapshot.generationSeq ?? c.snapshot.generation_seq) : null; } catch (e) { return 'unreadable'; } });
  ok(cachedSeq === 46, 'cache still holds the good snapshot (generation 46), not the refused one (99)', cachedSeq);
  ok(r.errs.length === 0, 'zero page errors (oversized)', r.errs); await r.ctx.close();
  // 2b. same, but without a usable Content-Length (as a chunked upstream would send): the bytes-read check must refuse it
  r = await open(browser, w, h, 'snapshot.queue.json', { route: async page => { await page.route('**/tests/fixtures/snapshot.queue.json', async q => {
    const body = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/snapshot.queue.json'), 'utf8'));
    body.generation_seq = 98; body.padding = 'x'.repeat(600 * 1024);
    await q.fulfill({ contentType: 'application/json', headers: { 'content-length': '' }, body: JSON.stringify(freshen(body)) }); }); } });
  ok((await status(r.page)).includes('已读超过') && (await status(r.page)).includes('上限 512 KB') && !(await top(r.page)).includes('#98'), 'oversized body without Content-Length refused by the bytes-read check, worded as bytes read (total unknown)', [await status(r.page), await top(r.page)]);
  ok(r.errs.length === 0, 'zero page errors (oversized, no length)', r.errs); await r.ctx.close();
  // 2c. an upstream that announces an oversized Content-Length and then stalls: the precheck refuses it at once (not after
  // the 10 s timeout) and the body is cancelled, so the connection is not held open. page.route() always delivers a whole
  // body, so this case stubs fetch for the snapshot URL with a Response whose body stream never ends.
  r = await open(browser, w, h, 'snapshot.queue.json', { route: async page => { await page.addInitScript(() => {
    const orig = window.fetch; window.__stallCancelled = false;
    window.fetch = function (u, o) {
      if (!String(u).includes('snapshot.queue.json')) return orig.apply(this, arguments);
      const body = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(1024)); }, cancel() { window.__stallCancelled = true; } });
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/json', 'content-length': String(700 * 1024) } }));
    };
  }); } });
  const t0 = Date.now();
  await r.page.waitForFunction(() => (document.getElementById('snapshotStatus').textContent || '').includes('快照过大'), null, { timeout: 2000 }).catch(() => {});
  ok((await status(r.page)).includes('快照过大（700 KB，上限 512 KB）') && !(await status(r.page)).includes('已读超过') && Date.now() - t0 < 2000, 'announced oversized Content-Length with a stalled body: refused at once by the precheck, not by the timeout', [await status(r.page), Date.now() - t0]);
  ok(await r.page.evaluate(() => window.__stallCancelled), 'the refused body is cancelled (connection not held open)');
  ok(r.errs.length === 0, 'zero page errors (oversized, stalled)', r.errs); await r.ctx.close();
  // 2d. no Content-Length, body keeps coming past the cap and never ends: the streaming read stops at the cap at once
  // (reading the whole body first would hold it in memory and only fail at the 10 s timeout).
  r = await open(browser, w, h, 'snapshot.queue.json', { route: async page => { await page.addInitScript(() => {
    const orig = window.fetch; window.__flowCancelled = false;
    window.fetch = function (u, o) {
      if (!String(u).includes('snapshot.queue.json')) return orig.apply(this, arguments);
      let sent = 0;
      const body = new ReadableStream({ pull(c) { if (sent < 600 * 1024) { c.enqueue(new Uint8Array(64 * 1024).fill(32)); sent += 64 * 1024; } else return new Promise(() => {}); }, cancel() { window.__flowCancelled = true; } });
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }));
    };
  }); } });
  const t1 = Date.now();
  await r.page.waitForFunction(() => (document.getElementById('snapshotStatus').textContent || '').includes('快照过大'), null, { timeout: 2000 }).catch(() => {});
  ok((await status(r.page)).includes('已读超过') && Date.now() - t1 < 2000 && await r.page.evaluate(() => window.__flowCancelled), 'endless chunked body without Content-Length: the streaming read stops at the cap at once and cancels the body', [await status(r.page), Date.now() - t1]);
  ok(r.errs.length === 0, 'zero page errors (endless chunked)', r.errs); await r.ctx.close();
  // 3. a cache write that fails (quota) is reported, the live snapshot still renders
  r = await open(browser, w, h, 'snapshot.queue.json', { route: async page => { await page.addInitScript(() => { const orig = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'fit.snapshot.cache.v1') throw new DOMException('quota', 'QuotaExceededError'); return orig.call(this, k, v); }; }); } });
  ok((await top(r.page)).startsWith('已连接') && (await status(r.page)).includes('快照缓存写入失败'), 'quota: snapshot shown, cache failure reported', await status(r.page));
  ok(r.errs.length === 0, 'zero page errors (quota)', r.errs); await r.ctx.close();
}

async function shortcutFlow(browser, w, h) {
  console.log(`\n== shortcut registry, ? sheet, G-sequences (#18 INT-1) @ ${w}x${h}`);
  const r = await open(browser, w, h, 'snapshot.queue.json');
  const p = r.page;
  const visible = id => p.locator('#' + id).isVisible();
  // Expected sheet rows, computed here from the registry in index.html (same key-label rules as scKeyLabel).
  const regM = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8').match(/\/\*shortcuts-begin\*\/([\s\S]*?)\/\*shortcuts-end\*\//);
  ok(!!regM, 'shortcut registry present in index.html');
  const reg = regM ? JSON.parse(regM[1]) : [];
  const keyLabel = k => k.split(' ').map(part => part.split('+').map(x => x === 'mod' ? 'Ctrl/⌘' : x === 'escape' ? 'Esc' : x === 'enter' ? 'Enter' : x.length === 1 ? x.toUpperCase() : x).join('+')).join(' 再按 ');
  await p.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', isComposing: true, bubbles: true })));
  ok((await p.locator('#scHelp.open').count()) === 0, 'composing ? does not open the sheet');
  await p.keyboard.press('Shift+Slash');
  const opened = (await p.locator('#scHelp').count()) > 0 && await p.locator('#scHelp').isVisible();
  ok(opened, '? opens the shortcut sheet');
  if (opened) {
    const cells = await p.locator('#scHelp .sc-table tbody tr').evaluateAll(trs => trs.map(tr => [...tr.cells].map(c => c.textContent.trim())));
    const bad = reg.map((r, i) => [r, cells[i]]).filter(([r, c]) => !c || c[0] !== keyLabel(r.keys) || !c[1] || c[1] === r.label);
    ok(cells.length === reg.length && bad.length === 0, `sheet rows match the registry row by row (${reg.length} rows, no raw label keys)`, bad.slice(0, 3));
    await p.keyboard.press('g'); await p.keyboard.press('t');
    ok(!(await visible('v-team')) && await p.locator('#scHelp').isVisible(), 'shortcuts do not fire behind the open sheet (G T ignored, sheet stays)');
    // Ctrl/⌘+K behind the sheet: swallowed (no palette) and its browser default is prevented too
    await p.evaluate(() => { window.__kdp = null; window.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') window.__kdp = e.defaultPrevented; }); });
    await p.keyboard.press('Control+k');
    ok(await p.locator('#scHelp').isVisible() && !(await p.evaluate(() => document.getElementById('cmd-palette').classList.contains('open'))) && (await p.evaluate(() => window.__kdp)) === true, 'Ctrl+K behind the open sheet: no palette, sheet stays, browser default prevented', await p.evaluate(() => window.__kdp));
    // ? again closes the sheet (looked up in the registry: the binding whose action is help), and ? reopens it
    await p.keyboard.press('Shift+Slash');
    ok(!(await p.locator('#scHelp').isVisible()), '? on the open sheet closes it (registry lookup, not a hard-coded key)');
    await p.keyboard.press('Shift+Slash');
  }
  await p.screenshot({ path: path.join(SHOTS, `shortcuts-${w}.png`) });
  await p.keyboard.press('Escape');
  ok(!(await p.locator('#scHelp').isVisible()), 'Escape closes the sheet');
  await p.keyboard.press('g'); await p.keyboard.press('t');
  ok(await visible('v-team'), 'G then T: Team view');
  await p.keyboard.press('g'); await p.keyboard.press('s');
  ok(await visible('v-plan'), 'G then S: Schedule view');
  await p.keyboard.press('g'); await p.keyboard.press('c');
  ok(await visible('v-chat'), 'G then C: Chat view');
  await p.keyboard.press('g'); await p.keyboard.press('m');
  ok(await visible('v-me'), 'G then M: Me view');
  await p.locator('#snapshotUrl').focus(); await p.keyboard.press('g'); await p.keyboard.press('b');
  ok(await visible('v-me'), 'inside a text field G B does not navigate');
  await p.keyboard.press('Control+k');
  ok(await p.evaluate(() => document.getElementById('cmd-palette').classList.contains('open')), 'Ctrl+K inside a text field still opens the palette');
  await p.keyboard.press('Escape');
  await p.locator('#snapshotUrl').blur();
  await p.keyboard.press('g'); await p.waitForTimeout(1700); await p.keyboard.press('b');
  ok(await visible('v-me'), 'G then B after the 1.5 s window: no navigation');
  await p.keyboard.press('g'); await p.keyboard.press('b');
  ok(await visible('v-ops'), 'G then B: Overview');
  for (const [k, v] of [['o', 'v-objects'], ['a', 'v-actions'], ['l', 'v-graph'], ['y', 'v-onto'], ['b', 'v-ops']]) { await p.keyboard.press('g'); await p.keyboard.press(k); ok(await visible(v), `G then ${k.toUpperCase()}: ${v}`); }
  await p.keyboard.press('t'); ok((await p.evaluate(() => document.documentElement.dataset.theme)) === 'dark', 'T switches to the dark theme'); await p.keyboard.press('t');
  if (w >= 1024) {
    await p.keyboard.press('/'); ok(await p.evaluate(() => document.getElementById('cmd-palette').classList.contains('open')), '/ still opens the palette');
    await p.keyboard.press('Escape');
    const hint = await p.locator('#kbd-hints').textContent();
    ok(hint.includes('? 快捷键一览') && hint.includes('G 再按 B 前往态势') && hint.includes('P 跳到最久的待决件'), 'overview hint line is generated from the registry', hint);
    await p.keyboard.press('p'); ok((await p.evaluate(() => document.activeElement.id)) === 'dTitle' && await p.locator('#detail .st-pending').first().isVisible(), 'P opens the longest-waiting pending item and moves the focus to it');
    await p.keyboard.press('Escape'); ok(!(await visible('detail')), 'Escape closes the object');
  }
  ok((await p.evaluate(() => window.__cspv)).length === 0, 'zero CSP violations (shortcuts)');
  ok(r.errs.length === 0, 'zero page errors (shortcuts)', r.errs);
  await r.ctx.close();
}

async function cachedFlow(browser, w, h) {
  console.log(`\n== offline / cached snapshot @ ${w}x${h}`);
  let down = false;
  const route = async page => { await page.route('**/tests/fixtures/snapshot.queue.json', r => down ? r.abort() : r.fallback()); };
  const { ctx, page, errs } = await open(browser, w, h, 'snapshot.queue.json', { route });
  down = true;
  await page.reload(); await page.waitForTimeout(700);
  const H = page.locator(HOST), S = page.locator('#inboxSheet');
  ok(await H.locator('[data-obj]').count() > 0, 'inbox renders from the cached snapshot');
  ok((await page.locator('#topSignalText').textContent()).includes('#46'), 'cached snapshot keeps its generation number', await page.locator('#topSignalText').textContent());
  await openSheet(page);
  ok((await S.locator('.inbox-warn').first().textContent()).includes('当前显示的不是实时快照'), 'detail warns that the snapshot is cached');
  await decide(page, S, 'approve', 'Decided on cached data.');
  const lg = await log(page);
  ok(lg.entries.length === 1 && lg.entries[0].basis.snapshot_state === 'cached' && lg.entries[0].basis.generation_seq === 46, 'entry records snapshot_state=cached and generation', lg.entries[0].basis);
  const real = errs.filter(e => !/Failed to load resource|net::ERR_FAILED/.test(e));
  ok(real.length === 0, 'zero page errors (aborted fetch excluded)', real);
  await ctx.close();
}

async function edgeFlow(browser, w, h) {
  console.log(`\n== edge fixture @ ${w}x${h}`);
  const { ctx, page, errs } = await open(browser, w, h, 'snapshot.queue-edge.json', { dsf: 2 });
  const H = page.locator(HOST), S = page.locator('#inboxSheet');
  const sum = await H.locator('.inbox-sum').textContent();
  ok(sum.includes('队列 9 件') && sum.includes('队列申报 12 件，本快照携带明细 9 件') && sum.includes('2 件缺少 queue_id 或编号重复，未列出'), 'count mismatch and dropped items stated', sum);
  ok(!(await page.content()).includes('RAW REVIEW TITLE'), 'raw [review] title never reaches the DOM');
  ok((await H.textContent()).includes('Title supplied by title_map'), 'envelope title_map title is used');
  ok((await H.textContent()).includes('cqe05 · ceo_ruling'), 'item with only a raw title falls back to queue_id · kind');
  await openSheet(page, 'cqe01');
  ok(await S.locator('.inbox-diff tbody tr').count() === 3 && await S.locator('.inbox-diff th').count() === 3, 'structured effect: 3 rows, 3 columns');
  ok(await S.locator('.inbox-diff tr.is-changed').count() === 2 && await S.locator('.inbox-diff tr.is-same').count() === 1, 'changed / unchanged rows marked');
  const r0 = await S.locator('.inbox-diff tbody tr').first().textContent();
  ok(r0.includes('budget_cap_usd') && r0.includes('60') && r0.includes('100'), 'row carries field, current and proposed values', r0);
  await page.screenshot({ path: path.join(SHOTS, `inbox-diff-${w}.png`) });
  await S.locator('[data-inbox-step="1"]').click();
  const id2 = await S.locator('.inbox-d-sub').textContent();
  await closeSheet(page);
  await openSheet(page, 'cqe02');
  ok(await S.locator('.inbox-diff th').count() === 2 && (await S.textContent()).includes('effect 没有携带现状值'), 'map effect without current values: proposed-only, no invented diff');
  await closeSheet(page);
  await openSheet(page, 'cqe03');
  ok(await S.locator('.inbox-diff tbody tr').count() === 2 && (await S.locator('.inbox-verbatim').first().textContent()) === 'Move the briefing earlier and shorten it', 'summary + changes[] form');
  await closeSheet(page);
  await openSheet(page, 'cqe04');
  ok(await S.locator('.inbox-diff').count() === 0 && (await S.locator('pre.inbox-verbatim').textContent()).includes('"steps"'), 'unrecognised structure rendered verbatim, no table');
  await closeSheet(page);
  await H.locator('[data-inbox-tab="unknown"]').click();
  await openSheet(page, 'cqe07');
  ok(await S.locator('#inboxForm').count() === 0, 'out-of-enum state is unknown and closed');
  await closeSheet(page);
  await H.locator('[data-inbox-tab="todo"]').click();
  await openSheet(page, 'cqe08');
  ok((await S.locator('.inbox-subject').textContent()).includes('goal-999（不在本快照内）') && await S.locator('[data-inbox-subject-type]').count() === 0, 'unresolvable subject_ref shown as text, no link');
  await closeSheet(page);
  await openSheet(page, 'cqe09');
  ok((await S.textContent()).includes('此件没有内容哈希'), 'missing content_hash is flagged');
  ok(errs.length === 0, 'zero page errors', errs);
  await ctx.close();
}

// Demo fallback: no snapshot URL configured -> same-origin demo-snapshot.json, labelled; a configured URL never touches it.
async function demoFlow(browser, w, h) {
  console.log(`\n== demo fallback @ ${w}x${h}`);
  const top = p => p.locator('#topSignalText').textContent();
  const demoReqs = r => r.reqs.filter(u => u.includes('demo-snapshot.json')).length;
  const ls = (p, k) => p.evaluate(x => localStorage.getItem(x), k);
  let r = await open(browser, w, h, '');
  let p = r.page, H = p.locator(HOST), S = p.locator('#inboxSheet');
  ok(demoReqs(r) === 1 && r.reqs.every(u => u.startsWith('GET ' + BASE + '/')), 'no URL: demo-snapshot.json fetched, same-origin only', r.reqs);
  ok(await p.locator('#demoBanner').isVisible() && (await p.locator('#demoTag').textContent()) === 'DEMO / 示例数据' && (await top(p)).startsWith('DEMO / 示例数据'), 'DEMO label in banner and top bar');
  ok(await H.locator('[data-obj]').count() === 4 && (await H.locator('.inbox-sum').textContent()).includes('队列 9 件 · 待你决定 4'), 'queue: 4 pending of 9');
  for (const [tab, n] of [['approved', 2], ['rejected', 1], ['executed', 2]]) { await H.locator(`[data-inbox-tab="${tab}"]`).click(); ok(await H.locator('[data-obj]').count() === n, `decided items: ${tab} ${n}`); }
  await H.locator('[data-inbox-tab="todo"]').click();
  await nav(p, 'v-ops');
  const body = await p.locator('#opsBody').innerText();
  const SHIPPED = JSON.parse(fs.readFileSync(path.join(REPO, 'demo-snapshot.json'), 'utf8'));
  // what the two lists and the table have to show is worked out from the snapshot: 14 rows per list, compared by object and, where it has one, by title. Hidden text does not count.
  const named = (list, type) => list.map((x, i, all) => ({ key: type === 'activity' ? actKeys(all, true)[i] : type + ':' + x.id, title: (x.display_title || '').trim() && x.display_title, x }));
  const shown = (sel, title) => p.locator(sel).evaluateAll((es, title) => es.map(e => [e, e.querySelector(title)]).filter(([, t]) => t && t.getClientRects().length && t.checkVisibility({ visibilityProperty: true, opacityProperty: true })).map(([e, t]) => [e.dataset.obj, t.textContent]), title);
  const named1 = (q, w) => !!q && q[0] === w.key && (w.title ? q[1] === w.title : q[1].trim() !== ''), same = (got, want) => got.length === want.length && want.every((w, i) => named1(got[i], w)), brief = (got, want) => [got, want.map(w => [w.key, w.title])];
  const acts = SHIPPED.overview.recent_activity, entries = [...named(SHIPPED.decisions, 'decision'), ...named(acts, 'activity')];
  // the app moves the times of this snapshot to now, and a date without a time to today
  const today = Date.parse(new Date().toISOString().slice(0, 10)), moved = Date.now() - Date.parse(SHIPPED.generated_at), when = ({ x }) => { const ms = Date.parse(x.date); return isNaN(ms) ? 0 : x.date.length === 10 ? today : ms + moved; };
  // goals: the most pending items first, then the most links
  const refs = id => [...SHIPPED.queue.items, ...SHIPPED.decisions, ...acts].filter(x => x.subject_ref === id), waiting = id => refs(id).filter(x => x.queue_id && x.state === 'pending').length;
  const goals = named(SHIPPED.goals, 'goal').sort((a, b) => waiting(b.x.id) - waiting(a.x.id) || refs(b.x.id).length - refs(a.x.id).length).slice(0, 14), newest = entries.slice().sort((a, b) => when(b) - when(a)).slice(0, 14);
  const brf = SHIPPED.briefing ? [{ key: 'briefing:briefing', title: (SHIPPED.briefing.display_title || '').trim() && SHIPPED.briefing.display_title }] : [];
  let got = await shown('.ops .brief .pad [data-obj]', 'b'); ok(same(got, brf), 'briefing rendered', brief(got, brf));
  got = await shown('.ops [data-obj^="goal:"].row', '.t'); ok(same(got, goals), `goals rendered (${goals.length} of ${SHIPPED.goals.length})`, brief(got, goals));
  got = await shown('.ops [data-obj^="decision:"].row, .ops [data-obj^="activity:"].row', '.t'); ok(same(got, newest), `decisions and activity rendered, the newest ${newest.length} of ${entries.length}`, brief(got, newest));
  await nav(p, 'v-objects'); got = await shown('#obBody tbody tr', '.c-title .t'); const missing = entries.filter(w => !got.some(q => named1(q, w))).map(w => w.key); ok(missing.length === 0, 'the table of objects has every decision and activity entry', missing); await nav(p, 'v-ops');
  ok(!/本地模式|正在加载|快照较旧/.test(body), 'no local-only / loading / stale wording left');
  for (const v of ['v-ops', 'v-objects', 'v-graph', 'v-onto', 'v-plan', 'v-team', 'v-chat', 'v-me', 'v-actions']) { await nav(p, v); ok(await p.locator('#demoBanner').isVisible(), 'DEMO label visible in ' + v); }
  ok((await ls(p, 'fit.snapshot.cache.v1')) === null, 'demo never written to the snapshot cache');
  // a demo decision stays out of the real log
  await openSheet(p);
  ok((await S.textContent()).includes('这是示例件') && (await S.textContent()).includes('DEMO / 示例数据'), 'sheet says it is a demo item');
  await S.locator('.inbox-opt').first().click(); await S.locator('#inboxReason').fill('demo try'); await S.locator('#inboxSubmit').click(); await S.locator('#inboxConfirm').click();
  ok((await S.locator('.inbox-flash').textContent()).includes('没有发送到任何地方'), 'demo decision: honest confirmation');
  ok((await ls(p, 'helm.decisions.v1')) === null && await p.evaluate(() => JSON.parse(sessionStorage.getItem('helm.demo.decisions.v1')).entries.map(e => e.queue_id).join() === 'demo-q-05,demo-q-01'), 'demo decision kept in sessionStorage only, after the shipped demo entry');
  await closeSheet(p);
  // configure an own URL: the demo is gone, no demo refetch
  await p.locator('#demoConnect').click();
  await p.locator('#snapshotUrl').fill(FIX + '/tests/fixtures/snapshot.queue.json'); await p.locator('#saveSnapshotUrl').click(); await p.waitForTimeout(500);
  ok(!(await p.locator('#demoBanner').isVisible()) && (await top(p)).startsWith('已连接') && demoReqs(r) === 1, 'own URL saved: demo label gone, Live');
  await nav(p, 'v-actions');
  ok((await H.locator('.inbox-sum').textContent()).includes('队列 40 件 · 待你决定 31 · 待封印 0'), 'own queue shown, demo decision not carried over');
  await p.reload(); await p.waitForTimeout(700);
  ok(!(await p.locator('#demoBanner').isVisible()) && demoReqs(r) === 1, 'reload with own URL: no demo request');
  // clear the URL: back to the demo, own cache removed
  await nav(p, 'v-me'); await p.locator('#snapshotUrl').fill(''); await p.locator('#saveSnapshotUrl').click(); await p.waitForTimeout(500);
  ok(await p.locator('#demoBanner').isVisible() && demoReqs(r) === 2 && (await ls(p, 'fit.snapshot.cache.v1')) === null, 'URL cleared: demo again, own cache removed');
  ok((await p.evaluate(() => window.__cspv)).length === 0 && r.errs.length === 0, 'zero CSP violations and page errors', r.errs); await r.ctx.close();
  // own URL that fails must not fall back to the demo
  r = await open(browser, w, h, 'snapshot.queue.json', { route: page => page.route('**/tests/fixtures/snapshot.queue.json', q => q.abort()) });
  ok(demoReqs(r) === 0 && !(await r.page.locator('#demoBanner').isVisible()) && (await top(r.page)).startsWith('未连接'), 'own URL failing: no demo fallback'); await r.ctx.close();
  // races: a late answer from the other mode is dropped
  r = await open(browser, w, h, '', { route: page => page.route('**/demo-snapshot.json', async q => { await new Promise(x => setTimeout(x, 1800)); await q.continue(); }) });
  p = r.page; await nav(p, 'v-me');
  await p.locator('#snapshotUrl').fill(FIX + '/tests/fixtures/snapshot.queue.json'); await p.locator('#saveSnapshotUrl').click(); await p.waitForTimeout(2000);
  ok(!(await p.locator('#demoBanner').isVisible()) && (await top(p)).includes('已连接'), 'late demo answer does not replace own snapshot'); await r.ctx.close();
  r = await open(browser, w, h, 'snapshot.queue.json', { route: page => page.route('**/tests/fixtures/snapshot.queue.json', async q => { await new Promise(x => setTimeout(x, 1800)); await q.fallback(); }) });
  p = r.page; await nav(p, 'v-me');
  await p.locator('#snapshotUrl').fill(''); await p.locator('#saveSnapshotUrl').click(); await p.waitForTimeout(2000);
  ok(await p.locator('#demoBanner').isVisible() && (await top(p)).startsWith('DEMO') && (await ls(p, 'fit.snapshot.cache.v1')) === null, 'late own answer after clearing the URL is dropped'); await r.ctx.close();
  // a year later the demo day still ends now, so the 24 h activity filter keeps every row
  r = await open(browser, w, h, '', { view: 'ops', route: page => page.clock.setFixedTime(new Date('2027-12-01T09:00:00Z')) });
  const seen = await r.page.locator('.ops').innerText();
  ok(seen.includes('2027-12-01') && !seen.includes('2026-12-30'), 'demo times move to now', seen.slice(0, 120));
  ok((await r.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)), 'no horizontal overflow'); await r.ctx.close();
}

// First paint: from the first DOM text until the snapshot arrives the page says only that it is loading.
const EMPTY_COPY = /本地模式|未连接快照|快照未取得|未连接|没有等待|没有任何|暂无|尚无|没有日程|还没有|No snapshot|not connected|local-only|Local only|No items|0 \/ 0/i;
async function loadingFlow(browser, w, h) {
  console.log(`\n== first load never shows an empty state @ ${w}x${h}`);
  const watch = page => page.addInitScript(() => {
    window.__seen = [];
    const grab = () => { if (!document.body || window.__settled) return; if (/#\d/.test((document.getElementById('topSignalText') || {}).textContent || '')) { window.__settled = true; return; } const x = document.body.innerText.replace(/\s+/g, ' '); if (x && window.__seen[window.__seen.length - 1] !== x) window.__seen.push(x); };
    new MutationObserver(grab).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    const tick = () => { grab(); requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  });
  for (const [name, fixture, glob] of [['demo', '', '**/demo-snapshot.json'], ['configured URL', 'snapshot.queue.json', '**/tests/fixtures/snapshot.queue.json']]) {
    for (const view of ['ops', 'objects', 'actions', 'graph', 'onto', 'plan', 'team', 'me']) {
      // the response is held until the page has been read in its loading state, so the check does not depend on machine speed
      let release; const held = new Promise(x => { release = x; });
      const r = await open(browser, w, h, fixture, { view, route: async page => { await watch(page); await page.route(glob, async q => { await held; await q.fallback(); }); } });
      await r.page.waitForTimeout(300); const during = await r.page.locator('#topSignalText').textContent(); release();
      await r.page.waitForFunction(() => window.__settled, null, { timeout: 5000 });
      const seen = await r.page.evaluate(() => window.__seen), 
        // The realtime channel is off by design until the user connects it; that is a true setting, not a claim about the snapshot.
        bad = seen.map(x => (x.split('实时通道未连接').join('').split('未连接时快照照常按代拉取').join('').match(EMPTY_COPY) || [])[0]).filter(Boolean);
      ok(seen.length > 0 && during.startsWith('正在加载') && bad.length === 0, `${name}, ${view}: only loading copy before data (${seen.length} states seen)`, bad.slice(0, 3));
      ok(r.errs.length === 0, `zero page errors (${name}, ${view})`, r.errs); await r.ctx.close();
    }
  }
}

// Demo plan entries and decision-log entry: shown and labelled, never stored as the user's own.
async function demoLocalFlow(browser, w, h) {
  console.log(`\n== demo plan and decision log @ ${w}x${h}`);
  const r = await open(browser, w, h, '', { view: 'plan' }), p = r.page;
  ok(await p.locator('#quadGrid .tag').count() === 2 && !(await p.locator('#schedEmpty').isVisible()), 'plan: two labelled demo entries, no empty state');
  await p.locator('#schedTitle').fill('My own item'); await p.locator('#schedTime').fill('11:00'); await p.locator('#schedSubmit').click();
  const own = await p.evaluate(() => JSON.parse(localStorage.getItem('fit.state.v1')).schedule.map(x => x.title));
  ok(own.join() === 'My own item' && await p.locator('#quadGrid .t').count() === 3, 'an own item is stored alone and listed next to the demo entries', own);
  await nav(p, 'v-actions'); await p.locator(HOST + ' [data-inbox-log]').click();
  const S = p.locator('#inboxSheet');
  ok(await S.locator('.inbox-entry').count() === 1 && (await S.locator('.inbox-entry').textContent()).includes('demo-q-05') && (await S.locator('.inbox-entry .tags').textContent()).includes('与本地记录一致'), 'decision log: one demo entry, matching the queue state');
  await closeSheet(p);
  await p.reload(); await p.waitForTimeout(500);
  ok(await p.evaluate(() => JSON.parse(sessionStorage.getItem('helm.demo.decisions.v1')).entries.length === 1 && localStorage.getItem('helm.decisions.v1') === null), 'reload does not add it twice; the real log stays untouched');
  await nav(p, 'v-me'); await p.locator('#snapshotUrl').fill(FIX + '/tests/fixtures/snapshot.queue.json'); await p.locator('#saveSnapshotUrl').click(); await p.waitForTimeout(500);
  ok((await p.locator('#inboxLogCard').textContent()).includes('本地日志还没有记录'), 'own URL: demo log entry gone');
  await nav(p, 'v-plan');
  ok(await p.locator('#quadGrid .tag').count() === 0 && await p.locator('#quadGrid .t').count() === 1, 'own URL: demo plan entries gone, own item kept');
  ok(r.errs.length === 0, 'zero page errors (demo local)', r.errs); await r.ctx.close();
}

// Objects, links and actions as the console presents them; expected values are computed here from the demo file.
async function ontologyFlow(browser, w, h) {
  console.log(`\n== ontology console @ ${w}x${h}`);
  const D = JSON.parse(fs.readFileSync(path.join(REPO, 'demo-snapshot.json'), 'utf8'));
  const q = D.queue.items, all = D.goals.length + D.decisions.length + q.length + D.overview.recent_activity.length + 2;
  const r = await open(browser, w, h, '', { view: 'objects', dsf: 2 }), p = r.page;
  const rows = () => p.locator('#obBody tbody tr').count(), shot = n => p.screenshot({ path: path.join(SHOTS, `${n}-${w}.png`) });
  const fits = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && ['main', 'detail'].every(i => { const e = document.getElementById(i); return e.scrollWidth <= e.clientWidth; }));
  // object browser
  ok(await rows() === all, `browser lists every object (${all})`, await rows());
  await p.locator('[data-facet="types"][data-k="queue"]').click(); ok(await rows() === q.length, 'type filter');
  await p.locator('[data-facet="states"][data-k="pending"]').click(); ok(await rows() === q.filter(x => x.state === 'pending').length, 'type + state filter');
  await p.locator('#obQ').fill('wholesale'); ok(await rows() === 1, 'text filter on top');
  await p.locator('#obClear').click(); ok(await rows() === all, 'clear restores all');
  await p.locator('#obBody [data-sort="title"]').click();
  const col = () => p.locator('#obBody .c-title button.t').allTextContents(), up = await col();
  await p.locator('#obBody [data-sort="title"]').click();
  ok(JSON.stringify(up) === JSON.stringify([...up].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase(), 'zh-CN'))) && (await col())[0] === up[up.length - 1] && await p.locator('#obBody th.c-title').getAttribute('aria-sort') === 'descending', 'title sorts both ways, aria-sort follows');
  await shot('objects');
  // detail of every queue item: transition and conditions come from its own record
  for (const it of q) {
    await p.goto(BASE + '/index.html#/objects/' + encodeURIComponent('queue:' + it.queue_id));
    await p.locator('#dTitle').waitFor();
    const lit = await p.locator('.flow .node:not(.off)').evaluateAll(n => n.map(x => (x.className.match(/st-(\w+)/) || [])[1]));
    const want = { pending: ['pending'], approved: ['pending', 'approved'], rejected: ['pending', 'rejected'], executed: ['pending', 'approved', 'executed'] }[it.state];
    const act = await p.locator('.sec-action').innerText();
    ok(JSON.stringify(lit) === JSON.stringify(want) && await p.locator('.conds li').count() === 5 && (await p.locator('.conds li').first().getAttribute('class')) === (it.state === 'pending' ? 'pass' : 'fail') && act.includes(it.content_hash) && (!it.decision_note || act.includes(it.decision_note)), `${it.queue_id}: transition ${want.join(' → ')}, 5 conditions, parameters as recorded`, lit);
  }
  await p.locator('#detail').evaluate(e => { e.scrollTop = 0; }); await shot('detail');
  ok(await p.locator('#detail .sec-props').isVisible() && await p.locator('#detail .sec-links').isVisible() && await p.locator('#detail .sec-time').isVisible() && await p.locator('#detail .sec-action').isVisible(), 'detail has properties, links, timeline and action');
  const y = s => p.locator('#detail ' + s).evaluate(e => e.getBoundingClientRect().top);
  ok(await y('.sec-action') < await y('.sec-props'), 'action panel comes first for a queue item');
  ok(!r.reqs.some(x => !x.startsWith('GET ')), 'no write request');
  await p.locator('[data-act="reject"]').click(); ok(await p.locator('[data-act="reject"]').getAttribute('aria-pressed') === 'true', 'the other action can be inspected');
  // link traversal and history
  await p.locator('#detail .sec-links button.gn').first().click();
  const goal = D.goals.find(g => g.id === q[q.length - 1].subject_ref);
  ok((await p.locator('#dTitle').textContent()) === goal.display_title, 'link opens the goal');
  await p.goBack(); ok((await p.locator('#dTitle').textContent()) === q[q.length - 1].display_title, 'browser Back returns to the item');
  await p.goto(BASE + '/index.html#/objects/goal%3Anope'); await p.locator('#dTitle').waitFor();
  ok((await p.locator('#detailBody').textContent()).includes('不在当前快照中'), 'unknown object key: stated');
  await closeDetail(p);
  // graph: the canvas is the default form; the column form draws one edge per resolved reference of a decision or queue item
  await nav(p, 'v-graph');
  ok(await p.locator('#gBody svg.gcv').count() === 1 && await p.locator('[data-gm="canvas"]').getAttribute('aria-pressed') === 'true', 'the canvas is the default form of the link graph');
  await p.locator('[data-gm="columns"]').click();
  const ids = new Set(D.goals.map(g => g.id)), refs = [...D.decisions, ...q].filter(x => ids.has(x.subject_ref)).length;
  ok(await p.locator('#gBody svg.edges > path.ln').count() === refs, `graph draws ${refs} links`, await p.locator('#gBody svg.edges > path.ln').count());
  await shot('graph-columns');
  await p.locator('[data-g="pend"]').click(); ok(await p.locator('#gBody .gn.queue').count() === q.filter(x => x.state === 'pending').length, 'pending only');
  await p.locator('[data-g="pend"]').click();
  await p.locator(`#gBody .gn[data-obj="goal:${goal.id}"]`).click();
  if (w >= 1024) ok(await p.locator('#gBody path.ln.hi').count() === [...D.decisions, ...q].filter(x => x.subject_ref === goal.id).length, 'selection highlights its links');
  await closeDetail(p);
  await p.locator('[data-gm="canvas"]').click();
  await nav(p, 'v-onto'); ok((await p.locator('#ontoBody').textContent()).includes('QueueItem.approve'), 'registry lists the action types'); await shot('ontology');
  // command surface
  await p.keyboard.press('Control+k'); await p.locator('#cmd-input').fill('type:queue state:pending');
  ok(await p.locator('#cmd-list .st').count() === 4, 'command surface: type and state words');
  await p.locator('#cmd-input').fill(''); await p.locator('[data-cf="type"][data-k="decision"]').click();
  ok(await p.locator('#cmd-list .cmd-btn:has(svg)').count() === D.decisions.length, 'command surface: type chip'); await shot('command');
  await p.locator('#cmd-input').fill('glass'); await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowUp'); await p.keyboard.press('Enter');
  ok(await p.locator('#detail').isVisible(), 'Enter opens the object'); await closeDetail(p);
  // provenance and overflow in every view, both themes
  for (const th of ['dark', 'light']) {
    await p.locator('#themeBtn').click();
    for (const v of ['v-ops', 'v-objects', 'v-actions', 'v-graph', 'v-onto', 'v-plan', 'v-team', 'v-chat', 'v-me']) {
      await nav(p, v); const pv = await p.locator('#prov').innerText();
      ok(pv.includes('demo-snapshot.json') && /生成于/.test(pv) && await fits(), `${th} ${v}: source and generated_at shown, no sideways scroll`);
    }
    ok((await p.evaluate(() => document.documentElement.dataset.theme)) === th && (await p.evaluate(() => localStorage.getItem('helm.theme'))) === th, th + ' theme applied and stored');
  }
  ok(r.errs.length === 0 && (await p.evaluate(() => window.__cspv)).length === 0, 'zero page errors and CSP violations (ontology)', r.errs); await r.ctx.close();
}

// Charts: figures equal the snapshot's own; no trend without two real generations; ageing order; density.
async function vizFlow(browser, w, h) {
  console.log(`\n== charts, history, density @ ${w}x${h}`);
  const D = JSON.parse(fs.readFileSync(path.join(REPO, 'demo-snapshot.json'), 'utf8')), n = s => D.queue.items.filter(x => x.state === s).length;
  let r = await open(browser, w, h, '', { view: 'ops', dsf: 2 }), p = r.page;
  await p.screenshot({ path: path.join(SHOTS, `overview-${w}.png`), fullPage: w < 1024 });
  const flex = sel => p.locator(sel).evaluateAll(e => e.map(x => [x.className, Number(x.style.flexGrow)]));
  ok(JSON.stringify(await flex('.panel:has(.lg button) .stack i')) === JSON.stringify([['f-pending', n('pending')], ['f-approved', n('approved')], ['f-executed', n('executed')], ['f-rejected', n('rejected')]]), 'queue bar: segments equal the queue counts');
  const b = D.overview.goals_activity_buckets;
  ok(JSON.stringify((await flex('.panel:has(.hb.plain) .stack i')).map(x => x[1])) === JSON.stringify([b.updated_last_24h, b.updated_last_7d, b.older]), 'goal freshness bar: segments equal the buckets');
  ok(await p.locator('.tile').count() === D.fleet_health.healthy + D.fleet_health.degraded + D.fleet_health.down && await p.locator('.tile.f-degraded').count() === D.fleet_health.degraded, 'health tiles: one per counted agent');
  ok(await p.locator('.ev').count() === D.queue.items.length + D.queue.items.filter(x => x.decided_at).length + D.decisions.length + D.overview.recent_activity.length, 'activity timeline: one mark per event');
  ok(await p.locator('.spark,.bands,.trend').count() === 0 && (await p.locator('#histNote').textContent()).includes('不画趋势') && (await p.evaluate(() => localStorage.getItem('helm.history.v1'))) === null, 'demo: no trend, no band, nothing recorded, and the page says why');
  ok(await p.locator('button.kpi:not(.fresh)').evaluateAll(e => e.length === 6 && e.every(x => x.querySelector('.meter') && x.querySelector('.sub').textContent.trim())), 'every figure carries a comparison');
  const lines = await p.locator('.first .row .t').allTextContents(), want = D.queue.items.filter(x => x.state === 'pending').sort((a, c) => a.requested_at < c.requested_at ? -1 : 1).map(x => x.display_title);
  ok(JSON.stringify(lines.slice(0, want.length)) === JSON.stringify(want), 'queue list: longest wait first', lines);
  if (w >= 1024) {
    const vis = await p.evaluate(() => new Set([...document.querySelectorAll('#opsBody .row')].filter(e => { const q = e.querySelector('.t').getBoundingClientRect(); return q.top >= 0 && q.bottom <= innerHeight; }).map(e => e.dataset.obj)).size);
    ok(vis >= 12, 'first screen lists at least 12 objects (3 x the 4 of the old one)', vis); console.log('  objects listed on the first screen: ' + vis);
  }
  // a briefing of any length: on a desktop it takes three lines and the lists keep their place; on a phone or tablet it shows in full; the detail always has all of it
  for (const locale of ['zh-CN', 'en-US']) {
    const top = [], text = n => 'A sentence of the briefing that goes on for a while. '.repeat(n).trim();
    for (const k of [1, 40]) {
      const E = JSON.parse(JSON.stringify(D)); E.briefing.summary = text(k);
      const o = await open(browser, w, h, '', { view: 'ops', locale, route: q => q.route('**/demo-snapshot.json', x => x.fulfill({ contentType: 'application/json', body: JSON.stringify(E) })) }), sum = o.page.locator('.brief .sum');
      top.push(await o.page.evaluate(() => document.querySelector('.ops>.first').getBoundingClientRect().top));
      const long = k > 1, name = `${long ? 'long' : 'one-line'} briefing, ${locale}`, all = o.page.locator('.brief h2 button'), title = o.page.locator('.brief .pad button'), cutHere = long && w >= 1024, seen = async () => await all.count() === 1 && await all.isVisible();
      // an app without these elements fails the checks below at once; waiting for them would time out and end the run
      if (long) { const m = await sum.count() ? await sum.evaluate(e => [Math.round(e.clientHeight / parseFloat(getComputedStyle(e).lineHeight)), e.scrollHeight > e.clientHeight + 1]) : [];
        ok(w >= 1024 ? m[0] === 3 && m[1] : m[0] > 3 && !m[1], `${name}: ${w >= 1024 ? 'three lines' : 'shown in full'}`, m); }
      ok(await seen() === cutHere, `${name}: "View all" ${cutHere ? 'shows, the text is cut' : 'does not show, nothing is cut'}`);
      for (const [who, c] of [['"View all"', all], ['the title', title]]) {
        if (c === all && !cutHere) continue; if (!await c.count() || !await c.isVisible()) { ok(false, `${name}: ${who} opens the whole text`, 'not there'); continue; }
        if (locale === 'zh-CN') await c.click(); else { await c.focus(); await o.page.keyboard.press('Enter'); } await o.page.locator('#dTitle').waitFor(); ok((await o.page.locator('#detailBody').textContent()).includes(text(k)), `${name}: ${who} opens the whole text`);
        await o.page.keyboard.press('Escape'); await o.page.locator('#detail').waitFor({ state: 'hidden' }); ok(await c.evaluate(e => e === document.activeElement), `${name}: Escape returns the focus to ${who}`, await o.page.evaluate(() => document.activeElement.outerHTML.slice(0, 120)));
      }
      if (cutHere) { // every desktop width, also with a detail open beside the overview
        const lines = async () => { await o.page.waitForTimeout(80); return [await sum.evaluate(e => Math.round(e.clientHeight / parseFloat(getComputedStyle(e).lineHeight))), await seen()]; }, got = {};
        await o.page.setViewportSize({ width: 1023, height: h }); const tablet = await lines(); ok(tablet[0] > 3 && !tablet[1], `${name}: in full up to 1023 px`, tablet); for (const x of [1024, 1170, w]) { await o.page.setViewportSize({ width: x, height: h }); got[x] = await lines(); await title.click(); await o.page.locator('#dTitle').waitFor(); got[x + ' with a detail'] = await lines(); await o.page.keyboard.press('Escape'); await o.page.locator('#detail').waitFor({ state: 'hidden' }); }
        ok(Object.values(got).every(v => v[0] === 3 && v[1]), `${name}: three lines and "View all" from 1024 px on, also with a detail open`, got); }
      if (cutHere && await seen()) { // the width decides: narrower shows the whole text, and a focus on the button is not lost
        const size = async (x, want) => { await o.page.setViewportSize({ width: x, height: h }); for (let i = 0; i < 20 && await seen() !== want; i++) await o.page.waitForTimeout(50); return await seen() === want; };
        await all.focus(); ok(await size(1000, false) && await title.evaluate(e => e === document.activeElement), `${name}: in a narrower window "View all" goes and the title takes its focus`); ok(await size(w, true), `${name}: in the wide window it is back`);
      }
      ok(o.errs.length === 0, `zero page errors (${name})`, o.errs); await o.ctx.close();
    }
    const E = JSON.parse(JSON.stringify(D)); E.briefing.summary = 'A word without a break: ' + 'x'.repeat(900);
    const o = await open(browser, w, h, '', { view: 'ops', locale, route: q => q.route('**/demo-snapshot.json', x => x.fulfill({ contentType: 'application/json', body: JSON.stringify(E) })) }), wide = await o.page.evaluate(() => { const e = document.querySelector('.brief .pad'), r = document.createRange(); r.selectNodeContents(e); return [Math.round(r.getBoundingClientRect().right - e.getBoundingClientRect().right), document.documentElement.scrollWidth - innerWidth, e.scrollWidth - e.clientWidth]; });
    ok(wide.every(v => v <= 1), `briefing, ${locale}: a word without a break stays inside the card`, wide); await o.ctx.close();
    ok(w < 1024 || top[1] - top[0] < 30, `long briefing, ${locale}: the lists under it stay in place`, top); console.log(`  lists start at ${top.map(Math.round).join(' px with a one-line briefing, ')} px with a long one`);
  }
  for (const by of ['click', 'Enter']) { const row = p.locator('.first .row').first(), twin = await row.evaluate(e => [...document.querySelectorAll('#opsBody button[data-obj]')].filter(x => x.dataset.obj === e.dataset.obj).length);
    if (by === 'click') await row.click(); else { await row.focus(); await p.keyboard.press('Enter'); } await p.locator('#dTitle').waitFor(); await p.keyboard.press('Escape'); await p.locator('#detail').waitFor({ state: 'hidden' });
    ok(twin > 1 && await row.evaluate(e => e === document.activeElement), `Escape returns the focus to the list row, not to its mark on the timeline (${by})`, [twin, await p.evaluate(() => document.activeElement.outerHTML.slice(0, 120))]); }
  const cut = () => p.evaluate(() => [...document.querySelectorAll('.row .t,.c-title .t,.gn .t,#dTitle')].filter(e => e.offsetParent && (e.scrollWidth > e.clientWidth + 1 || getComputedStyle(e).textOverflow === 'ellipsis')).map(e => e.textContent));
  for (const v of ['v-ops', 'v-objects', 'v-actions', 'v-graph']) { await nav(p, v); const c = await cut(); ok(c.length === 0, 'no truncated title in ' + v, c.slice(0, 3)); }
  await nav(p, 'v-ops'); await p.locator('[data-fk="k:vPend"]').click();
  ok(await p.locator('#obBody tbody tr').count() === n('pending') && (await p.locator('#obBody .c-title .t').first().textContent()) === want[0], 'pending figure opens the filtered table, longest wait first');
  await p.locator('#obClear').click();
  await p.locator('[data-facet="ages"][data-k="a3"]').click(); ok(await p.locator('#obBody tbody tr').count() === 2, 'waiting-time filter'); 
  // edges
  await nav(p, 'v-graph');
  await p.locator('#gBody path.hit').first().focus(); await p.keyboard.press('Enter');
  ok((await p.locator('#detailBody').textContent()).includes('subject_ref') && (await p.evaluate(() => location.hash)).includes('link%3A') && await p.locator('#detailBody .row').count() === 2, 'an edge opens the link with both ends (keyboard)');
  await closeDetail(p);
  const free = await p.evaluate(() => [...document.querySelectorAll('#gBody path.hit')].map(e => { for (let i = 1; i < 40; i++) { const m = e.getPointAtLength(e.getTotalLength() * i / 40).matrixTransform(e.getScreenCTM()); if (window.__linkOf(m.x, m.y) === e) return [m.x, m.y]; } return null; }));
  ok(free.length > 0 && free.every(Boolean), 'every edge can be reached with the pointer', free.filter(x => !x).length); const at = free.find(Boolean);
  await p.mouse.click(at[0], at[1]); ok((await p.evaluate(() => location.hash)).includes('link%3A'), 'an edge opens the link (pointer)', [at, await p.evaluate(a => [location.hash, document.elementFromPoint(a[0], a[1]).outerHTML.slice(0, 200)], at)]); await closeDetail(p);
  if (w >= 1024) { await p.locator('#gBody [data-n="queue:demo-q-01"] .sh').hover(); ok(await p.locator('#gBody .nodes .gn.nb').count() === 2 && await p.locator('#gBody path.ln.nb').count() === 1, 'pointing at a node lights up its link'); }
  // search around
  await p.goto(BASE + '/index.html#/graph/' + encodeURIComponent('queue:demo-q-01')); await p.locator('#dTitle').waitFor();
  if (w >= 1024) {
    await p.locator('[data-sa="goal"]').click(); ok(await p.locator('#gBody .nodes .gn:not(.out)').count() === 2, 'search around: item plus its goal only');
    await p.locator('#gBody .nodes .gn.goal:not(.out) .sh').first().click(); await p.locator('[data-sa="activity"]').click(); ok(await p.locator('#gBody .nodes .gn.activity').count() === D.overview.recent_activity.filter(x => x.subject_ref === 'demo-goal-supplier').length, 'one hop further: the goal\'s activity');
    await p.locator('[data-sa="all"]').click(); ok(await p.locator('#gBody .nodes .gn.queue').count() === D.queue.items.length, 'whole graph again');
  }
  ok(r.errs.length === 0, 'zero page errors (charts)', r.errs); await r.ctx.close();
  // history from real generations only
  let gen = 46, gone = 0, restart = false;
  r = await open(browser, w, h, 'snapshot.queue.json', { view: 'ops', dsf: 2, route: page => page.route('**/tests/fixtures/snapshot.queue.json', async q => {
    const body = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/snapshot.queue.json'), 'utf8')); body.generation_seq = gen; freshen(body); body.generated_at = new Date(Date.now() - (restart ? 1 : 60 - gen) * 60000).toISOString();
    body.queue.items.filter(i => i.state === 'pending').slice(0, gone).forEach(i => { i.state = 'approved'; });
    await q.fulfill({ contentType: 'application/json', body: JSON.stringify(body) }); }) });
  p = r.page; const hist = () => p.evaluate(() => JSON.parse(localStorage.getItem('helm.history.v1'))), again = async () => { await p.reload(); await p.waitForTimeout(500); };
  ok((await hist()).points.length === 1 && await p.locator('.spark,.bands').count() === 0 && (await p.locator('#histNote').textContent()).includes('只见过这一代'), 'first generation: recorded, no trend drawn');
  await again(); ok((await hist()).points.length === 1 && await p.locator('.spark').count() === 0, 'same generation again: still one point');
  gen = 48; gone = 4; await again();
  const card = p.locator('[data-fk="k:vPend"]');
  ok((await card.textContent()).includes('▼ −4') && (await card.textContent()).includes('较 #46') && (await card.locator('.spark').getAttribute('aria-label')).includes('#46 31, #48 27'), 'second generation: change and line from the two real points; 47 not filled in', await card.textContent());
  ok(await p.locator('.bands').first().locator('.bcol').count() === 2, 'state band: one column per generation seen');
  gen = 49; gone = 2; await again(); ok((await card.textContent()).includes('▲ +2') && (await p.locator('#histNote').textContent()).includes('3 代'), 'third generation: rise shown');
  await p.screenshot({ path: path.join(SHOTS, `overview-history-${w}.png`), fullPage: w < 1024 });
  ok(!/display_title|"title"|cq\d/.test(JSON.stringify((await hist()).points)), 'history holds counts only');
  restart = true; gen = 3; await again();
  ok((await hist()).points.map(x => x.g).join() === '3' && await p.locator('.spark').count() === 0, 'generation number went back on newer data: a new history starts, no line across the two');
  ok(r.errs.length === 0, 'zero page errors (history)', r.errs); await r.ctx.close();
}

// HELM-SUP-005 "SIGNAL": what is orange, how state chips map, one signal card per view, no blue / pure red / pure green / pure black,
// and the contrast of every visible text, read from computed styles in both modes.
const SIGNAL = { light: ['#ff4713', '#d63a0e'], dark: ['#ff4713'] };
const TOKENS = {
  light: { paper: '#FAFAF7', surface: '#FFFFFF', ink: '#17181C', muted: '#6E7278', hairline: '#E4E2DC', signal: '#FF4713', healthy: '#0F836C', degraded: '#A97B0F', down: '#A63A29' },
  dark: { paper: '#141518', surface: '#1C1E22', ink: '#EDEEF0', muted: '#9BA0A6', hairline: '#2A2D33', signal: '#FF4713', healthy: '#2FA98C', degraded: '#C99A2E', down: '#D0604A' } };
// The only elements allowed to be orange (rule 2).
const SIGNAL_OK = { 'pending count': '#navActN,.fig.pend,.kpi.is-pend .v', 'pending chip / mark': '.st-pending,.st-pending *,.flow .node.st-pending.cur', 'signal card': '.kpi.is-signal,.kpi.is-signal .cap', 'pending series': '.f-pending,.b-pend,.b-pend0,.m-pending,.is-pend .meter i,.is-pend .spark *,.ev.e-pending,.tl li.e-pending', 'pending node / link': '.gn.pd,.gn.pd *,path.ln.pd', 'primary action': '.btn.primary', 'freshness marker': '.pv.gen b,.kpi.fresh .cap' };
function colorAudit([signal, allow]) {
  const px = c => { let m = /^rgba?\(([^)]+)\)/.exec(c); if (m) { const v = m[1].split(/[ ,/]+/).map(Number); return [v[0], v[1], v[2], v[3] === undefined ? 1 : v[3]]; } m = /^color\(srgb ([^)]+)\)/.exec(c); if (m) { const v = m[1].split(/[ /]+/).map(Number); return [v[0] * 255, v[1] * 255, v[2] * 255, v[3] === undefined ? 1 : v[3]]; } return null; };
  const hex = p => '#' + p.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  const hue = p => { const [r, g, b] = p, mx = Math.max(r, g, b), c = mx - Math.min(r, g, b); if (!c) return [0, 0]; return [60 * (mx === r ? ((g - b) / c + 6) % 6 : mx === g ? (b - r) / c + 2 : (r - g) / c + 4), c]; };
  const lum = p => { const [r, g, b] = p.slice(0, 3).map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
  const over = (f, b) => [0, 1, 2].map(i => f[i] * f[3] + b[i] * (1 - f[3])).concat(1);
  const ground = e => { const st = []; for (; e; e = e.parentElement) { const c = px(getComputedStyle(e).backgroundColor); if (c && c[3] > 0) { st.push(c); if (c[3] === 1) break; } } let g = [255, 255, 255, 1]; while (st.length) g = over(st.pop(), g); return g; };
  const name = e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.getAttribute('class') ? '.' + e.getAttribute('class').trim().split(/\s+/).join('.') : '');
  const out = { orange: {}, stray: new Set(), banned: new Set(), low: new Set(), pairs: {}, texts: 0, cards: [...document.querySelectorAll('button.kpi,div.kpi,.card,.panel,.sec,.inbox-confirm,.inbox-local-now')].filter(e => e.offsetParent && signal.includes(hex(px(getComputedStyle(e).borderTopColor)))).map(e => e.getAttribute('data-fk') || name(e)) };
  document.querySelectorAll('html,body,body *').forEach(e => {
    if (e.checkVisibility && !e.checkVisibility()) return;
    const svg = e instanceof SVGElement, cs = getComputedStyle(e), used = [], text = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    const see = (s, t) => { for (const k of ['Top', 'Right', 'Bottom', 'Left']) if (parseFloat(s['border' + k + 'Width'])) used.push(s['border' + k + 'Color']); used.push(s.backgroundColor, ...(s.backgroundImage.match(/(rgba?|color)\([^)]*\)/g) || []), ...(s.boxShadow.match(/(rgba?|color)\([^)]*\)/g) || [])); if (t) used.push(s.color); if (s.outlineStyle !== 'none') used.push(s.outlineColor); };
    if (svg) { if (!/^(svg|g|tspan)$/.test(e.tagName) || text) { if (cs.fill !== 'none') used.push(cs.fill); if (cs.stroke !== 'none') used.push(cs.stroke); } } else see(cs, text);
    for (const ps of ['::before', '::after']) { const s = getComputedStyle(e, ps); if (!svg && s.content !== 'none' && s.content !== 'normal' && s.display !== 'none') see(s, s.content.length > 2); }
    used.map(px).filter(p => p && p[3] > 0).forEach(p => {
      const [h, c] = hue(p), x = hex(p);
      if ((c > 24 && h >= 175 && h <= 330) || x === '#000000' || (p[0] > 200 && p[1] < 40 && p[2] < 40) || (p[1] > 110 && p[0] < 20 && p[2] < 20)) out.banned.add(name(e) + ' ' + x);
      // orange = the signal hue at any strength (signal tints of the matrix included); down and degraded sit outside by hue or chroma
      if (signal.includes(x) || (c > 150 && h >= 8 && h <= 32)) { const k = Object.keys(allow).find(k => e.matches(allow[k])); if (k) (out.orange[k] = out.orange[k] || new Set()).add(e); else out.stray.add(name(e) + ' ' + x); }
    });
    if (text && !/^(OPTION|SELECT|TITLE|SCRIPT|STYLE)$/.test(e.tagName)) {
      for (let q = e; q; q = q.parentElement) if (getComputedStyle(q).opacity !== '1') return;
      if (cs.fontSize === '0px') return;
      const g = ground(svg ? e.ownerSVGElement.parentElement : e), f = over(px(svg ? cs.fill : cs.color), g), r = ratio(f, g); out.texts++;
      const k = hex(f) + ' on ' + hex(g); out.pairs[k] = Math.round(r * 100) / 100; if (r < 4.5) out.low.add(name(e) + ' ' + k + ' ' + r.toFixed(2));
    }
  });
  Object.keys(out.orange).forEach(k => { out.orange[k] = out.orange[k].size; });
  out.primary = ['#main', '#detail', '#inboxSheet.open', '#cmd-palette.open'].map(q => [...document.querySelectorAll(q + ' .btn.primary')].filter(e => e.checkVisibility()).map(e => e.id || e.textContent)).filter(x => x.length > 1);
  return Object.assign(out, { stray: [...out.stray], banned: [...out.banned], low: [...out.low] });
}
async function colorFlow(browser, w, h) {
  console.log(`\n== colour spec SIGNAL @ ${w}x${h}`);
  // the shipped files: every colour literal sits in the two token blocks, and none is blue, pure red, pure green or pure black; only the ring of the logo is black
  const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8'), css = html.slice(html.indexOf('<style>'), html.indexOf('</style>')), lit = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?![\w-])|rgba?\([^)]*\)|hsla?\([^)]*\)/g;
  const blocks = css.match(/:root(?:,:root)?\[data-theme="(?:light|dark)"\]\{[^}]*\}/g) || [], outside = blocks.reduce((s, b) => s.replace(b, ''), css);
  ok(blocks.length === 2 && !(outside.match(lit) || []).length, 'every CSS colour is a token of the light or dark block', outside.match(lit));
  const rgb = c => c[0] === '#' ? [0, 1, 2].map(i => parseInt(c.length === 4 ? c[i + 1] + c[i + 1] : c.substr(1 + 2 * i, 2), 16)) : c.match(/[\d.]+/g).slice(0, 3).map(Number);
  const isBlue = c => { const [r, g, b] = rgb(c); return b > r + 12 && b > g + 6; }, isPure = c => { const [r, g, b] = rgb(c); return (!r && !g && !b) || (r > 200 && g < 40 && b < 40) || (g > 110 && r < 20 && b < 20); };
  const shipped = [blocks.join(' '), html.slice(0, html.indexOf('<style>')), html.slice(html.indexOf('</style>')).replace(/&#\d+;/g, ''), fs.readFileSync(path.join(REPO, 'manifest.webmanifest'), 'utf8'), fs.readFileSync(path.join(REPO, 'icons', 'icon.svg'), 'utf8').replace(/#000000\b/g, '')].join('\n').match(lit);
  ok(shipped.length > 40 && !shipped.some(isBlue) && !shipped.some(isPure) && !/\b(?:color|background|fill|stroke|border(?:-\w+)?)\s*[:=]\s*"?(?:blue|navy|red|green|lime|black)\b/i.test(html), 'no blue, pure red, pure green or pure black in the shipped CSS, markup, manifest and icon (the black ring of the logo aside)', shipped.filter(c => isBlue(c) || isPure(c)));
  // the light status colours stay apart without hue: down < healthy < degraded in relative luminance, each step at least 0.05
  const lum = c => rgb(c).map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0), L = TOKENS.light, ls = [L.down, L.healthy, L.degraded].map(lum);
  ok(ls[1] - ls[0] >= .05 && ls[2] - ls[1] >= .05, 'light status colours: luminance steps of at least 0.05', ls);
  for (const th of ['light', 'dark']) {
    const r = await open(browser, w, h, '', { view: 'ops', route: p => p.addInitScript(v => localStorage.setItem('helm.theme', v), th) }), p = r.page;
    const tok = await p.evaluate(ks => { const s = getComputedStyle(document.documentElement); return Object.fromEntries(ks.map(k => [k, s.getPropertyValue('--' + k).trim()])); }, Object.keys(TOKENS[th]));
    ok(JSON.stringify(tok) === JSON.stringify(TOKENS[th]), th + ': tokens as specified', tok);
    const look = async (v, cards) => {
      const a = await p.evaluate(colorAudit, [SIGNAL[th], SIGNAL_OK]);
      ok(!a.stray.length, `${th} ${v}: orange only on what awaits a decision, the primary action and the freshness marker`, a.stray);
      ok(!a.banned.length, `${th} ${v}: no blue, pure red, pure green or pure black rendered`, a.banned);
      ok(!a.low.length && a.texts > 5, `${th} ${v}: every text at least 4.5:1`, a.low);
      ok(JSON.stringify(a.cards) === JSON.stringify(cards || []), `${th} ${v}: ${cards ? 'exactly one signal card' : 'no signal card'}`, a.cards);
      ok(!a.primary.length, `${th} ${v}: at most one primary action per surface`, a.primary);
      if (process.env.HELM_AUDIT) console.log('  AUDIT ' + JSON.stringify({ w, th, v, orange: a.orange, cards: a.cards, texts: a.texts, pairs: a.pairs }));
      await p.screenshot({ path: path.join(SHOTS, `signal-${th}-${v}-${w}.png`) });
    };
    await look('ops', ['k:vOldest']);
    // state chips: one colour per state, and nothing else
    const want = { pending: th === 'light' ? '#d63a0e' : TOKENS.dark.signal, approved: TOKENS[th].healthy, executed: TOKENS[th].muted, rejected: TOKENS[th].down };
    await nav(p, 'v-actions'); await p.locator('[data-inbox-tab="all"]').click();
    const chips = await p.evaluate(ks => { const hx = c => '#' + c.match(/\d+/g).slice(0, 3).map(n => Number(n).toString(16).padStart(2, '0')).join(''); return ks.map(k => { const e = [...document.querySelectorAll('#actionsHost .st-' + k)]; return [k, [...new Set(e.map(x => hx(getComputedStyle(x).color)))].join(), [...new Set(e.map(x => hx(getComputedStyle(x, '::before').borderTopColor)))].join()]; }); }, Object.keys(want));
    ok(chips.every(([k, c, m]) => c === want[k].toLowerCase() && m === (k === 'pending' ? TOKENS[th].signal : want[k]).toLowerCase()), th + ': chips pending = signal, approved = healthy, executed = muted, rejected = down', chips);
    await look('actions');
    await p.locator(`${HOST} [data-obj^="queue:"]`).first().click(); await look('actions-detail'); await closeDetail(p);
    await nav(p, 'v-objects'); await look('objects');
    await p.locator('#obFacets [data-k="pending"]').click(); await p.locator('#obBody tbody tr').first().hover(); await look('objects-filtered');
    await nav(p, 'v-graph'); await look('graph');
    const g = await p.evaluate(() => { const f = s => [...new Set([...document.querySelectorAll('#gBody .nodes ' + s)].map(e => getComputedStyle(e).fill))]; return { goal: f('.gn.goal .bd'), pend: f('.gn.pd .bd'), rest: f('.gn:not(.pd) .bd'), dot: f('.gn.health .mk') }; });
    const gray = c => { const v = c.match(/\d+/g).slice(0, 3).map(Number); return Math.max(...v) - Math.min(...v) < 16; };
    ok(g.goal.length === 1 && g.rest.every(gray) && g.pend.join() === 'rgb(255, 71, 19)' && g.dot.length === 1 && !gray(g.dot[0]), th + ' graph: nodes gray, pending nodes signal, team health a dot in its family colour', g);
    await p.locator('#gBody .nodes .gn.goal').first().focus(); await look('graph-focus');
    await p.locator('[data-gm="columns"]').click(); await look('graph-columns'); await p.locator('[data-gm="canvas"]').click();
    for (const v of ['onto', 'plan', 'team', 'chat', 'me']) { await nav(p, 'v-' + v); await look(v); }
    await p.keyboard.press('Control+k'); await look('command'); await p.keyboard.press('Escape');
    await nav(p, 'v-actions'); await openSheet(p); await p.locator('#inboxSheet .inbox-opt').first().click(); await p.locator('#inboxReason').fill('ok'); await look('sheet');
    ok(!r.errs.length, th + ': zero PAGEERROR', r.errs); await r.ctx.close();
  }
  // a configured snapshot: waits past 24 h, an unknown state, live and stale
  for (const th of ['light', 'dark']) for (const age of [5 * 60000, 8 * 86400000]) {
    const r = await open(browser, w, h, 'snapshot.queue.json', { view: 'ops', generatedAt: new Date(Date.now() - age).toISOString(), route: p => p.addInitScript(v => localStorage.setItem('helm.theme', v), th) });
    for (const v of ['ops', 'objects', 'actions']) {
      await nav(r.page, 'v-' + v); if (v === 'actions') await r.page.locator('[data-inbox-tab="all"]').click();
      const a = await r.page.evaluate(colorAudit, [SIGNAL[th], SIGNAL_OK]);
      ok(!a.stray.length && !a.banned.length && !a.low.length && a.cards.length === (v === 'ops' ? 1 : 0), `${th} ${v}, configured snapshot ${age > 86400000 ? 'stale' : 'live'}: colour rules hold`, [a.stray, a.banned, a.low, a.cards]);
    }
    await r.ctx.close();
  }
  // no pending item: nothing is signalled as waiting, and no card takes the signal border
  const e = await open(browser, w, h, 'snapshot.queue-empty.json', { view: 'ops' });
  const a = await e.page.evaluate(colorAudit, [SIGNAL.light, SIGNAL_OK]);
  ok(!a.cards.length && Object.keys(a.orange).join() === 'freshness marker', 'empty queue: the freshness marker is the only signal on the overview', a.orange); await e.ctx.close();
}

// The live data service behind its switch: the real server handler on the page's own origin, with an adapter whose time and failures the test sets.
async function liveFlow(browser, w, h) {
  console.log(`\n== live data service @ ${w}x${h}`);
  const seed = JSON.parse(fs.readFileSync(path.join(REPO, 'server/data/fleet-overview.seed.json'), 'utf8')), ago = ms => new Date(Date.now() - ms).toISOString();
  const ALL = ['active_chats', 'enabled_jobs', 'personal_goals', 'tracked_active', 'anomalies'], handler = sources => createHandler({ adapter: { name: 'file', sources }, log: () => {} });
  const src = f => handler([{ name: 'muse', surfaces: ALL, read: async () => ({ ...await f(), complete: true }) }]), isApi = r => r.includes('/api/');
  const on = th => ({ view: 'ops', route: p => p.addInitScript(v => { localStorage.setItem('helm.live.v1', '1'); localStorage.setItem('helm.theme', v); }, th || 'light') });
  const look = p => p.evaluate(() => { const q = s => document.querySelector(s), shown = s => !!q(s) && q(s).getClientRects().length > 0, vals = s => [...document.querySelectorAll(s)].map(e => [e.dataset.lv, e.dataset.lvState, e.querySelector('.v,.num').textContent]);
    const color = s => getComputedStyle(q(s)).color; return { state: q('#liveState') && q('#liveState').dataset.liveState, cards: vals('#liveOps .kpi'), rail: vals('#liveTop .lv-row'), rows: vals('#liveOps .panel .lv-row'), railRows: vals('#liveDomains .lv-row'), snap: shown('#opsBody .kpi'), demoCount: shown('#navActN'), banner: shown('#demoBanner'), railShown: shown('#liveTop'), railFirst: q('#nav').firstElementChild.id, top: q('#topSignalText').dataset.sig, notice: q('#liveNotice') && q('#liveNotice').textContent, err: q('#liveOps [data-lv="errored"] .v') && color('#liveOps [data-lv="errored"] .v'), muted: (() => { const e = document.createElement('i'); e.style.color = 'var(--muted)'; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return c; })() }; });
  const colours = async (p, th, name, cards) => { const a = await p.evaluate(colorAudit, [SIGNAL[th], SIGNAL_OK]); ok(!a.stray.length && !a.banned.length && !a.low.length && a.cards.length === cards, `${th} ${name}: colour rules hold`, [a.stray, a.banned, a.low, a.cards]); };
  try {
    // off (default): the service is there, and the page neither asks it nor shows anything of it
    API = src(async () => ({ ...seed, read_at: ago(60000) }));
    let r = await open(browser, w, h, '', { view: 'ops' }), s = await look(r.page);
    ok(!r.reqs.some(isApi) && s.snap && s.banner && !s.railShown && await r.page.locator('#liveOps').isHidden(), 'switch off: no request, demo overview as before', s);
    await r.page.goto(BASE + '/index.html?live=1#/ops'); await r.page.locator('#liveState[data-live-state="ok"]').waitFor();
    ok(r.reqs.filter(isApi).length === 1, '?live=1 turns it on');
    await r.page.goto(BASE + '/index.html?live=0#/ops'); await r.page.waitForTimeout(500);
    ok(r.reqs.filter(isApi).length === 1 && (await look(r.page)).snap, '?live=0 turns it off'); await r.ctx.close();

    // loading, then fresh
    let go; const gate = new Promise(f => { go = f; });
    API = src(async () => { await gate; return { ...seed, read_at: ago(60000) }; });
    r = await open(browser, w, h, '', on()); s = await look(r.page);
    ok(s.state === 'loading' && s.cards.every(c => c[2] === '…') && !s.snap && s.top === 'loading', 'loading: said so, no figures, no demo data in between', s);
    await r.page.screenshot({ path: path.join(SHOTS, `live-loading-${w}.png`) });
    go(); await r.page.locator('#liveState[data-live-state="ok"]').waitFor(); s = await look(r.page);
    ok(JSON.stringify(s.cards.map(c => [c[0], c[2]])) === JSON.stringify([['tap', '未接入'], ['overdue', '未接入'], ['errored', '11 + 56'], ['stalled', '未接入']]), 'four exceptions first, in order; those without a source say so', s.cards);
    ok(JSON.stringify(s.rows.map(c => [c[0], c[2]])) === JSON.stringify([['chat-err', '11'], ['chat-run', '3'], ['chat-done', '144'], ['cf2', '12'], ['cf1', '56'], ['tracked', '113'], ['personal', '18']]), 'domains, each by attention', s.rows);
    ok(s.railFirst === 'liveTop' && s.railShown === (w >= 1024) && JSON.stringify(s.rail) === JSON.stringify(s.cards) && JSON.stringify(s.railRows) === JSON.stringify(s.rows), 'rail: exceptions on top, same figures as the overview; desktop only', s);
    ok(s.top === 'live' && !s.banner && !s.snap && !s.demoCount && s.err !== s.muted, 'fresh: live signal, no demo banner and no demo count beside real figures, errors in the down colour', s);
    await colours(r.page, 'light', 'fresh', 0); await r.page.screenshot({ path: path.join(SHOTS, `live-ok-${w}.png`) });
    await nav(r.page, 'v-objects'); s = await look(r.page); ok(s.banner && s.demoCount && s.top === 'demo', 'another view still shows demo data and says so', s);
    await nav(r.page, 'v-ops');
    // the service goes away: the last figures stay, gray, with the reason
    API = src(async () => { throw new Error('down'); });
    await r.page.locator('#liveRefresh').click(); await r.page.locator('#liveState[data-live-state="error"]').waitFor(); s = await look(r.page);
    ok(s.cards[2][2] === '11 + 56' && s.err === s.muted && s.notice.includes('HTTP 503') && !s.snap && s.top === 'not_connected', 'error after data: last figures in gray, reason shown', s);
    ok(await r.page.evaluate(() => document.activeElement.id) === 'liveRefresh', 'the refresh button keeps the focus');
    await r.page.screenshot({ path: path.join(SHOTS, `live-error-${w}.png`) });
    ok(r.errs.every(e => e.includes('503')), 'zero page errors', r.errs); await r.ctx.close();

    // past the age limits: status first, then tracking
    for (const th of ['light', 'dark']) {
      API = src(async () => ({ ...seed, read_at: ago(2 * 3600e3) })); r = await open(browser, w, h, '', on(th)); s = await look(r.page);
      ok(s.state === 'stale' && s.top === 'stale' && s.err === s.muted && s.rows.every(c => c[1] === (/tracked|personal/.test(c[0]) ? 'ok' : 'stale')), th + ': 2 h old: status figures gray, tracking still fresh', s);
      await colours(r.page, th, 'stale', 0); await r.page.screenshot({ path: path.join(SHOTS, `live-stale-${th}-${w}.png`) }); await r.ctx.close();
      // a source that has the other exceptions
      API = src(async () => ({ ...seed, read_at: ago(60000), anomalies: { awaiting_tap: 4, overdue: 2, stalled: 0 } })); r = await open(browser, w, h, '', on(th)); s = await look(r.page);
      ok(s.cards.map(c => c[2]).join() === '4,2,11 + 56,0', th + ': connected exceptions show their counts, zero included', s.cards); await colours(r.page, th, 'awaiting tap', 1); await r.ctx.close();
    }

    // one source of two fails: its figures stay, gray, and nothing is called removed; a later complete reading removes by name
    let jobs = { ...seed, complete: true, read_at: ago(60000) };
    API = handler([{ name: 'chats', surfaces: ['active_chats', 'anomalies'], read: async () => ({ ...seed, complete: true, read_at: ago(60000) }) }, { name: 'jobs', surfaces: ['enabled_jobs'], read: async () => { if (!jobs) throw new Error('down'); return jobs; } }, { name: 'goals', surfaces: ['personal_goals', 'tracked_active'], read: async () => { throw new Error('down'); } }]);
    r = await open(browser, w, h, '', on()); jobs = null; await r.page.locator('#liveRefresh').click(); await r.page.locator('#liveUnread', { hasText: 'jobs' }).waitFor(); s = await look(r.page);
    const row = k => s.rows.find(c => c[0] === k).slice(1).join();
    ok(row('cf1') === 'stale,56' && row('cf2') === 'stale,12' && row('chat-err') === 'ok,11' && row('tracked') === 'stale,未知' && !(await r.page.locator('#liveRemoved').count()), 'a failed source: last figures gray, never read = unknown, nothing removed, the other source live', s);
    await r.page.screenshot({ path: path.join(SHOTS, `live-source-failed-${w}.png`) });
    jobs = { complete: true, read_at: ago(60000), enabled_jobs: { total: 601, cf_ge1: 56 } }; await r.page.locator('#liveRefresh').click(); await r.page.locator('#liveRemoved').waitFor(); s = await look(r.page);
    ok(row('cf2') === 'ok,已移除' && (await r.page.locator('#liveRemoved').textContent()).includes('enabled_jobs.cf_ge2'), 'absent from a complete reading: removed, by name', s);
    await colours(r.page, 'light', 'source failed', 0); ok(!r.errs.length, 'zero page errors', r.errs); await r.ctx.close();

    // never answered: the snapshot is the fallback, labelled as before
    API = null; r = await open(browser, w, h, '', on()); await r.page.locator('#liveState[data-live-state="error"]').waitFor(); s = await look(r.page);
    ok(s.snap && s.banner && s.notice.includes('快照') && !s.cards.length && s.rail.every(c => c[2] === '—'), 'no service: the overview falls back to the snapshot', s);
    await r.page.screenshot({ path: path.join(SHOTS, `live-fallback-${w}.png`) });
    // under the service worker a live answer is never served from the cache
    await r.page.evaluate(() => navigator.serviceWorker.ready); await r.page.reload(); await r.page.waitForFunction(() => !!navigator.serviceWorker.controller);
    let n = 0; API = src(async () => ({ ...seed, read_at: ago(60000), active_chats: { total: ++n } }));
    const two = await r.page.evaluate(async () => { const g = async () => (await (await fetch('/api/fleet/overview')).json()).surfaces.active_chats.total; const a = await g(), b = await g(); const ks = await caches.keys(); let hit = false; for (const k of ks) for (const q of await (await caches.open(k)).keys()) hit = hit || q.url.includes('/api/'); return [b - a, hit]; });
    ok(two[0] >= 1 && two[1] === false, 'service worker: every live request reaches the service, nothing is cached', two); await r.ctx.close();
  } finally { API = null; }
}

// The pixels of the first frames: no blue, and the page ground is the token from the first painted frame on. Under a service
// worker too: a newer deploy is what paints first, and the cached shell still opens offline.
async function firstFrameFlow(browser, w, h) {
  console.log(`\n== first frame @ ${w}x${h}`);
  for (const th of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } }), p = await ctx.newPage(), lab = await ctx.newPage();
    const frames = async go => {
      await p.goto('about:blank'); const s = await ctx.newCDPSession(p), fr = [];
      s.on('Page.screencastFrame', e => { fr.push(e.data); s.send('Page.screencastFrameAck', { sessionId: e.sessionId }).catch(() => {}); });
      await s.send('Emulation.setCPUThrottlingRate', { rate: 4 }); await p.bringToFront(); await s.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
      await go(); await p.waitForTimeout(1500); await s.send('Page.stopScreencast'); await s.detach();
      return lab.evaluate(async fs => { const out = []; for (const f of fs) { const i = new Image(); i.src = 'data:image/png;base64,' + f; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const x = c.getContext('2d'); x.drawImage(i, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data; let blue = 0; for (let k = 0; k < d.length; k += 4) if (d[k + 2] > d[k] + 40 && d[k + 2] > d[k + 1] + 20) blue++; out.push({ blue, top: '#' + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase() }); } return out; }, fr);
    };
    const good = f => { const q = f.slice(f.findIndex(x => x.top !== '#FFFFFF')); return f.some(x => x.top !== '#FFFFFF') && q.every(x => x.top === TOKENS[th].paper) && f.every(x => !x.blue); };
    await p.goto(BASE + '/index.html'); await p.evaluate(v => localStorage.setItem('helm.theme', v), th);
    const load = () => p.goto(BASE + '/index.html');
    await p.evaluate(() => navigator.serviceWorker.ready); await p.evaluate(async () => { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); });
    let f = await frames(load); ok(good(f), th + ': no blue and the token ground from the first frame, without a worker', f);
    await p.evaluate(() => navigator.serviceWorker.ready); await p.waitForFunction(() => caches.keys().then(k => k.length));
    f = await frames(load); ok(await p.evaluate(() => !!navigator.serviceWorker.controller) && good(f), th + ': the same under the service worker', f);
    ok((await p.evaluate(() => document.querySelector('meta[name="theme-color"]').content)) === TOKENS[th].paper, th + ': browser bar colour matches');
    try {
      SERVER = { html: fs.readFileSync(path.join(REPO, 'index.html'), 'utf8').replace('<body>', '<body data-deploy="next">') };
      await load(); ok(await p.evaluate(() => document.body.dataset.deploy === 'next'), th + ': a newer deploy is the first thing painted, not the cached shell');
      SERVER = { down: true }; await load(); ok(await p.locator('#navActN').count() === 1 && await p.locator('.topbar').isVisible(), th + ': the cached shell opens offline');
    } finally { SERVER = null; }
    await ctx.close();
  }
}
// First visit light, saved choice kept, right colours before the main script runs; filter histogram, unclipped table,
// ageing bands, log reconciliation, metric-card targets.
async function acceptanceFlow(browser, w, h) {
  console.log(`\n== acceptance: theme default, histogram, columns, ageing, drill-down @ ${w}x${h}`);
  const D = JSON.parse(fs.readFileSync(path.join(REPO, 'demo-snapshot.json'), 'utf8'));
  for (const [saved, want] of [[null, 'light'], ['dark', 'dark'], ['light', 'light'], ['bogus', 'light']]) for (const cs of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: cs, serviceWorkers: 'block' }), pg = await ctx.newPage();
    await pg.addInitScript(v => {
      if (v !== null) localStorage.setItem('helm.theme', v);
      window.__th = []; const see = () => { const e = document.documentElement; if (e && document.body) { const x = e.dataset.theme + ' ' + getComputedStyle(document.body).backgroundColor; if (window.__th[window.__th.length - 1] !== x) window.__th.push(x); } };
      new MutationObserver(see).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-theme'] });
    }, saved);
    await pg.goto(BASE + '/index.html'); await pg.waitForTimeout(250);
    const got = await pg.evaluate(() => ({ th: window.__th, kept: localStorage.getItem('helm.theme') }));
    ok(got.th.length === 1 && got.th[0].startsWith(want + ' ') && got.kept === saved, `saved=${saved}, system=${cs}: ${want} from the first body paint, preference untouched`, got);
    await ctx.close();
  }
  const r = await open(browser, w, h, '', { view: 'objects', locale: 'en-US' }), p = r.page;
  const bars = await p.evaluate(() => ['types', 'states', 'ages'].map(g => [...document.querySelectorAll(`[data-facet="${g}"]`)].map(e => ({ n: Number(e.querySelector('.n').textContent), b: e.querySelector('.bar i').getBoundingClientRect().width, t: e.querySelector('.bar').getBoundingClientRect().width, h: e.querySelector('.bar i').getBoundingClientRect().height }))));
  ok(bars.every(g => { const m = Math.max(...g.map(x => x.n)); return g.length > 1 && g.every(x => x.h >= 6 && x.t === g[0].t && Math.abs(x.b - x.t * x.n / m) < 1); }), 'filters are histograms: bar length proportional to the count, one scale per group', bars);
  if (w >= 1024) for (const vw of [1440, 1280, 1024]) for (const sel of [false, true]) {
    await p.setViewportSize({ width: vw, height: h });
    if (sel) await p.locator('#obBody tbody .t').first().click();
    const c = await p.evaluate(() => [...document.querySelectorAll('#obBody td,#obBody th button,.facet .l')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.className + ':' + e.textContent));
    ok(c.length === 0, `no clipped cell at ${vw}${sel ? ' with the detail open' : ''}`, c.slice(0, 4)); if (sel) await closeDetail(p);
  }
  await p.setViewportSize({ width: w, height: h });
  ok(await p.locator('#obBody tbody tr').first().evaluate(e => ['.c-type', '.c-kind', '.c-actor', '.c-subj', '.c-id'].every(s => e.querySelector(s).hasAttribute('title'))), 'secondary cells carry the full value as a tooltip');
  await nav(p, 'v-actions');
  const g = await p.locator(HOST + ' .lgroup').allTextContents();
  ok(JSON.stringify(g) === JSON.stringify(['↓ Waiting longest first', '3h+ · 1', '1–3h · 2', '30–60 min · 1', 'Under 30 min · 0']), 'Pending: all four ageing bands, the empty one included, longest first, order labelled', g);
  const seen = () => p.evaluate(() => [...document.querySelectorAll('#actionsHost .lbands>span')].filter(e => e.offsetParent).map(e => e.textContent));
  const tab = k => p.locator(`${HOST} [data-inbox-tab="${k}"]`).click();
  const FOUR = ['3h+ · 1', '1–3h · 2', '30–60 min · 1', 'Under 30 min · 0'];
  await tab('all'); let all = await seen();
  ok(JSON.stringify(all) === JSON.stringify([...FOUR, 'Ageing counts pending items only']) && await p.locator(HOST + ' [data-obj]').count() === D.queue.items.length, 'All: every item, the four pending bands and the note', all);
  await tab('executed'); ok(await p.locator(HOST + ' .lgroup').count() === 0, 'a decided state shows no ageing bands'); await tab('todo');
  const facets = await p.evaluate(() => [...document.querySelectorAll('[data-facet="ages"]')].map(e => e.querySelector('.l').textContent + ' · ' + e.querySelector('.n').textContent));
  await nav(p, 'v-ops'); const over = await p.evaluate(() => [...document.querySelectorAll('#v-ops [data-drill*="age="]')].map(e => e.querySelector('span').textContent + ' · ' + e.querySelector('b').textContent));
  ok([facets, over].every(x => JSON.stringify(x) === JSON.stringify(FOUR)), 'Overview, Objects and Actions show the same bands and counts', { facets, over }); await nav(p, 'v-actions');
  const cutRow = await p.evaluate(() => [...document.querySelectorAll('#actionsHost .s,#prov .pv:not(.opt) span')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent));
  ok(cutRow.length === 0, 'waiting time and source bar are not clipped', cutRow);
  const sum = await p.locator(HOST + ' .inbox-sum').textContent();
  ok(sum.includes(' · 0 awaiting seal · Decision log: 1 entry (1 already settled in the queue)') && (await p.locator('[data-inbox-log]').first().textContent()) === 'Decision log (1)', 'the summary accounts for every log entry', sum);
  const oldest = D.queue.items.filter(x => x.state === 'pending').sort((a, b) => a.requested_at < b.requested_at ? -1 : 1)[0];
  const card = async () => { await nav(p, 'v-ops'); await p.locator('[data-fk="k:vOldest"]').click(); return p.evaluate(() => [decodeURIComponent(location.hash), document.activeElement.id]); };
  ok(JSON.stringify(await card()) === JSON.stringify(['#/actions/queue:' + oldest.queue_id, 'dTitle']), 'Longest wait opens the longest-waiting item');
  await openSheet(p, oldest.queue_id); await decide(p, p.locator('#inboxSheet'), 'approve', 'test'); await closeSheet(p);
  ok((await card())[0] === '#/actions/queue:' + oldest.queue_id, 'after a local decision it still opens the item its figure measures'); await closeDetail(p);
  await nav(p, 'v-actions'); ok((await p.locator(HOST + ' .inbox-sum').textContent()).includes(' · 1 awaiting seal · Decision log: 2 entries (1 awaiting seal, 1 already settled'), 'a new local decision is counted on both sides');
  await tab('all'); all = await seen();
  ok(JSON.stringify(all) === JSON.stringify([...FOUR, 'Ageing counts pending items only · including 1 awaiting seal']), 'All after a local decision: the hub item is still pending and stays in its band, stated', all); await tab('todo');
  for (const x of D.queue.items.filter(y => y.state === 'pending' && y.queue_id !== oldest.queue_id)) { await openSheet(p, x.queue_id); await decide(p, p.locator('#inboxSheet'), 'approve', 'test'); await closeSheet(p); }
  const none = await p.locator(HOST + ' .lgroup').allTextContents();
  ok(JSON.stringify(none.slice(1)) === JSON.stringify(['3h+ · 0', '1–3h · 0', '30–60 min · 0', 'Under 30 min · 0']) && await p.locator(HOST + ' .inbox-empty').isVisible(), 'Pending with nothing left: four bands at zero and the empty text', none);
  await nav(p, 'v-ops'); await p.locator('#freshCard').focus(); await p.keyboard.press('Enter');
  let d = await p.locator('#detailBody').innerText();
  ok(['demo-snapshot.json', '#' + D.generation_seq, 'generated_at', D.generated_at, 'helm.history.v1', 'no trend is drawn'].every(x => d.includes(x)), 'Data freshness opens source, generation, time and history state (keyboard)', d);
  ok(r.errs.length === 0 && (await p.evaluate(() => window.__cspv)).length === 0, 'zero page errors and CSP violations (acceptance)', r.errs); await r.ctx.close();
  const o = await open(browser, w, h, 'snapshot.queue.json?region=north-9', { view: 'ops', locale: 'en-US' });
  await o.page.locator('#freshCard').click(); d = await o.page.locator('#detailBody').innerText();
  ok(d.includes(FIX + '/tests/fixtures/snapshot.queue.json') && !d.includes('north-9') && d.includes('1 / 240'), 'own source: URL without its query, generations kept', d); await o.ctx.close();
}

// Graph canvas: free layout, legend, drag that survives a reload, reset, wheel / marquee / fit, filters that move nothing, rings,
// unlinked zone, touch. Positions are read as the page draws them (node transforms) and in screen pixels.
async function graphFlow(browser, w, h) {
  console.log(`\n== graph canvas @ ${w}x${h}`);
  const D = JSON.parse(fs.readFileSync(path.join(REPO, 'demo-snapshot.json'), 'utf8')), q = D.queue.items, act = D.overview.recent_activity;
  const total = D.goals.length + D.decisions.length + q.length + act.length + 2, ids = new Set(D.goals.map(g => g.id)), used = new Set([...D.decisions, ...q, ...act].map(x => x.subject_ref));
  const loose = D.goals.filter(g => !used.has(g.id)).length + 2, phone = w < 1024;
  const r = await open(browser, w, h, '', { view: 'graph', locale: 'en-US', dsf: 2, touch: phone }), p = r.page;
  const N = '#gBody .nodes>.gn', node = k => p.locator(`${N}[data-n="${k}"]`);
  const pos = () => p.evaluate(s => Object.fromEntries([...document.querySelectorAll(s)].map(e => [e.dataset.n, e.getAttribute('transform')])), N);
  const view = () => p.evaluate(() => { const m = document.querySelector('#gBody .vp').transform.baseVal.consolidate().matrix; return { k: m.a, x: m.e, y: m.f }; });
  const at = k => p.evaluate(([s, k]) => { const e = [...document.querySelectorAll(s)].find(x => x.dataset.n === k).querySelector('.bd').getBoundingClientRect(); return [e.x + e.width / 2, e.y + e.height / 2]; }, [N, k]);
  const stage = () => p.evaluate(() => { const b = document.querySelector('.g-stage').getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
  const inside = () => p.evaluate(s => { const b = document.querySelector('.g-stage').getBoundingClientRect(); return [...document.querySelectorAll(s)].filter(e => { const c = e.querySelector('.bd').getBoundingClientRect(); return c.left < b.left || c.right > b.right || c.top < b.top || c.bottom > b.bottom; }).map(e => e.dataset.n); }, N);
  const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), stored = () => p.evaluate(() => JSON.parse(localStorage.getItem('helm.graph.v1'))), settle = () => p.waitForTimeout(80);
  const ground = async () => p.evaluate(() => { const b = document.querySelector('.g-stage').getBoundingClientRect(); for (let y = b.top + 12; y < Math.min(b.bottom, innerHeight - 70) - 70; y += 9) for (let x = b.left + 12; x < b.right - 70; x += 9) if ([[0, 0], [50, 40]].every(d => { const e = document.elementFromPoint(x + d[0], y + d[1]); return e && e.classList.contains('gcv'); })) return [x, y]; return null; });
  await p.screenshot({ path: path.join(SHOTS, `graph-${w}.png`) });
  // 1. free layout and legend
  const p0 = await pos(), xs = new Set(Object.values(p0).map(t => Math.round(parseFloat(t.slice(10)))));
  ok(Object.keys(p0).length === total && await p.locator('#gBody path.ln').count() >= [...D.decisions, ...q, ...act].filter(x => ids.has(x.subject_ref)).length, `every object is on the canvas (${total}) with its links`, Object.keys(p0).length);
  ok(xs.size > total * .7, 'nodes are not in columns', xs.size);
  const clash = await p.evaluate(s => { const b = [...document.querySelectorAll(s)].map(e => [e.dataset.n, e.querySelector('.bd').getBoundingClientRect()]), o = []; b.forEach((a, i) => b.slice(i + 1).forEach(c => { if (a[1].left < c[1].right && a[1].right > c[1].left && a[1].top < c[1].bottom && a[1].bottom > c[1].top) o.push(a[0] + ' ' + c[0]); })); return o; }, N);
  ok(clash.length === 0 && (await inside()).length === 0, 'first view: whole graph in frame, no node on another', [clash, await inside()]);
  // the same in small windows, where the scale is small and the shapes are drawn larger; and every link answers to a real mouse
  if (!phone) { for (const [x, y] of [[1280, 720], [1024, 768], [1440, 700], [1366, 650], [1280, 640]]) { await p.setViewportSize({ width: x, height: y }); await p.reload(); await p.locator(N).first().waitFor(); await settle();
      const near = await p.evaluate(s => { const b = [...document.querySelectorAll(s)].map(e => { const r = e.querySelector('.bd').getBoundingClientRect(); return [e.dataset.n, r.x + r.width / 2, r.y + r.height / 2, Math.max(r.width, r.height) / 2]; }), o = []; b.forEach((a, i) => b.slice(i + 1).forEach(c => { const d = Math.hypot(a[1] - c[1], a[2] - c[2]) - a[3] - c[3]; if (d < 2) o.push([a[0], c[0], d]); })); return o; }, N);
      const ways = await p.evaluate(() => [...document.querySelectorAll('#gBody path.hit')].map(e => { const L = e.getTotalLength(), q = []; for (let i = 1; i < 80; i++) { const m = e.getPointAtLength(L * i / 80).matrixTransform(e.getScreenCTM()), u = document.elementFromPoint(m.x, m.y); if (u && u.matches('#gBody .hit,#gBody .wd')) q.push([m.x, m.y]); } return [e.dataset.obj, q]; })), deaf = [];
      for (const [k, q] of ways) { let hit = false; for (const i of [...new Set([.5, .9, .1, .75, .25, .97, .03].map(t => Math.floor(q.length * t)))]) { if (!q[i]) continue; await p.mouse.move(q[i][0], q[i][1]); if (await p.evaluate(k => [...document.querySelectorAll('#gBody .hit.nb')].map(e => e.dataset.obj).join() === k, k)) { hit = true; break; } } if (!hit) deaf.push(k); } await p.mouse.move(2, 2);
      ok(near.length === 0 && deaf.length === 0 && (await inside()).length === 0, `window of ${x} x ${y}: no node on another, every link answers to the mouse (${ways.length})`, [near, deaf, await inside()]); }
    await p.setViewportSize({ width: w, height: h }); await p.reload(); await p.locator(N).first().waitFor(); await settle(); }
  const over = () => p.evaluate(() => { const b = [...document.querySelectorAll('#gBody .lb:not(.hid) text')].map(e => e.getBoundingClientRect()); return b.filter((a, i) => b.slice(i + 1).some(c => a.left < c.right - 4 && a.right > c.left + 4 && a.top < c.bottom - 4 && a.bottom > c.top + 4)).length; });
  ok(await over() === 0 && (phone || await p.locator('#gBody .lb.hid').count() === 0), 'labels do not overlap' + (phone ? '' : ', and all are shown'), await over());
  ok(await p.locator('.g-legend li').count() >= 6 && await p.locator('.g-legend').isVisible() && await p.evaluate(() => new Set([...document.querySelectorAll('.g-legend .bd')].map(e => { const c = getComputedStyle(e); return e.tagName + c.fill + c.strokeDasharray + (e.getAttribute('d') || '').length; })).size) === 6, 'legend: six types, each with its own colour or shape');
  ok(!(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)), 'no sideways scroll');
  // 2. drag, reload, reset
  const K = 'queue:demo-q-04', a = await at(K);
  const cdp = await p.context().newCDPSession(p), touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((c, i) => ({ x: c[0], y: c[1], id: i })) });
  if (phone) { await touch('touchStart', [a]); await p.waitForTimeout(480); for (let i = 1; i <= 6; i++) await touch('touchMove', [[a[0] + 10 * i, a[1] + 8 * i]]); await touch('touchEnd', []); }
  else { await p.mouse.move(a[0], a[1]); await p.mouse.down(); await p.mouse.move(a[0] + 60, a[1] + 48, { steps: 6 }); await p.mouse.up(); }
  await settle(); let b = await at(K), p1 = await pos();
  ok(Math.abs(gap(a, b) - Math.hypot(60, 48)) < 3, (phone ? 'long press and drag' : 'drag') + ' moves the node with the pointer', gap(a, b));
  ok(Object.keys(p0).every(k => k === K || p0[k] === p1[k]) && !(await p.locator('#detail').isVisible()), 'only that node moved; a drag is not a click');
  ok(await p.evaluate(k => { const e = [...document.querySelectorAll('#gBody path.ln')].find(x => x.dataset.a === k), m = e.getAttribute('d').match(/^M(\S+) ([^L]+)/), t = [...document.querySelectorAll('#gBody .nodes>.gn')].find(x => x.dataset.n === k).getAttribute('transform'); return t === `translate(${m[1]} ${m[2]})`; }, K), 'its link follows');
  const st = await stored(); ok(st.maps.length === 1 && st.maps[0].id === 'demo#' + D.generation_seq && Object.keys(st.maps[0].pos).length === total, 'stored under the snapshot identity', st.maps.map(m => m.id));
  await p.reload(); await node(K).waitFor(); await settle();
  ok(JSON.stringify(await pos()) === JSON.stringify(p1), 'after a reload every node is where it was left', [p1[K], (await pos())[K]]);
  await p.locator('[data-gv="reset"]').click(); await settle();
  ok(JSON.stringify(await pos()) === JSON.stringify(p0) && await stored() === null, 'Reset layout returns to the automatic layout');
  await p.reload(); await node(K).waitFor(); ok(JSON.stringify(await pos()) === JSON.stringify(p0), 'and it stays so after a reload');
  // 3. zoom, pan, marquee, fit; the selection stays
  const S = await stage(), c = [S.x + S.w * .4, S.y + S.h * .4];
  if (!phone) {
    await node('goal:demo-goal-support').locator('.sh').click(); ok((await p.locator('#dTitle').textContent()) === D.goals.find(g => g.id === 'demo-goal-support').display_title, 'a click on a node opens its detail'); await settle();
    const sel = async () => (await p.locator(N + '.sel').getAttribute('data-n')) === 'goal:demo-goal-support' && (await p.evaluate(() => location.hash)).includes('goal%3Ademo-goal-support');
    let v = await view(); const n0 = await at('goal:demo-goal-support'); await p.mouse.move(n0[0], n0[1]); await p.mouse.wheel(0, -300); await settle(); let v2 = await view();
    ok(v2.k > v.k * 1.2 && gap(await at('goal:demo-goal-support'), n0) < 3 && await sel(), 'wheel zooms about the pointer, selection kept', [v.k, v2.k]);
    let g = await ground(); await p.mouse.move(g[0], g[1]); await p.mouse.down(); await p.mouse.move(g[0] + 40, g[1] + 30, { steps: 4 }); await p.mouse.up(); await settle(); v = await view();
    ok(Math.abs(v.x - v2.x - 40) < 1 && Math.abs(v.y - v2.y - 30) < 1 && v.k === v2.k && await sel(), 'dragging the ground pans, selection kept');
    await p.locator('[data-gv="fit"]').click(); await settle(); ok((await inside()).length === 0 && await sel(), 'Fit frames the whole graph, selection kept', await inside());
    // marquee around the unlinked zone, once with the tool and once with Shift
    for (const how of ['tool', 'shift']) {
      const z = await p.evaluate(() => { const e = document.querySelector('.zone rect').getBoundingClientRect(); return [e.left, e.top, e.right, e.bottom]; }), before = await view();
      if (how === 'tool') { await p.locator('[data-gv="area"]').click(); ok(await p.locator('[data-gv="area"]').getAttribute('aria-pressed') === 'true', 'area tool on'); } else await p.keyboard.down('Shift');
      await p.mouse.move(z[0] - 4, z[1] - 4); await p.mouse.down(); await p.mouse.move((z[0] + z[2]) / 2, (z[1] + z[3]) / 2, { steps: 3 }); ok(await p.locator('.g-mq').isVisible(), 'the box is drawn');
      await p.mouse.move(z[2] + 4, z[3] + 4, { steps: 3 }); await p.mouse.up(); if (how === 'shift') await p.keyboard.up('Shift'); await settle();
      const y = await p.evaluate(() => { const e = document.querySelector('.zone rect').getBoundingClientRect(), s = document.querySelector('.g-stage').getBoundingClientRect(); return { fill: Math.max(e.width / s.width, e.height / s.height), off: [Math.abs(e.left + e.right - s.left - s.right) / 2, Math.abs(e.top + e.bottom - s.top - s.bottom) / 2] }; });
      ok((await view()).k > before.k && y.fill > .9 && y.fill <= 1 && y.off.every(o => o < 3) && await sel() && await p.locator('[data-gv="area"]').getAttribute('aria-pressed') === 'false' && !(await p.locator('.g-mq').isVisible()), `marquee zoom (${how}) fills the canvas with the region, selection kept`, y);
      if (how === 'shift') await p.screenshot({ path: path.join(SHOTS, `graph-area-${w}.png`) }); await p.locator('[data-gv="fit"]').click(); await settle();
    }
    await closeDetail(p); await settle(); ok((await inside()).length === 0, 'closing the detail fits the untouched view again');
  } else {
    let v = await view(); await touch('touchStart', [c]); for (let i = 1; i <= 5; i++) await touch('touchMove', [[c[0] + 10 * i, c[1] + 6 * i]]); await touch('touchEnd', []); await settle(); let v2 = await view();
    ok(Math.abs(v2.x - v.x - 50) < 1.5 && Math.abs(v2.y - v.y - 30) < 1.5 && v2.k === v.k && !(await p.locator('#detail').isVisible()) && await p.evaluate(() => scrollY) === 0, 'one finger pans the canvas, not the page', [v, v2]);
    await touch('touchStart', [[c[0] - 20, c[1]], [c[0] + 20, c[1]]]); for (let i = 1; i <= 5; i++) await touch('touchMove', [[c[0] - 20 - 8 * i, c[1]], [c[0] + 20 + 8 * i, c[1]]]); await touch('touchEnd', []); await settle(); v = await view();
    ok(Math.abs(v.k / v2.k - 3) < .1, 'two fingers zoom by their distance', v.k / v2.k);
    await p.locator('[data-gv="fit"]').tap(); await settle(); ok((await inside()).length === 0, 'Fit frames the whole graph', await inside());
    const z = await at('goal:demo-goal-support'); await p.locator('[data-gv="area"]').tap(); await touch('touchStart', [[z[0] - 50, z[1] - 50]]); await touch('touchMove', [[z[0], z[1]]]); await touch('touchMove', [[z[0] + 50, z[1] + 50]]); await touch('touchEnd', []); await settle();
    const z2 = await at('goal:demo-goal-support'), s2 = await stage(); ok((await view()).k > 1 && gap(z2, [s2.x + s2.w / 2, s2.y + s2.h / 2]) < 4, 'area tool with one finger', [z2, s2]);
    await p.locator('[data-gv="fit"]').tap(); await settle(); const v3 = await view(), n = await at('goal:demo-goal-support'); // the side where no link runs: on a link the nearer of the two counts
      const q12 = await p.evaluate(([x, y]) => { const ls = [...document.querySelectorAll('#gBody path.hit')].flatMap(e => { const L = e.getTotalLength(), M = e.getScreenCTM(); return Array.from({ length: 41 }, (_, i) => e.getPointAtLength(L * i / 40).matrixTransform(M)); });
        return Array.from({ length: 16 }, (_, i) => [x + 12 * Math.cos(i * Math.PI / 8), y + 12 * Math.sin(i * Math.PI / 8)]).map(q => [...q, Math.min(...ls.map(m => Math.hypot(m.x - q[0], m.y - q[1])))]).sort((a, b) => b[2] - a[2])[0]; }, n);
      await p.touchscreen.tap(q12[0], q12[1]); await p.locator('#dTitle').waitFor();
    ok((await p.locator('#dTitle').textContent()) === D.goals.find(g => g.id === 'demo-goal-support').display_title, 'a tap (12 px off the centre) opens the detail', await p.locator('#dTitle').textContent());
    await p.locator('#detail [data-sa="ring"]').tap(); await settle(); ok(!(await p.locator('#detail').isVisible()) && await p.locator(N + ':not(.out)').count() === 1 + [...D.decisions, ...q, ...act].filter(x => x.subject_ref === 'demo-goal-support').length && JSON.stringify(await view()) === JSON.stringify(v3), 'Search around from the detail returns to the canvas with the first ring, view unchanged');
    await p.locator('[data-sa="all"]').tap();
    // a quick drag (no rest before the finger lifts), then a tap at once: the tap counts, on a control and on a node
    const flick = async () => { await touch('touchStart', [c]); for (let i = 1; i <= 4; i++) { await touch('touchMove', [[c[0] + 15 * i, c[1] + 10 * i]]); await p.waitForTimeout(8); } await touch('touchEnd', []); }, press = async q => { await touch('touchStart', [q]); await touch('touchEnd', []); await settle(); };
    const fb = await p.locator('[data-gv="fit"]').boundingBox(), fit = [fb.x + fb.width / 2, fb.y + fb.height / 2]; await press(fit); await p.waitForTimeout(700); const f0 = await view(); let took = 0;
    for (let i = 0; i < 5; i++) { await flick(); await press(fit); if (JSON.stringify(await view()) === JSON.stringify(f0)) took++; await p.waitForTimeout(700); }
    ok(took === 5, 'a tap on Fit right after a quick drag is not lost (5 of 5)', took);
    await press(fit); await p.waitForTimeout(700); const g0 = await at('goal:demo-goal-support'); await flick(); await press([g0[0] + 60, g0[1] + 40]); ok((await p.evaluate(() => decodeURIComponent(location.hash))) === '#/graph/goal:demo-goal-support', 'nor is a tap on a node', await p.evaluate(() => location.hash)); await closeDetail(p); await press(fit);
  }
  // 4. filters move nothing; unlinked objects never go; rings out and back
  const v0 = await view(), kept = async () => { const x = await pos(); return Object.keys(x).every(k => x[k] === p0[k]) && JSON.stringify(await view()) === JSON.stringify(v0); };
  const zone = async () => await p.locator('.zone').count() === 1 && (await p.locator('.zone text').textContent()).endsWith('· ' + loose);
  ok(await zone(), `unlinked zone holds ${loose} objects`, await p.locator('.zone text').textContent());
  await p.locator('[data-g="pend"]').click(); await settle();
  ok(await p.locator(N + '.queue').count() === q.filter(x => x.state === 'pending').length && await kept() && await zone(), 'Pending only: nothing moves, the zone stays');
  await p.locator('[data-g="pend"]').click(); await settle(); ok(await kept() && Object.keys(await pos()).length === total, 'filter off: the same picture');
  if (!phone) {
    await node('queue:demo-q-03').locator('.sh').click(); const shown = () => p.locator(N + ':not(.out)').count(), kids = [...D.decisions, ...q, ...act].filter(x => x.subject_ref === 'demo-goal-support').length;
    await p.locator('#gBar [data-sa="ring"]').click(); const r1 = await shown(); await p.locator('#gBar [data-sa="ring"]').click(); const r2 = await shown();
    ok(r1 === 2 && r2 === 1 + kids && await p.locator('#gBar [data-sa="ring"]').isDisabled() && await zone(), 'Expand a ring: the goal, then all on it; the zone stays', [r1, r2]); ok(await p.locator(N + '.lo').count() === 0, 'no object inside the rings is faded'); await p.screenshot({ path: path.join(SHOTS, `graph-rings-${w}.png`) });
    await p.locator('[data-sa="back"]').click(); const b1 = await shown(); await p.locator('[data-sa="back"]').click(); const b2 = await shown(); await p.locator('[data-sa="all"]').click();
    ok(b1 === 2 && b2 === 1 && await shown() === total, 'Collapse a ring: back one at a time', [b1, b2]); const x = await pos(); ok(Object.keys(x).every(k => x[k] === p0[k]), 'rings move no node'); await closeDetail(p);
    // keyboard: Enter opens, arrows walk, Close returns the focus
    await node('goal:demo-goal-site').focus(); await p.keyboard.press('ArrowDown'); const f = await p.evaluate(() => document.activeElement.dataset.n); await p.keyboard.press('Enter');
    ok(f && f !== 'goal:demo-goal-site' && (await p.evaluate(() => decodeURIComponent(location.hash))) === '#/graph/' + f, 'keyboard: arrows walk the nodes, Enter opens', f); await p.keyboard.press('Escape'); ok(await p.evaluate(() => document.activeElement.dataset.n) === f, 'Escape returns the focus to the node');
  }
  // 5. alternate form on the same surface
  await p.locator('[data-gm="columns"]').click(); ok(await p.locator('#gBody .band').count() > 0 && await p.locator('#gBody svg.gcv').count() === 0 && await p.locator('[data-g="loose"]').isVisible(), 'the column form is one switch away');
  await p.locator('[data-gm="canvas"]').click(); await settle(); ok(JSON.stringify(await pos()) === JSON.stringify(p0), 'and back');
  await p.locator('#themeBtn').click(); await p.screenshot({ path: path.join(SHOTS, `graph-dark-${w}.png`) });
  ok(r.errs.length === 0 && (await p.evaluate(() => window.__cspv)).length === 0, 'zero page errors and CSP violations (graph)', r.errs); await r.ctx.close();
  // the next generation of the same source keeps the arrangement and places only what is new; another source starts afresh
  let gen = 46, extra = false;
  const o = await open(browser, w, h, 'snapshot.queue.json', { view: 'graph', touch: phone, route: page => page.route('**/tests/fixtures/snapshot.queue.json', async x => {
    const body = freshen(JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/snapshot.queue.json'), 'utf8'))); body.generation_seq = gen; if (extra) body.goals.push({ id: 'g-new', display_title: 'New goal' });
    await x.fulfill({ contentType: 'application/json', body: JSON.stringify(body) }); }) }), op = o.page;
  await op.screenshot({ path: path.join(SHOTS, `graph-queue-${w}.png`) });
  const opos = () => op.evaluate(s => Object.fromEntries([...document.querySelectorAll(s)].map(e => [e.dataset.n, e.getAttribute('transform')])), N);
  const qk = Object.keys(await opos()).find(k => k.startsWith('queue:'));
  await op.evaluate(([s, k]) => { const g = [...document.querySelectorAll(s)].find(e => e.dataset.n === k).querySelector('.bd'), b = g.getBoundingClientRect(), f = (t, x, y) => g.dispatchEvent(new PointerEvent(t, { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, clientX: x, clientY: y })); f('pointerdown', b.x + 5, b.y + 5); f('pointermove', b.x + 40, b.y + 30); f('pointerup', b.x + 40, b.y + 30); }, [N, qk]);
  await op.waitForTimeout(100); const o1 = await opos(); gen = 47; extra = true; await op.reload(); await op.waitForTimeout(600); const o2 = await opos();
  ok(o2['goal:g-new'] && Object.keys(o1).every(k => o1[k] === o2[k]), 'next generation: known objects stay, the new one is placed', [o1[qk], o2[qk]]);
  ok(o.errs.length === 0, 'zero page errors (graph, own source)', o.errs); await o.ctx.close();
}

// Links under labels, halos and each other: 39 made-up links on the demo goals, every one opened with a real click (tap on the phone).
async function linkHitFlow(browser, w, h) {
  console.log(`\n== graph canvas: links under labels @ ${w}x${h}`);
  const D = JSON.parse(fs.readFileSync(path.join(REPO, 'demo-snapshot.json'), 'utf8')), phone = w < 1024, all = () => [...D.decisions, ...D.queue.items, ...D.overview.recent_activity].filter(x => x.subject_ref), goals = D.goals.slice(0, 6).map(g => g.id);
  for (let i = 0; all().length < 39; i++) { const ref = goals[[0, 0, 1, 0, 2, 1, 3][i % 7]]; if (i % 2) D.decisions.push({ ...D.decisions[0], id: 'hit-d-' + i, display_title: 'A decision with a fairly long title ' + i, subject_ref: ref }); else D.queue.items.push({ ...D.queue.items[0], queue_id: 'hit-q-' + i, display_title: 'A queue item with a fairly long title ' + i, subject_ref: ref }); }
  const M = all().length;
  const r = await open(browser, w, h, '', { view: 'graph', locale: 'en-US', touch: phone, route: p => p.route('**/demo-snapshot.json', q => q.fulfill({ contentType: 'application/json', body: JSON.stringify(D) })) }), p = r.page;
  const press = (x, y) => phone ? p.touchscreen.tap(x, y) : p.mouse.click(x, y), hash = () => p.evaluate(() => decodeURIComponent(location.hash).replace('#/graph', '').slice(1)), N = '#gBody .nodes>.gn';
  let zoom = 0;
  const back = async () => { if (await hash()) { await p.keyboard.press('Escape'); await p.locator('#detail').waitFor({ state: 'hidden' }); } await p.evaluate(z => { const g = k => document.querySelector(`[data-gv="${k}"]`); g('fit').click(); for (let i = 0; i < z; i++) g('in').click(); }, zoom); await p.waitForTimeout(30); }; // opening moves the view: frame it again
  // points of every link where the pointer finds that link, the roomiest first; "lab": points that lie on a shown label
  const scan = only => p.evaluate(only => {
    const box = e => e.getBoundingClientRect(), st = box(document.querySelector('.g-stage')), bd = [...document.querySelectorAll('#gBody .nodes .bd')].map(box), lb = [...document.querySelectorAll('#gBody .lb:not(.hid) text')].map(box);
    // links drawn within half a pixel of a point: no pointer can tell them apart there
    const H = [...document.querySelectorAll('#gBody path.hit')].map(e => [e.dataset.obj, ...[0, e.getTotalLength()].map(l => e.getPointAtLength(l).matrixTransform(e.getScreenCTM()))]);
    const same = m => H.filter(([, a, b]) => { const dx = b.x - a.x, dy = b.y - a.y, u = Math.max(0, Math.min(1, ((m.x - a.x) * dx + (m.y - a.y) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(a.x + u * dx - m.x, a.y + u * dy - m.y) < .5; }).map(x => x[0]);
    return [...document.querySelectorAll('#gBody path.hit')].filter(e => !only || e.dataset.obj === only).map(e => { const L = e.getTotalLength(), pts = []; let lab = null, under = 0;
      // not right at the limit of one pixel: the drawn lines are rounded, so there it can go either way
      for (let i = 1; i < 40; i++) { const m = e.getPointAtLength(L * i / 40).matrixTransform(e.getScreenCTM()), rim = Math.min(...bd.map(b => Math.hypot(b.x + b.width / 2 - m.x, b.y + b.height / 2 - m.y) - b.width / 2)), on = lb.some(b => m.x > b.left + 1 && m.x < b.right - 1 && m.y > b.top + 1 && m.y < b.bottom - 1);
        if (on && rim > 4 && m.x > st.left && m.x < st.right && m.y > st.top && m.y < st.bottom && [.9, 1.1].every(v => window.__linkOf(m.x, m.y, v, false) === e)) { // by the lines alone: a label on top must not hide a fault
          under++; if (!lab || rim > lab[2]) lab = [m.x, m.y, rim, same(m)]; } if ([.9, 1.1].every(v => window.__linkOf(m.x, m.y, v) === e)) pts.push([m.x, m.y, rim]); }
      return { k: e.dataset.obj, at: pts.sort((a, b) => b[2] - a[2])[0], lab }; }); }, only);
  let L = await scan(); const can = L.filter(x => x.at).length; ok(L.length === M && can === M, `every link can be reached with the pointer (${can}/${M})`, [L.length, L.filter(x => !x.at).map(x => x.k)]);
  const open1 = async pick => { const bad = []; let n = 0; for (const k of L.map(x => x.k)) { const x = (await scan(k)).find(y => y.k === k), q = pick(x); if (!q) continue; n++; await press(q[0], q[1]); await p.waitForTimeout(30); const s = await hash(); if (s !== k && !(q[3] || []).includes(s)) bad.push([k, s]); await back(); } return [n, bad]; };
  let [n, bad] = await open1(x => x.at); ok(n === M && bad.length === 0, `a ${phone ? 'tap' : 'click'} on each link opens that link (${n - bad.length}/${M})`, bad);
  // a phone shows few labels at first: zoom in until one lies on a link
  while (zoom < 8 && !(await scan()).some(x => x.lab)) { zoom++; await back(); }
  [n, bad] = await open1(x => x.lab); ok(n > 0 && bad.length === 0, `also where a label lies on it (${n} links)`, [n, bad]); console.log('  links pressed through a label: ' + n + ', zoom steps: ' + zoom); zoom = 0; await back();
  // labels and nodes keep their own use
  const spot = () => p.evaluate(() => { for (const u of document.querySelectorAll('#gBody .un[data-obj]')) { const b = u.querySelector('.lh').getBoundingClientRect(); for (let i = 1; i < 12; i++) { const x = b.left + b.width * i / 12, y = b.top + b.height / 2, e = b.width && document.elementFromPoint(x, y); if (e && e.matches('.lh') && e.parentNode === u) return { k: u.dataset.obj, x, y }; } } return null; });
  let s = await spot(); while (!s && zoom < 8) { zoom++; await back(); s = await spot(); } // a phone may show no label at first
  if (!s) { ok(false, 'a label off the links is shown', zoom); await r.ctx.close(); return; } await press(s.x, s.y); await p.waitForTimeout(30); ok(await hash() === s.k, 'a label off the links still opens its object', [s, await hash()]); zoom = 0; await back();
  const mid = k => p.evaluate(k => { const b = [...document.querySelectorAll('#gBody .nodes>.gn')].find(e => e.dataset.n === k).querySelector('.bd').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }, k);
  bad = []; for (const k of await p.evaluate(s => [...document.querySelectorAll(s)].filter(e => e.dataset.obj).map(e => e.dataset.n), N)) { const c = await mid(k); await press(c[0], c[1]); await p.waitForTimeout(20); if (await hash() !== k) bad.push([k, await hash()]); await back(); }
  ok(bad.length === 0, 'the middle of every node opens the node', bad);
  if (!phone) {
    s = await spot(); await p.mouse.move(s.x, s.y); ok(await p.locator(N + '.at').getAttribute('data-n') === s.k, 'pointing at a label lights up its node');
    const a = await mid(s.k); await p.mouse.down(); await p.mouse.move(s.x + 30, s.y + 20, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(60); const b = await mid(s.k);
    ok(Math.hypot(b[0] - a[0] - 30, b[1] - a[1] - 20) < 2 && await hash() === '', 'a label still drags its node', [a, b]);
    // mouse moves come in whole pixels: hover and click the same one, and compare what is named with what opens
    const hoverAll = async () => { bad = []; let seen = 0; for (const k of L.map(x => x.k)) { const a = (await scan(k)).find(y => y.k === k).at; if (!a) continue; const x = Math.round(a[0]), y = Math.round(a[1]); await p.mouse.move(x, y);
      const q = await p.evaluate(() => { const e = [...document.querySelectorAll('#gBody .hit.nb')]; return [e.map(x => x.dataset.obj).join(), e.length === 1 && e[0].dataset.tip === document.getElementById('tip').textContent]; }); await press(x, y); await p.waitForTimeout(30); const o = await hash(); if (o !== q[0] || !q[1]) bad.push([k, q, o]); seen++; await back(); }
      return seen; };
    let seen = await hoverAll(); ok(seen > 0 && bad.length === 0, `with the node moved, highlight and tooltip name the link a click would open (${seen} links)`, bad.slice(0, 3));
    // a moved node can cover a link, and the links within reach were counted in the first layout: go back to it
    await p.evaluate(() => document.querySelector('[data-gv="reset"]').click()); await p.waitForTimeout(60); await back();
    seen = await hoverAll(); ok(seen === can, `every link within reach is hovered (${seen}/${can})`, [seen, can]);
    ok(bad.length === 0, 'highlight and tooltip name the link a click would open', bad.slice(0, 3));
    const g = await p.evaluate(() => document.querySelector('#gBody .vp').getAttribute('transform')), e = (await scan())[0].at; await p.mouse.move(e[0], e[1]); await p.mouse.down(); await p.mouse.move(e[0] + 30, e[1] + 20, { steps: 4 }); await p.mouse.up(); await p.waitForTimeout(60);
    ok(await hash() === '' && await p.evaluate(() => document.querySelector('#gBody .vp').getAttribute('transform')) !== g, 'a drag that starts on a link pans and opens nothing');
    // a pointer can rest between pixels, a mouse event cannot say so: take places where the whole pixel would mean another link
    await back(); // the places are worked out in the framed view, which every press returns to
    const edge = await p.evaluate(() => {
      const H = [...document.querySelectorAll('#gBody path.hit')].map(e => { const [a, b] = [0, e.getTotalLength()].map(l => e.getPointAtLength(l).matrixTransform(e.getScreenCTM())); return { a, dx: b.x - a.x, dy: b.y - a.y, k: e.dataset.obj }; });
      const near = (x, y) => { let m = null, d = 1 / 0; for (const s of H) { const u = Math.max(0, Math.min(1, ((x - s.a.x) * s.dx + (y - s.a.y) * s.dy) / (s.dx * s.dx + s.dy * s.dy || 1))), q = Math.hypot(s.a.x + u * s.dx - x, s.a.y + u * s.dy - y); if (q < d) { d = q; m = s.k; } } return m; };
      const out = [], seen = {}; for (const s of H) for (let i = 10; i < 390; i++) for (const o of [-4.6, -3.3, -1.7, -.4, .6, 1.5, 2.4, 3.8]) { const x = s.a.x + s.dx * i / 400 + o, y = s.a.y + s.dy * i / 400 + o / 2; if (near(x, y) === near(Math.floor(x), Math.floor(y))) continue; const a = __linkOf(x, y)?.dataset.obj, b = a && __linkOf(Math.floor(x), Math.floor(y))?.dataset.obj, k = a + b; if (b && a !== b && (seen[k] = (seen[k] || 0) + 1) % 4 === 1 && seen[k] < 24) out.push([x, y]); }
      // and close to the rim of each node, where a node and its link meet
      for (const e of document.querySelectorAll('#gBody path.hit')) { const n = document.querySelector(`#gBody [data-n="${e.dataset.a}"] .bd`).getBoundingClientRect(), L = e.getTotalLength(); for (const far of [1.4, 3.3]) for (let i = 0; i < 400; i++) { const m = e.getPointAtLength(L * i / 400).matrixTransform(e.getScreenCTM()); if (Math.hypot(m.x - n.x - n.width / 2, m.y - n.y - n.height / 2) - n.width / 2 > far) { if (__linkOf(m.x, m.y)) out.push([m.x, m.y]); break; } } }
      const n = out.length, part = i => Math.floor(i * 100 / n); return n <= 100 ? out : out.filter((_, i) => !i || part(i) !== part(i - 1)); }); // 100 of them, spread evenly, keep this short
    const vp = () => p.evaluate(() => document.querySelector('#gBody .vp').getAttribute('transform')), v0 = await vp();
    let links = 0; bad = []; for (const [x, y] of edge) { await p.mouse.move(2, 2); await p.mouse.move(x, y); const q = await p.evaluate(() => { const e = [...document.querySelectorAll('#gBody .hit.nb')]; return [e.map(x => x.dataset.obj).join(), e.length === 1 && !document.getElementById('tip').hidden && e[0].dataset.tip === document.getElementById('tip').textContent, !document.querySelector('#gBody .gn.at')]; }); if (q[2]) links++; await press(x, y); await p.waitForTimeout(30); const o = await hash(); if (o !== q[0] || !q[1]) bad.push([x, y, q, o]); await back(); if (await vp() !== v0) { bad.push([x, y, 'view moved', v0, await vp()]); break; } } await p.mouse.move(2, 2);
    ok(links >= 60 && links === edge.length && bad.length === 0, `the same between pixels, where lines nearly meet and beside nodes (${edge.length} places)`, [links, edge.length, bad.length, bad.slice(0, 3)]);
    // the pointer rests while the wheel zooms about it: every distance grows or shrinks by one factor, so at some places the pixel then means another link
    const rest = await p.evaluate(() => {
      const H = [...document.querySelectorAll('#gBody path.hit')].map(e => { const [a, b] = [0, e.getTotalLength()].map(l => e.getPointAtLength(l).matrixTransform(e.getScreenCTM())); return { a, dx: b.x - a.x, dy: b.y - a.y, l: Math.hypot(b.x - a.x, b.y - a.y), k: e.dataset.obj }; }), out = [], seen = {};
      const means = (x, y, f) => { const c = H.map(s => { const u = Math.max(0, Math.min(1, ((x - s.a.x) * s.dx + (y - s.a.y) * s.dy) / (s.l * s.l || 1))); return [Math.hypot(s.a.x + u * s.dx - x, s.a.y + u * s.dy - y) * f, s.l, s.k]; }), m = Math.min(...c.map(v => v[0])); return c.filter(v => v[0] <= m + 1).sort((v, w) => v[1] - w[1])[0][2]; };
      for (const s of H) for (let i = 10; i < 190; i++) for (const o of [-4, -2, -1, 0, 1, 2, 4]) { const x = Math.round(s.a.x + s.dx * i / 200 + o), y = Math.round(s.a.y + s.dy * i / 200 + o / 2), was = means(x, y, 1); for (const d of [-100, 100]) { const then = means(x, y, Math.exp(-d * .0018)), k = was + then + d; if (was !== then && __linkOf(x, y)?.dataset.obj === was && (seen[k] = (seen[k] || 0) + 1) % 2 === 1 && seen[k] < 6) out.push([x, y, d]); } }
      const step = Math.ceil(out.length / 30); return out.filter((_, i) => i % step === 0); });
    let moved = 0; bad = []; for (const [x, y, d] of rest) { await p.mouse.move(2, 2); await p.mouse.move(x, y); const seen = () => p.evaluate(() => { const n = document.querySelector('#gBody .gn.at'), e = n ? [n] : [...document.querySelectorAll('#gBody .hit.nb')], tip = document.getElementById('tip'); return [e.map(x => x.dataset.obj).join(), e.length === 1 && (e[0].dataset.tip || '') === (tip.hidden ? '' : tip.textContent)]; }), a = await seen(), v = await vp(); await p.mouse.wheel(0, d); await p.waitForFunction(v => document.querySelector('#gBody .vp').getAttribute('transform') !== v, v); await p.waitForTimeout(40);
      const q = await seen(); if (q[0] !== a[0]) moved++; await p.mouse.down(); await p.mouse.up(); await p.waitForTimeout(30); const o = await hash(); if (o !== q[0] || !q[1]) bad.push([x, y, d, a, q, o]); await back(); } await p.mouse.move(2, 2);
    ok(rest.length >= 5 && moved >= 5 && bad.length === 0, `the same after a zoom under a resting pointer (${rest.length} places, ${moved} then mean another link)`, [rest.length, moved, bad.length, bad.slice(0, 3)]);
    // a tooltip that belongs to the keyboard focus stays when the view changes under the resting pointer
    bad = []; for (const at of edge.filter((_, i) => i % Math.ceil(edge.length / 12) === 0)) { await back(); await p.mouse.move(2, 2); const [f, t] = await p.evaluate(a => { const u = __linkOf(a[0], a[1]), e = [...document.querySelectorAll('#gBody path.hit')].find(e => e !== u); return [e.dataset.obj, e.dataset.tip]; }, at); await p.mouse.move(at[0], at[1]); await p.keyboard.press('Shift'); await p.evaluate(f => [...document.querySelectorAll('#gBody path.hit')].find(e => e.dataset.obj === f).focus(), f);
      const v = await vp(); await p.evaluate(() => document.querySelector('[data-gv="in"]').click()); await p.waitForTimeout(80); const now = await p.evaluate(() => [document.getElementById('tip').textContent, document.getElementById('tip').hidden]); if (await vp() === v || now[0] !== t || now[1]) bad.push([at, f, now]); await p.evaluate(() => document.activeElement.blur()); }
    ok(bad.length === 0, 'a zoom keeps the tooltip of the focused link', [bad.length, bad.slice(0, 2)]);
    // but focus on a control does not hold the tooltip of a link: Enter on "+" zooms, and tooltip and highlight then name the same object
    for (const own of [false, true]) { bad = []; let lit = 0; for (const at of edge.filter((_, i) => i % Math.ceil(edge.length / 12) === 0)) {
      await back(); await p.mouse.move(2, 2); await p.evaluate(() => document.querySelector('[data-gv="in"]').focus()); await p.keyboard.press('Shift+Tab'); await p.keyboard.press('Tab'); const plus = await p.evaluate(own => { const e = document.activeElement; if (own) { e.dataset.tip = 'Zoom in'; e.blur(); e.focus(); } return e.dataset.gv === 'in' && e.matches(':focus-visible') && (!own || document.getElementById('tip').textContent === 'Zoom in'); }, own);
      await p.mouse.move(at[0], at[1]); const v = await vp(); await p.keyboard.press('Enter'); await p.waitForTimeout(80); const q = await p.evaluate(() => { const n = document.querySelector('#gBody .gn.at'), e = n ? [n] : [...document.querySelectorAll('#gBody .hit.nb')], tip = document.getElementById('tip'); return [e.length, tip.hidden ? null : tip.textContent, e.length ? (e[0].dataset.tip || e[0].querySelector('[data-tip]')?.dataset.tip || null) : null]; });
      if (q[0]) lit++; if (!plus || await vp() === v || q[1] !== q[2]) bad.push([at, plus, q]); await p.evaluate(() => { document.activeElement.blur(); document.querySelector('[data-gv="in"]').removeAttribute('data-tip'); }); }
      ok(lit >= 5 && bad.length === 0, `Enter on "+"${own ? ' (with a tooltip of its own)' : ''}: tooltip and highlight name the same object (${lit} places)`, [lit, bad.length, bad.slice(0, 3)]); }
    const far = edge[edge.length >> 1]; await back(); await p.keyboard.press('Shift'); await p.evaluate(() => document.querySelector('#gBody path.hit').focus()); await p.mouse.move(2, 2); await p.mouse.move(far[0], far[1]); ok(await p.evaluate(a => document.getElementById('tip').textContent === __linkOf(a[0], a[1]).dataset.tip, far), 'moving the mouse takes the tooltip over from the keyboard'); await p.evaluate(() => document.activeElement.blur()); await back(); await p.mouse.move(2, 2);
  }
  await p.screenshot({ path: path.join(SHOTS, `graph-links-${w}.png`) });
  // two links of one goal on one line: the shorter opens over its whole strip, the longer beyond it, whatever their order in the data and the direction of the line
  const q0 = D.queue.items[0], item = k => ({ ...q0, queue_id: 'line-' + k, display_title: k, subject_ref: 'line-goal' }); D.goals = [{ id: 'line-goal', display_title: 'Line goal' }]; D.decisions = []; D.overview.recent_activity = [];
  const spots = () => p.evaluate(() => Object.fromEntries([...document.querySelectorAll('#gBody .nodes>.gn')].map(e => { const b = e.querySelector('.bd').getBoundingClientRect(); return [e.dataset.n.split(':')[1], [b.x + b.width / 2, b.y + b.height / 2]]; }))), links = () => p.evaluate(() => [...document.querySelectorAll('#gBody path.hit')].map(e => e.dataset.obj));
  const strip = async (a, b, want) => { const L = Math.hypot(b[0] - a[0], b[1] - a[1]), nx = (a[1] - b[1]) / L, ny = (b[0] - a[0]) / L, bad = []; for (const o of [0, 1, -3, 3, -6, 6]) { const at = [(a[0] + b[0]) / 2 + nx * o, (a[1] + b[1]) / 2 + ny * o]; await press(at[0], at[1]); await p.waitForTimeout(30); const g = await hash(); if (g !== 'link:queue:line-' + want) bad.push([want, o, g]); await back(); } return bad; };
  for (const order of [['near', 'far'], ['far', 'near']]) for (const deg of [0, 30, 90]) {
    D.queue.items = order.map(item); const ray = l => [l * Math.cos(deg * Math.PI / 180), l * Math.sin(deg * Math.PI / 180), false], pos = { 'goal:line-goal': ray(0), 'queue:line-near': ray(110), 'queue:line-far': ray(220) };
    await p.evaluate(([seq, pos]) => localStorage.setItem('helm.graph.v1', JSON.stringify({ v: 1, maps: [{ id: 'demo#' + seq, src: 'demo', at: Date.now(), zone: null, pos }] })), [D.generation_seq, pos]);
    await p.reload(); await p.locator(N).first().waitFor(); await p.waitForTimeout(100); await back(); const c = await spots(), name = `${deg} degrees, ${order[0]} first`, was = await links();
    bad = [...await strip(c['line-goal'], c['line-near'], 'near'), ...await strip(c['line-near'], c['line-far'], 'far')]; ok(bad.length === 0, `two links on one line (${name}): each opens over its whole strip`, bad);
    ok(JSON.stringify(was) === JSON.stringify(order.map(k => 'link:queue:line-' + k)), `two links on one line (${name}): Tab order is that of the data`, was);
    if (phone || deg) continue;
    await p.mouse.move(c['line-near'][0], c['line-near'][1]); await p.mouse.down(); await p.mouse.move(c['line-far'][0] + 70, c['line-far'][1], { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(60); await back(); const d = await spots();
    bad = [...await strip(d['line-goal'], d['line-far'], 'far'), ...await strip(d['line-far'], d['line-near'], 'near')]; ok(d['line-near'][0] > d['line-far'][0] && bad.length === 0 && JSON.stringify(await links()) === JSON.stringify(was), `two links on one line (${name}): also after a drag swaps them, Tab order kept`, [d, bad, await links()]);
  }
  // links of two goals that run over one line from opposite sides: each answers on the side of its own object, so neither hides the other
  D.goals = [{ id: 'line-goal', display_title: 'Line goal' }, { id: 'line-goal2', display_title: 'Second goal' }]; D.queue.items = [item('far'), { ...item('near'), subject_ref: 'line-goal2' }];
  await p.evaluate(seq => localStorage.setItem('helm.graph.v1', JSON.stringify({ v: 1, maps: [{ id: 'demo#' + seq, src: 'demo', at: Date.now(), zone: null, pos: { 'goal:line-goal': [0, 0, false], 'queue:line-near': [110, 0, false], 'queue:line-far': [330, 0, false], 'goal:line-goal2': [430, 0, false] } }] })), D.generation_seq);
  await p.reload(); await p.locator(N).first().waitFor(); await p.waitForTimeout(100); await back(); { const c = await spots(), a = c['line-near'], z = c['line-far'], m = [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2]; bad = [...await strip(a, m, 'near'), ...await strip(m, z, 'far')]; ok(bad.length === 0, 'links of two goals on one line: each opens on the side of its own object', bad); }
  D.goals = D.goals.slice(0, 1); D.queue.items = ['near', 'far'].map(item);
  // nearly one line: the near item .9 px off it on the screen, pressed near its own end, where the lines are furthest apart
  for (const side of [1, -1]) {
    let c; for (const off of [0, 1]) { if (off) { const k = Math.hypot(c['line-near'][0] - c['line-goal'][0], c['line-near'][1] - c['line-goal'][1]) / 110; c.off = side * .9 / k; }
      await p.evaluate(([seq, d]) => localStorage.setItem('helm.graph.v1', JSON.stringify({ v: 1, maps: [{ id: 'demo#' + seq, src: 'demo', at: Date.now(), zone: null, pos: { 'goal:line-goal': [0, 0, false], 'queue:line-near': [110, d, false], 'queue:line-far': [220, 0, false] } }] })), [D.generation_seq, c ? c.off : 0]);
      await p.reload(); await p.locator(N).first().waitFor(); await p.waitForTimeout(100); await back(); c = await spots(); }
    const g = c['line-goal'], n = c['line-near'], gap = Math.abs(n[1] - g[1]); bad = [];
    for (const u of [.4, .5, .6, .7]) for (const o of [-3, -1, 0, 1, 3]) { await press(g[0] + (n[0] - g[0]) * u, g[1] + o); await p.waitForTimeout(30); const h = await hash(); if (h !== 'link:queue:line-near') bad.push([u, o, h]); await back(); }
    ok(gap > .7 && gap < 1 && bad.length === 0, `two links ${gap.toFixed(2)} px apart, ${side > 0 ? 'below' : 'above'}: the near one opens on both sides of the line (${20 - bad.length}/20)`, [gap, bad]);
  }
  ok(r.errs.length === 0 && (await p.evaluate(() => window.__cspv)).length === 0, 'zero page errors and CSP violations (links)', r.errs); await r.ctx.close();
}
// Focus on a link survives new data and Back, and Tab goes through the links in the order of the data.
async function linkFocusFlow(browser, w, h) {
  console.log(`\n== focus on a link @ ${w}x${h}`);
  const F = JSON.parse(fs.readFileSync(path.join(REPO, 'demo-snapshot.json'), 'utf8')); let gen = 1;
  const r = await open(browser, w, h, 'snapshot.queue.json', { view: 'graph', locale: 'en-US', route: p => p.route(FIX + '/**', q => { const d = JSON.parse(JSON.stringify(F)); d.generation_seq = 200 + gen; d.generated_at = new Date().toISOString(); d.goals[0].display_title += ' ' + gen; return q.fulfill({ contentType: 'application/json', body: JSON.stringify(d) }); }) }), p = r.page;
  const keys = () => p.evaluate(() => [...document.querySelectorAll('#gBody path.hit')].map(e => e.dataset.obj)), now = () => p.evaluate(() => document.activeElement.dataset.obj || document.activeElement.tagName), focus = k => p.evaluate(k => [...document.querySelectorAll('#gBody path.hit')].find(e => e.dataset.obj === k).focus(), k);
  const ks = await keys(), want = [...F.decisions.map(x => 'link:decision:' + x.id), ...F.queue.items.map(x => 'link:queue:' + x.queue_id), ...actKeys(F.overview.recent_activity, false).map(k => 'link:' + k)].filter(k => ks.includes(k));
  ok(ks.length > 9 && JSON.stringify(ks) === JSON.stringify(want), 'links come in the order of the data', ks);
  const lost = []; for (const [i, k] of ks.entries()) { await focus(k); gen++; await p.evaluate(() => document.getElementById('refreshSnapshot').click()); await p.waitForFunction(([t, g]) => [...document.querySelectorAll('#gBody .gn.goal')].some(e => (e.getAttribute('aria-label') || '').includes(t + ' ' + g)), [F.goals[0].display_title, gen], { timeout: 3000 }); await p.waitForTimeout(40); const a = await now(); if (a !== k) { lost.push([k, a]); continue; } if (ks[i + 1]) { await p.keyboard.press('Tab'); const b = await now(); if (b !== ks[i + 1]) lost.push([k, 'Tab', b]); } }
  ok(!lost.length, `new data keeps the focus on each link, and Tab goes on to the next (${ks.length - lost.length}/${ks.length})`, lost.slice(0, 4));
  if (w >= 1024) { await p.evaluate(k => { location.hash = '#/graph/' + k; }, 'goal:' + F.goals[0].id); await p.locator('#dTitle').waitFor(); await focus(ks[2]); await p.goBack(); await p.locator('#detail').waitFor({ state: 'hidden' }); await p.waitForTimeout(80); ok(await now() === ks[2], 'Back keeps it too', await now()); }
  ok(r.errs.length === 0, 'zero page errors (link focus)', r.errs); await r.ctx.close();
}

// New data while a control has the focus: each kind of control gets it back, and the search opened from one returns to it.
async function focusKeys(p, w, { fresh, nav, key, long, set, wide }) {
  const is = sel => p.evaluate(s => { const a = document.activeElement; return a.matches(s) && a.isConnected; }, sel), at = () => p.evaluate(() => document.activeElement.outerHTML.slice(0, 120)), esc = s => s.replace(/["\\]/g, '\\$&');
  const shut = async () => { if (await p.locator('#detail').isVisible()) { await p.keyboard.press('Escape'); await p.locator('#detail').waitFor({ state: 'hidden' }); } };
  // every control of every view has a key, so none of them can lose the focus unseen; the lines drawn in a detail are no controls of their own
  const bare = {}, scan = async n => { for (const x of await p.evaluate(() => [...document.querySelectorAll('#opsBody,#obBody,#actionsHost,#ontoBody,#detailBody')].filter(e => e.getClientRects().length).flatMap(c => [...c.querySelectorAll('button,a[href],input,select,textarea,h1[tabindex]')].filter(e => e.getClientRects().length && !e.hasAttribute('data-fk')).map(e => c.id + ' ' + e.outerHTML.slice(0, 90))))) bare[n] = x; };
  for (const v of ['v-objects', 'v-actions', 'v-onto', 'v-ops']) { await nav(v); await p.waitForTimeout(60); await scan(v); }
  const detail = async k => { await shut(); await p.evaluate(k => { location.hash = '#/ops/' + encodeURIComponent(k); }, k); await p.locator('#dTitle').waitFor(); };
  const kinds = await p.evaluate(() => { const o = {}; document.querySelectorAll('#opsBody [data-obj]').forEach(e => { o[e.dataset.obj.split(':')[0]] = e.dataset.obj; }); return o; }); for (const k of Object.values(kinds)) { await detail(k); await scan(k); }
  ok(Object.keys(kinds).length >= 6 && !Object.keys(bare).length, `every control of the views and of a detail (${Object.keys(kinds).join(', ')}) can be found again after new data`, bare); await shut(); await nav('v-ops');
  // the redraw really happens in each case: a new number in the heading of the page or the detail
  const keep = async (sel, name, { text = long + 'K' + Math.random(), want = sel, body } = {}) => { const el = p.locator(sel).first(); if (!await el.count()) return ok(false, `new data, focus on ${name}: not there`); const h = await el.elementHandle(); await h.evaluate(e => e.focus({ preventScroll: true })); const had = await is(sel);
    await fresh(text); const redrawn = !await h.evaluate(e => e.isConnected); ok(had && redrawn && await is(body ? 'body' : want), `new data, focus on ${name}: ${body ? 'the control is gone, nothing else takes it' : want === sel ? 'it stays there' : 'the one beside it takes it'}`, [had, redrawn, await at()]); };
  // the controls are found by what they show and open, not by their keys
  const drill = async s => `#opsBody ${s}[data-drill="${esc(await p.evaluate(s => document.querySelector('#opsBody ' + s).dataset.drill, s))}"]`, bar = '.hb button:not([disabled])';
  await keep(await drill('.lg button'), 'a chart legend'); const sec = (await drill('.lg button:nth-child(2)')).replace(':nth-child(2)', ''); set(d => d.queue.items.forEach(x => { if (x.state === 'pending') { x.state = 'approved'; x.decided_at = d.generated_at; } })); await keep(sec, 'the second entry of a chart legend, the first one goes'); ok(await p.locator('#opsBody .lg button').first().evaluate(e => e === document.activeElement), 'it is the first entry now'); set(null); await fresh(long); await keep(await drill(bar), 'a chart bar'); await keep(await drill('.mx button'), 'a cell of the matrix');
  const marks = await p.evaluate(() => [...document.querySelectorAll('#opsBody .lane:not(.ax)')].map(l => [...l.querySelectorAll('.ev')].pop()).map(e => e && e.dataset.tip)); for (const [i, k] of marks.entries()) await keep(`#opsBody .lane:nth-child(${i + 1}) .ev[data-tip="${esc(k || 'none')}"]`, `a timeline mark, lane ${i + 1}`);
  const more3 = await p.evaluate(() => [...document.querySelectorAll('#opsBody .ops>.panel')].map((e, i) => e.querySelector('h2 [data-goto]') ? i + 1 : 0).filter(Boolean)); ok(marks.length === 4 && more3.length === 3, 'four lanes and three more "View all"', [marks.length, more3]); for (const n of more3) await keep(`#opsBody .ops>.panel:nth-child(${n}) h2 button`, `"View all" of panel ${n}`);
  // a newer activity moves the others in the list: the mark of the same event keeps the focus
  const act = await p.evaluate(() => { const e = [...document.querySelectorAll('#opsBody .ev[data-obj^="activity:"]')].pop(); return [e.dataset.tip, e.dataset.obj]; }); set(d => d.overview.recent_activity.unshift({ ...d.overview.recent_activity[0], display_title: 'A newer activity' }));
  await keep(`#opsBody .ev[data-tip="${esc(act[0])}"]`, 'the mark of an activity, a newer one came'); const now = await p.evaluate(() => [document.activeElement.dataset.tip, document.activeElement.dataset.obj]); ok(now[0] === act[0] && now[1] === act[1], 'it is the same event, though its place in the list moved', [act, now]);
  // the item was decided: its request mark stays in place. A bar that became empty passes the focus on. A mark that is gone cannot keep it.
  const open1 = await p.evaluate(() => [...document.querySelectorAll('#opsBody .ev.e-pending')].pop().dataset.obj); set(d => { const x = d.queue.items.find(x => 'queue:' + x.queue_id === open1); x.state = 'approved'; x.decided_at = d.generated_at; x.decided_by = 'test'; }); await keep(`#opsBody .lane:first-child .ev[data-obj="${esc(open1)}"]`, 'the request mark of an item that was decided meanwhile'); set(null); await fresh(long);
  const age = await drill(bar); set(d => d.queue.items.forEach(x => { if (x.state === 'pending') x.requested_at = new Date(Date.parse(d.generated_at) - 60000).toISOString(); })); await keep(age, 'a bar that becomes empty', { want: '#opsBody ' + bar }); set(null); await fresh(long);
  // three other bars have a value: the first of them gets the focus, not the last
  const ages = ms => d => { const g = Date.parse(d.generated_at), q = d.queue.items.filter(x => 'queue:' + x.queue_id !== key); d.queue.items = q.slice(0, ms.length); ms.forEach((m, i) => { const x = q[i]; x.state = 'pending'; x.decided_at = null; x.requested_at = new Date(g - m * 60000).toISOString(); }); };
  set(ages([300, 120, 45, 5])); await fresh(long); const four = await p.locator('#opsBody ' + bar).count(); set(ages([300, 300, 45, 5])); await keep(`#opsBody .hb button:nth-child(2)`, 'the second of four bars, which becomes empty', { want: '#opsBody .hb button:first-child' }); ok(four === 4 && await p.locator('#opsBody ' + bar).count() === 3, 'three bars are left to choose from', four); set(null); await fresh(long);
  const cell = await drill('.mx button'); set(d => { d.queue.items.forEach(x => { x.actor = 'someone else'; }); }); await keep(cell, 'a matrix cell whose row is gone', { body: true }); set(null); await fresh(long);
  // the detail scrolls in its own column, on a phone with the page; made long enough here to scroll in every case
  const scrollTo = y => p.evaluate(y => { const b = document.getElementById('detailBody'); b.style.minHeight = '3000px'; let e = b.parentElement; while (e && !(e.scrollHeight > e.clientHeight && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; e = e || document.scrollingElement; if (y !== undefined) e.scrollTop = y; return e.scrollTop; }, y);
  // the title of a detail has the focus after an opening by mouse or key
  for (const k of [key, kinds.goal, kinds.activity, 'meta:source', 'briefing:briefing', 'goal:not-there'].filter(Boolean)) { await detail(k); set(d => { d.briefing.title = 'Briefing ' + Math.random(); d.queue.items.forEach(x => { x.kind = 'kind ' + d.generation_seq; }); d.goals.forEach(g => { g.status_line = 'line ' + d.generation_seq; }); }); const h = await p.locator('#dTitle').elementHandle(); await h.evaluate(e => e.focus()); const top = await scrollTo(600);
    await fresh(long + Math.random()); const same = await h.evaluate(e => e.isConnected); ok(top === 600 && await is('#dTitle') && (k === 'goal:not-there' || !same) && await scrollTo() === top, `new data, focus on the title of the detail (${k.split(':')[0]}${k === 'goal:not-there' ? ', unknown' : ''}): it stays there, no scrolling`, [same, top, await at()]); }
  set(null); // the object of an open detail is gone: another title takes the place, and the focus; the title of a link keeps it
  await detail(key); await p.locator('#dTitle').evaluate(e => e.focus()); set(d => { d.queue.items = d.queue.items.filter(x => 'queue:' + x.queue_id !== key); }); await fresh(long + Math.random()); ok(await is('#dTitle') && await p.locator('#dTitle').textContent() === key, 'new data takes the object of the open detail away: the focus stays on the title', await at()); set(null); await fresh(long);
  const lk = await p.evaluate(() => document.querySelector('#gBody path.hit')?.dataset.obj) || 'none'; await detail(lk); await p.locator('#dTitle').evaluate(e => e.focus()); const was = await p.locator('#dTitle').elementHandle(); set(d => { for (const x of [...d.goals, ...d.decisions, ...d.queue.items]) x.display_title = 'Renamed ' + d.generation_seq; }); await fresh(long + Math.random()); ok(await is('#dTitle') && !await was.evaluate(e => e.isConnected) && /Renamed/.test(await p.locator('#dTitle').textContent()), 'new data, focus on the title of a link: it stays there', [lk, await at()]); set(null); await fresh(long);
  let two = null; for (const g of await p.evaluate(() => [...new Set([...document.querySelectorAll('#opsBody .row[data-obj^="goal:"]')].map(e => e.dataset.obj))])) { await detail(g); two = await p.evaluate(() => { const k = [...document.querySelectorAll('#detailBody button[data-fk]')].filter(e => e.getClientRects().length).map(e => e.dataset.fk); return k.find((x, i) => k.indexOf(x) !== i) || null; }); if (two) break; }
  let top2 = 0; const nth = () => p.evaluate(k => [...document.querySelectorAll('#detailBody button[data-fk]')].filter(e => e.dataset.fk === k).indexOf(document.activeElement), two); if (two) { await p.evaluate(k => [...document.querySelectorAll('#detailBody button[data-fk]')].filter(e => e.dataset.fk === k)[1].focus(), two); top2 = await scrollTo(2000); set(d => d.goals.forEach(g => { g.status_line = 'line ' + Math.random(); })); await fresh(long + Math.random()); set(null); } ok(two && await nth() === 1 && top2 > 600 && await scrollTo() === top2, 'new data, focus on the second button of one object in a detail: it stays on the second, no scrolling', [two, top2, await scrollTo(), await at()]);
  await p.evaluate(() => { document.getElementById('detailBody').style.minHeight = ''; }); await shut(); // no briefing at all: the card goes, nothing else takes its focus, and it can have it again later
  const bt = '#opsBody .brief .pad button'; set(d => { d.briefing = null; }); await keep(bt, 'the briefing title, no briefing any more', { body: true }); set(null); await fresh(long); ok(await p.locator(bt).count() === 1 && await is('body'), 'the briefing is back: nothing takes the focus by itself', await at());
  // the tooltip of the focused control: still there after new data, but not back again once a scroll has closed it
  const tip = () => p.evaluate(() => { const t = document.getElementById('tip'); return t.hidden ? '' : t.textContent; });
  for (const [s, n] of [['.kpi[data-tip]', 'a figure'], [bar, 'a chart bar'], ['.ev', 'a timeline mark'], ['.mx button', 'a cell of the matrix']]) { const el = p.locator('#opsBody ' + s).first(); await el.evaluate(e => e.scrollIntoView({ block: 'center' })); await p.waitForTimeout(40); await p.evaluate(() => document.activeElement.blur()); await el.evaluate(e => e.focus({ preventScroll: true })); const said = await tip();
    await fresh(long + Math.random()); const kept = await tip(), on1 = await is('#opsBody ' + s); await p.evaluate(() => { let e = document.activeElement; while (e && !(e.scrollHeight > e.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; (e || document.scrollingElement).scrollTop += (e || document.scrollingElement).scrollTop > 20 ? -15 : 15; }); await p.waitForTimeout(60); const closed = await tip(); await fresh(long + Math.random());
    ok(said && kept === said && on1 && closed === '' && await tip() === '' && await is('#opsBody ' + s), `tooltip of ${n}: new data keeps it; closed by scrolling, new data does not bring it back`, [said, kept, closed, await tip(), await at()]); }
  // a tooltip that stays says the new value
  await p.evaluate(() => document.activeElement.blur()); await p.locator('#opsBody ' + bar).first().evaluate(e => { e.scrollIntoView({ block: 'center' }); }); await p.waitForTimeout(40); await p.locator('#opsBody ' + bar).first().evaluate(e => e.focus({ preventScroll: true })); const was1 = await tip(); set(d => { const x = d.queue.items.filter(x => x.state === 'pending').sort((a, b) => a.requested_at < b.requested_at ? -1 : 1)[0]; d.queue.items.push({ ...x, queue_id: x.queue_id + '-b' }); }); await fresh(long + Math.random()); const is1 = await tip(); ok(was1 && is1 && is1 !== was1 && is1 === await p.evaluate(() => document.activeElement.dataset.tip), 'the tooltip of the focused bar says the new value', [was1, is1]); set(null); await fresh(long);
  // the search returns to the new copy of whatever it was opened from
  const search = async (sel, name, again) => { const el = p.locator(sel).first(); if (!await el.count()) return ok(false, `search from ${name}: not there`); await el.evaluate(e => e.focus({ preventScroll: true })); const who = () => p.evaluate(() => { const e = document.activeElement; return e === document.body ? '' : [e.tagName, e.id, e.dataset.obj, e.dataset.drill, e.dataset.d, (e.getAttribute('class') || '').split(' ')[0]].join(); }), k = await who(); await p.keyboard.press('Control+k'); await p.locator('#cmd-input').waitFor(); await p.keyboard.type('ab'); await (again || fresh)(long + Math.random()); const typed = await p.evaluate(() => [document.activeElement.id, document.activeElement.value].join()); await p.keyboard.press('Escape'); await p.locator('#cmd-palette').waitFor({ state: 'hidden' });
    ok(k && typed === 'cmd-input,ab' && await who() === k, `search opened from ${name}, then new data: typing goes on, Escape returns to it`, [k, typed, await at()]); };
  for (const [s, n] of [['#opsBody .row', 'a list row'], ['#opsBody .hb button:not([disabled])', 'a chart bar'], ['#opsBody .ev', 'a timeline mark'], ['#opsBody .mx button', 'a cell of the matrix']]) await search(s, n);
  await detail(key); await search('#dTitle', 'the title of a detail'); await search('#detailBody [data-d="graph"]', 'a button of a detail'); await shut();
  await nav('v-graph'); await p.locator('#gBody .gn[data-fk]').first().waitFor(); await search('#gBody .gn[data-fk]', 'a node of the graph', async () => { const old = await p.locator('#gBody .gn[data-fk]').first().elementHandle(); set(d => d.goals.forEach(g => { g.display_title = 'Goal ' + Math.random(); })); await p.evaluate(() => document.getElementById('refreshSnapshot').click()); await p.waitForFunction(o => !o.isConnected, old); await p.waitForTimeout(60); }); set(null); 
  // a button of the graph that becomes disabled must not hand the focus to a button that does something else
  await p.evaluate(k => { location.hash = '#/graph/' + encodeURIComponent(k); }, await p.evaluate(() => document.querySelector('#gBody .gn[data-obj^="goal:"]').dataset.obj)); await p.waitForTimeout(150); if (wide) { const ex = '#gBar [data-sa="ring"]:not([disabled])'; let n = 0; if (await p.locator(ex).count()) { await p.locator(ex).focus(); while (n < 9 && await is(ex)) { await p.keyboard.press('Enter'); await p.waitForTimeout(120); n++; } }
  ok(n > 0 && await p.locator('#gBar [data-sa="ring"][aria-disabled="true"]').count() === 1 && await is('#gBar [data-sa="ring"]'), 'the last "Expand a ring" disables the button: it keeps the focus, no other one takes it', [n, await at()]); }
  await shut(); await nav('v-ops');
}

// Focus after closing when the page changed meanwhile: new data takes a control of the object away, or the window takes "View all" away.
async function focusBackFlow(browser, w, h) {
  console.log(`\n== focus after closing @ ${w}x${h}`);
  const F = JSON.parse(fs.readFileSync(path.join(REPO, 'demo-snapshot.json'), 'utf8')), it = F.queue.items.find(x => x.state === 'pending' && x.requested_at), key = 'queue:' + it.queue_id; let gen = 1, gone = false; const long = 'A sentence of the briefing that goes on for a while. '.repeat(40); let sum = long, more = null;
  const r = await open(browser, w, h, 'snapshot.queue.json', { view: 'graph', locale: 'en-US', route: p => p.route(FIX + '/**', q => { const d = JSON.parse(JSON.stringify(F)); d.generation_seq = 200 + gen; d.generated_at = new Date().toISOString(); d.briefing.summary = sum; if (more) more(d); const g = gone && d.queue.items.find(x => x.queue_id === it.queue_id); if (g) g.requested_at = null; return q.fulfill({ contentType: 'application/json', body: JSON.stringify(d) }); }) }), p = r.page;
  const own = () => p.evaluate(k => [...document.querySelectorAll('#opsBody button[data-obj]')].filter(e => e.dataset.obj === k).length, key), row = p.locator(`#opsBody .row[data-obj="${key}"]`), at = () => p.evaluate(() => document.activeElement.outerHTML.slice(0, 120));
  await p.locator('#gBody .nodes>.gn').first().waitFor(); await nav(p, 'v-ops'); const before = await own(); // the graph was visited and now waits hidden, with a node of the same object
  await row.click(); await p.locator('#dTitle').waitFor(); gone = true; gen++; await p.evaluate(() => document.getElementById('refreshSnapshot').click());
  for (let i = 0; i < 60 && await own() === before; i++) await p.waitForTimeout(50); const after = await own();
  await p.keyboard.press('Escape'); await p.locator('#detail').waitFor({ state: 'hidden' });
  ok(before > 1 && after === before - 1 && await row.evaluate(e => e === document.activeElement), 'new data took the timeline mark of the object away: Escape still returns the focus to the row', [before, after, await at()]);
  if (w >= 1024) { const all = p.locator('.brief h2 button'), title = p.locator('.brief .pad button');
    await all.focus(); await p.keyboard.press('Control+k'); await p.locator('#cmd-input').waitFor(); await p.setViewportSize({ width: 1000, height: h }); await all.waitFor({ state: 'hidden' }); await p.keyboard.press('Escape'); await p.locator('#cmd-palette').waitFor({ state: 'hidden' });
    ok(await title.evaluate(e => e === document.activeElement), 'the search was opened from "View all" and the window narrowed: Escape returns the focus to the title', await at()); }
  // new data redraws the briefing card: the focus stays on the title or "View all", also for the search opened from it; when "View all" goes, the title takes over
  await p.setViewportSize({ width: w, height: h }); const B = { title: p.locator('.brief .pad button'), all: p.locator('.brief h2 button') }, wide = w >= 1024;
  const fresh = async s => { sum = s; gen++; const old = await p.evaluateHandle(() => document.querySelector('#opsBody .brief')); await p.evaluate(() => document.getElementById('refreshSnapshot').click()); await p.waitForFunction(o => !o.isConnected, old); await p.waitForTimeout(60); };
  for (const [what, from, text, to] of [['the title', 'title', long + 'New.', 'title'], ['the title, shorter text', 'title', 'Short.', 'title'], ['the title, no text', 'title', '', 'title'], ...(wide ? [['"View all", text still cut', 'all', long + 'Newer.', 'all'], ['"View all", text no longer cut', 'all', 'Short.', 'title'], ['"View all", no text', 'all', '', 'title']] : [])]) for (const search of [false, true]) {
    await fresh(long); if (wide) await B.all.waitFor(); await B[from].focus(); const start = await B[from].evaluate(e => e === document.activeElement);
    if (search) { await p.keyboard.press('Control+k'); await p.locator('#cmd-input').waitFor(); } await fresh(text); const kept = !search || await p.evaluate(() => document.activeElement.id === 'cmd-input');
    if (search) { await p.keyboard.press('Escape'); await p.locator('#cmd-palette').waitFor({ state: 'hidden' }); }
    ok(start && kept && await B[to].count() === 1 && await B[to].isVisible() && await B[to].evaluate(e => e === document.activeElement), `new data, focus on ${what}${search ? ', search open' : ''}: ${to === from ? 'it stays there' : 'the title takes it'}`, [start, kept, await at()]); }
  await fresh(long); const own2 = await p.evaluate(() => { const e = document.querySelector('#opsBody .row'); e.focus(); return e.dataset.obj; }); await fresh('Short.'); ok(await p.evaluate(k => document.activeElement.matches('.row') && document.activeElement.dataset.obj === k, own2), 'new data takes the focus from nothing else', await at());
  await focusKeys(p, w, { fresh, nav: v => nav(p, v), key, long, set: f => { more = f; }, wide });
  ok(r.errs.length === 0, 'zero page errors (focus after closing)', r.errs); await r.ctx.close();
}

// A crowded graph (85 objects or more, made from the demo data): all shapes of a view have one size, none lies on another and every link
// answers to the mouse, also in low windows; and a drag at a small scale leaves the same picture as drawing everything anew.
async function crowdFlow(browser, w, h) {
  console.log(`\n== crowded graph @ ${w}x${h}`);
  const A = JSON.parse(fs.readFileSync(path.join(REPO, 'demo-snapshot.json'), 'utf8')), B = JSON.parse(JSON.stringify(A)), phone = w < 1024, N = '#gBody .nodes>.gn'; B.queue.items = B.queue.items.slice(0, 5); B.overview.recent_activity = B.overview.recent_activity.slice(0, 4);
  const many = (n, name, to) => ({ ...B, decisions: Array.from({ length: n }, (_, i) => ({ ...B.decisions[0], id: 'x-' + i, display_title: name + ' ' + i, subject_ref: B.goals[to(i)].id })) }), G = B.goals.length, long = 'A considerably longer name for one object in the graph of links';
  let D = null; const r = await open(browser, w, h, '', { view: 'graph', locale: 'en-US', touch: phone, route: p => p.route('**/demo-snapshot.json', q => q.fulfill({ contentType: 'application/json', body: JSON.stringify(D || A) })) }), p = r.page;
  const look = () => p.evaluate(s => { const st = document.querySelector('.g-stage').getBoundingClientRect(), b = [...document.querySelectorAll(s)].map(e => { const r = e.querySelector('.bd').getBoundingClientRect(); return [e.dataset.n, r.x + r.width / 2, r.y + r.height / 2, Math.max(r.width, r.height) / 2, r.left < st.left || r.right > st.right || r.top < st.top || r.bottom > st.bottom]; }), near = [];
    // the drawn outlines themselves, corners included: no point of one lies in another
    const sh = [...document.querySelectorAll(s)].map(e => { const g = e.querySelector('.bd'), M = g.getScreenCTM(), L = g.getTotalLength(), r = g.getBoundingClientRect(), box = g.tagName === 'rect'; return { k: e.dataset.n, g, M, r, box, q: Array.from({ length: 120 }, (_, i) => g.getPointAtLength(L * i / 120).matrixTransform(M)) }; });
    const into = (a, c) => { const I = c.M.inverse(); return a.q.some(m => c.g.isPointInFill(m.matrixTransform(I))); };
    sh.forEach((a, i) => sh.slice(i + 1).forEach(c => { if (a.r.left < c.r.right && c.r.left < a.r.right && a.r.top < c.r.bottom && c.r.top < a.r.bottom && (a.box && c.box || into(a, c) || into(c, a))) near.push([a.k, c.k]); }));
    const deaf = [...document.querySelectorAll('#gBody path.hit')].filter(e => { const L = e.getTotalLength(), M = e.getScreenCTM(); for (let i = 1; i < 60; i++) { const m = e.getPointAtLength(L * ((i * 23) % 60) / 60).matrixTransform(M); for (const [x, y] of [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1], [4, 0], [0, 4], [-4, 0], [0, -4], [4, 4], [-4, -4], [4, -4], [-4, 4]]) /* the strip of a link is 14 px wide */ if (window.__linkOf(Math.round(m.x + x), Math.round(m.y + y)) === e) return false; } return true; }).map(e => e.dataset.obj);
    return { n: b.length, near, out: b.filter(x => x[4]).map(x => x[0]), deaf, sizes: [...new Set([...document.querySelectorAll(s + ' .sh')].map(e => e.getAttribute('transform')))] }; }, N);
  for (const [what, d] of [['the built-in data', null], ['80 on few goals, long names', many(80, long, i => Math.floor(G * Math.pow((i * .618) % 1, 3)))], ['80 on one goal, short names', many(80, 'Ab', () => 0)], ['80 goals without a link, short names', { ...A, goals: A.goals.concat(Array.from({ length: 80 }, (_, i) => ({ id: 'free-' + i, display_title: ['Ab', 'Plan', 'Q3'][i % 3] }))) }], ['60 more items, every other one without a link, short names', { ...A, queue: { ...A.queue, items: A.queue.items.concat(Array.from({ length: 60 }, (_, i) => ({ ...A.queue.items[0], queue_id: 'free-' + i, display_title: ['Ab', 'Plan', 'Q3'][i % 3], subject_ref: i % 2 ? null : A.goals[i % G].id }))) } }], ['the built-in data, its activities without a link, and 60 more items', { ...A, overview: { ...A.overview, recent_activity: A.overview.recent_activity.map(x => ({ ...x, subject_ref: null })) }, queue: { ...A.queue, items: A.queue.items.concat(Array.from({ length: 60 }, (_, i) => ({ ...A.queue.items[0], queue_id: 'half-' + i, display_title: ['Ab', 'Plan', 'Q3'][i % 3], subject_ref: i % 2 ? null : A.goals[i % G].id }))) } }]]) { D = d; for (const [x, y] of phone ? [[w, h]] : d ? [[1280, 640], [1280, 720], [1024, 768]] : [[1280, 720], [1366, 720], [1440, 700], [1024, 768], [1180, 680]]) { await p.setViewportSize({ width: x, height: y }); await p.reload(); await p.locator(N).first().waitFor(); await p.waitForTimeout(80); const v = await look();
    ok(v.n >= (d ? 85 : 20) && !v.near.length && !v.out.length && !v.deaf.length && v.sizes.length === 1, `${what}, ${x} x ${y}: one size, no node on another, all in frame, every link within reach`, v); } }
  // an arrangement stored by shell v45, which named an activity or an object without an id by its place in the list, is taken over whole
  D = { ...A, decisions: [{ ...A.decisions[0], id: null, display_title: 'No id' }, ...A.decisions] }; await p.evaluate(() => localStorage.removeItem('helm.graph.v1')); await p.reload(); await p.locator(N).first().waitFor(); const K0 = actKeys(A.overview.recent_activity, true), odd = await p.evaluate(s => [...document.querySelectorAll(s)].map(e => e.dataset.n).find(k => k.startsWith('decision:~')), N), old = k => k === odd ? 'decision:~0' : K0.includes(k) ? 'activity:activity-' + K0.indexOf(k) : k, OLD = Object.fromEntries([...K0, odd].map(k => [k, old(k)])), where = () => p.evaluate(s => Object.fromEntries([...document.querySelectorAll(s)].map(e => [e.dataset.n, e.getAttribute('transform')])), N);
  // the page writes its own entry (one drag), then the keys and places in it are turned into the old form
  await p.evaluate(s => { const g = document.querySelector(s), b = g.querySelector('.bd').getBoundingClientRect(), f = (t, x, y) => g.dispatchEvent(new PointerEvent(t, { bubbles: true, pointerId: 9, pointerType: 'mouse', button: 0, clientX: x, clientY: y })); f('pointerdown', b.x + 3, b.y + 3); f('pointermove', b.x + 40, b.y + 30); f('pointerup', b.x + 40, b.y + 30); }, N); await p.waitForTimeout(80);
  const was = await p.evaluate(OLD => { const d = JSON.parse(localStorage.getItem('helm.graph.v1')), o = {}, was = {}; for (const k in d.maps[0].pos) { const v = d.maps[0].pos[k], q = OLD[k]; if (q) { v[0] += 7; was[k] = v; } o[q || k] = v; } d.maps[0].pos = o; localStorage.setItem('helm.graph.v1', JSON.stringify(d)); return was; }, OLD);
  await p.reload(); await p.locator(N).first().waitFor(); const w1 = await where(), off = Object.keys(was).filter(k => { const m = (w1[k] || '').match(/-?[\d.]+/g); return !m || Math.abs(m[0] - was[k][0]) > .2 || Math.abs(m[1] - was[k][1]) > .2; }); ok(odd && Object.keys(was).length === K0.length + 1 && !off.length, 'activities and an object without an id of an arrangement stored by shell v45 keep their places', [K0.length, odd, off]); await p.evaluate(() => localStorage.removeItem('helm.graph.v1'));
  if (!phone) { // the dragged node comes next to another, then goes away again; each time the picture equals a full redraw (Columns and back)
    D = B; await p.setViewportSize({ width: 1280, height: 640 }); await p.reload(); await p.locator(N).first().waitFor(); for (let i = 0; i < 4; i++) await p.locator('[data-gv="out"]').click(); await p.waitForTimeout(80);
    const pic = () => p.evaluate(s => JSON.stringify([...document.querySelectorAll(s + ',' + s + ' .sh,' + s + ' .lb,#gBody .un,#gBody .un>*')].map(e => e.getAttribute('transform')).concat([...document.querySelectorAll('#gBody .ln,#gBody .hit,#gBody .wd')].map(e => e.getAttribute('d')))), N);
    const size = k => p.evaluate(([s, k]) => parseFloat([...document.querySelectorAll(s)].find(e => e.dataset.n === k).querySelector('.sh').getAttribute('transform').slice(6)), [N, k]), at = k => p.evaluate(([s, k]) => { const b = [...document.querySelectorAll(s)].find(e => e.dataset.n === k).querySelector('.bd').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }, [N, k]);
    const a = 'goal:' + B.goals[0].id, b = 'goal:' + B.goals[1].id, all = async () => { await p.locator('[data-gm="columns"]').click(); await p.locator('[data-gm="canvas"]').click(); await p.locator(N).first().waitFor(); await p.waitForTimeout(60); }, res = [], s0 = await size(b), to = await at(b);
    for (const [dx, dy] of [[3, 1], [90, -40]]) { const from = await at(a); await p.mouse.move(...from); await p.mouse.down(); await p.mouse.move(to[0] + dx, to[1] + dy, { steps: 6 }); await p.waitForTimeout(60); const mid = await size(b); await p.mouse.up(); await p.mouse.move(2, 2); await p.waitForTimeout(60); const one = await pic(); await all(); res.push([one === await pic(), mid]); }
    ok(res.every(x => x[0]) && res[0][1] < s0 && res[1][1] === s0, 'drag at a small scale: the neighbour gets smaller, then its size again, and nothing differs from a full redraw', [s0, res]); }
  ok(r.errs.length === 0, 'zero page errors (crowded graph)', r.errs); await r.ctx.close();
}

// What bounds the common size of the shapes: the smallest and the largest pair, with and without a link (see gvSize), and the rows of the grid of
// objects without a link. The expected sizes are worked out here from every pair that is drawn, not taken from the app.
async function limitFlow(browser, w, h) {
  console.log(`\n== limits of the common size @ ${w}x${h}`);
  const A = JSON.parse(fs.readFileSync(path.join(REPO, 'demo-snapshot.json'), 'utf8')), N = '#gBody .nodes>.gn', loose = x => ({ ...x, subject_ref: null }), times = (n, f) => Array.from({ length: n }, (_, i) => f(i)), nm = i => ['Ab', 'Plan', 'Q3'][i % 3];
  const ALONE = { ...A, briefing: null, goals: times(7, i => ({ id: 'g' + i, display_title: nm(i) })), decisions: times(7, i => loose({ ...A.decisions[0], id: 'd' + i, display_title: nm(i) })), queue: { ...A.queue, items: times(7, i => loose({ ...A.queue.items[0], queue_id: 'q' + i, display_title: nm(i) })) }, overview: { ...A.overview, recent_activity: times(7, i => loose({ ...A.overview.recent_activity[0], display_title: nm(i) + i })) } };
  let D = A; const r = await open(browser, w, h, '', { view: 'graph', locale: 'en-US', touch: w < 1024, route: p => p.route('**/demo-snapshot.json', q => q.fulfill({ contentType: 'application/json', body: JSON.stringify(D) })) }), p = r.page;
  // the drawn sizes at this scale, and the largest size that leaves 6 px for a link and 2 px between others: from all pairs, and from all but those with the smallest sum
  const look = () => p.evaluate(s => {
    const k = +/scale\(([\d.]+)\)/.exec(document.querySelector('#gBody .vp').getAttribute('transform'))[1], R = {};
    const sizes = [...document.querySelectorAll(s)].map(e => { const b = e.querySelector('.bd'), L = b.getTotalLength(), q = b.getBBox(); let far = b.tagName === 'rect' ? Math.hypot(q.width, q.height) / 2 : 0; /* square corners; the drawn ones are slightly round */ for (let i = 0; i < 400; i++) { const q = b.getPointAtLength(L * i / 400); far = Math.max(far, Math.hypot(q.x, q.y)); } R[e.dataset.n] = far; return +/scale\(([\d.]+)\)/.exec(e.querySelector('.sh').getAttribute('transform') || 'scale(1)')[1]; });
    const ks = Object.keys(R), tied = [...document.querySelectorAll('#gBody .ln[data-a]')].map(e => R[e.dataset.a] + R[e.dataset.z]), free = ks.flatMap((a, i) => ks.slice(i + 1).map(b => R[a] + R[b]));
    const most = (t, f) => Math.max(1, Math.min(k < .55 ? .55 / k : 1, ...t.map(x => (2.2 * x + 12 - 6 / k) / x), ...f.map(x => (1.7 * x + 12 - 2 / k) / x))), big = l => { const m = Math.min(...l); return l.filter(x => x > m + .1); };
    return { k, links: tied.length, lo: Math.min(...sizes), hi: Math.max(...sizes), want: most(tied, free), noTied: most(big(tied), free), noFree: most(tied, big(free)) }; }, N);
  const fresh = async d => { D = d; await p.evaluate(() => localStorage.removeItem('helm.graph.v1')); await p.reload(); await p.locator(N).first().waitFor(); await p.waitForTimeout(80); };
  const out = async () => { const l = [await look()]; for (let i = 0; i < 14; i++) { await p.locator('[data-gv="out"]').click(); await p.waitForTimeout(40); const v = await look(); if (v.k === l[l.length - 1].k) break; l.push(v); } return l; }, off = l => l.filter(v => Math.abs(v.lo - v.want) > .004 || Math.abs(v.hi - v.want) > .004);
  await fresh(A); const a = await out(); ok(a[0].links > 9 && a.some(v => v.noTied - v.want > .02) && !off(a).length, 'zoomed out step by step: every shape has the size that the smallest pair with a link allows, where that pair is the limit', off(a).length ? off(a) : a);
  await fresh(ALONE);
  // the grid: one line per row for shapes of every size, the largest of them 30 below the edge of the zone
  const g = await p.evaluate(s => { const at = e => e.getAttribute('transform').match(/-?[\d.]+/g).map(Number), rows = {}, c = {}; [...document.querySelectorAll(s)].forEach(e => { const [x, y] = at(e); (c[x] = c[x] || []).push(y); (rows[y] = rows[y] || new Set()).add(e.dataset.n.split(':')[0]); });
    const cols = Object.values(c).map(l => l.sort((a, b) => a - b)).sort((a, b) => b.length - a.length), z = document.querySelector('#gBody .zone rect'); return { rows: Object.keys(rows).length, most: cols[0].length, mixed: Object.values(rows).filter(s => s.size > 1).length, skew: cols.filter(l => l.some((y, i) => y !== cols[0][i])).length, top: Math.min(...cols.map(l => l[0])) - +z.getAttribute('y') }; }, N);
  ok(g.rows === g.most && g.most > 1 && g.mixed > 0 && !g.skew && Math.abs(g.top - 47) < .2, 'objects without a link: each row has one common line, whatever the sizes of its shapes', g);
  const b = await out(); ok(b[0].links === 0 && b.some(v => v.noFree - v.want > .02) && !off(b).length, 'no links at all, zoomed out: every shape has the size that the smallest pair allows, where that pair is the limit', off(b).length ? off(b) : b);
  ok(r.errs.length === 0, 'zero page errors (limits of the common size)', r.errs); await r.ctx.close();
  // Each limit by itself, at every scale. The largest pair with a link never decides what is drawn (the limit for pairs without one is tighter there), so only its value
  // can be checked: the page is served with its own functions in reach, without the upper bound of gvNk and with one kind of pair at a time.
  const html = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8'), put = [[/<meta http-equiv="Content-Security-Policy"[^>]*>/, ''], ['function gvNk(k){', 'function gvNk(k){if(window.__free)return Infinity;'], ['function gvSize(k){', 'window.__gv=gv;window.__gvSize=function(k){return gvSize(k)};\nfunction gvSize(k){']];
  ok(put.every(x => html.split(x[0]).length === 2), 'the functions of the size are where this test looks for them'); D = A;
  const t = await open(browser, w, h, '', { view: 'graph', locale: 'en-US', route: async p => { await p.route('**/demo-snapshot.json', q => q.fulfill({ contentType: 'application/json', body: JSON.stringify(D) })); await p.route(u => /\/(index\.html)?$/.test(u.pathname), q => q.fulfill({ contentType: 'text/html', body: put.reduce((s, x) => s.replace(x[0], () => x[1]), html) })); } });
  await t.page.locator(N).first().waitFor(); const bad = await t.page.evaluate(() => { const gv = window.__gv, by = gv.by, ks = Object.keys(by), all = gv.sums, res = { tied: [], free: [], ends: [] }, tied = gv.edges.map(e => by[e.a].c + by[e.z].c), free = ks.flatMap((a, i) => ks.slice(i + 1).map(b => by[a].c + by[b].c)); window.__free = true;
    for (const [name, sums, l, f, px] of [['tied', [all[0], []], tied, 2.2, 6], ['free', [[], all[1]], free, 1.7, 2]]) { gv.sums = sums; const lo = Math.min(...l), hi = Math.max(...l); let small = 0, large = 0; for (let k = .12; k <= 4; k += .02) { const v = l.map(x => (f * x + 12 - px / k) / x), want = Math.max(1, Math.min(...v)), at = x => Math.max(1, (f * x + 12 - px / k) / x); if (at(hi) - want > .01) small++; if (at(lo) - want > .01) large++; if (Math.abs(window.__gvSize(k) - want) > 1e-6) res[name].push([+k.toFixed(2), window.__gvSize(k), want]); } res.ends.push(small, large); }
    gv.sums = all; window.__free = false; return res; });
  ok(bad.ends.every(n => n > 1) && !bad.tied.length, 'pairs with a link: at every scale the limit is that of the tightest pair, the smallest or the largest', [bad.ends, bad.tied.slice(0, 4)]);
  ok(bad.ends.every(n => n > 1) && !bad.free.length, 'pairs without a link: the same', [bad.ends, bad.free.slice(0, 4)]);
  ok(t.errs.length === 0, 'zero page errors (limits by themselves)', t.errs); await t.ctx.close();
}

// An activity has no id: new ones move its place in the list. The open detail, its address and the focus stay with the same activity. Also the
// focus on buttons that new data or a press takes away, and the tooltip of a control that is gone.
async function sameThingFlow(browser, w, h) {
  console.log(`\n== the same thing after new data @ ${w}x${h}`);
  const F = JSON.parse(fs.readFileSync(path.join(REPO, 'demo-snapshot.json'), 'utf8')); let gen = 1, more = null;
  const r = await open(browser, w, h, 'snapshot.queue.json', { view: 'ops', locale: 'en-US', route: p => p.route(FIX + '/**', q => { const d = JSON.parse(JSON.stringify(F)); d.generation_seq = 300 + gen; d.generated_at = new Date().toISOString(); d.goals[0].display_title = 'Goal ' + gen; if (more) more(d); return q.fulfill({ contentType: 'application/json', body: JSON.stringify(d) }); }) }), p = r.page;
  const fresh = async f => { more = f; gen++; await p.evaluate(() => document.getElementById('refreshSnapshot').click()); await p.waitForFunction(g => document.getElementById('provBar') ? document.body.textContent.includes('#' + g) : true, 300 + gen); await p.waitForTimeout(150); };
  const foc = () => p.evaluate(() => document.activeElement.outerHTML.slice(0, 160)), title = () => p.locator('#dTitle').textContent(), A = F.overview.recent_activity, hash = () => p.evaluate(() => decodeURIComponent(location.hash));
  const newer = n => d => { for (let i = 0; i < n; i++) d.overview.recent_activity.unshift({ ...A[0], date: new Date(Date.now() + i * 1000).toISOString(), display_title: 'Newer activity ' + i }); };
  // the detail of an activity
  const key = await p.evaluate(() => { const e = [...document.querySelectorAll('#opsBody [data-obj^="activity:"]')][0]; return e.dataset.obj; }); await p.evaluate(k => { location.hash = '#/ops/' + encodeURIComponent(k); }, key); await p.locator('#dTitle').waitFor(); const t0 = await title(), h0 = await hash(); await p.locator('#dTitle').evaluate(e => e.focus());
  await fresh(newer(2)); ok(t0 && !/^activity:/.test(t0) && await title() === t0 && await hash() === h0 && await p.evaluate(() => document.activeElement.id === 'dTitle'), 'two newer activities: the open detail stays with its activity, address and focus too', [t0, await title()]);
  await p.reload(); await p.locator('#dTitle').waitFor(); await p.waitForTimeout(300); ok(await title() === t0, 'the address finds it after a reload', await title());
  await fresh(d => { newer(1)(d); d.overview.recent_activity = d.overview.recent_activity.filter(x => x.display_title !== t0); }); ok(/not in the current snapshot/.test(await p.locator('#detailBody').textContent()), 'when it has left the list the detail says so and shows no other one', await title());
  await p.keyboard.press('Escape'); await p.locator('#detail').waitFor({ state: 'hidden' });
  // two activities that are equal in everything are two objects
  const marks = () => p.evaluate(() => [...document.querySelectorAll('#opsBody .ev[data-obj^="activity:"]')].map(e => e.dataset.obj)); await fresh(d => d.overview.recent_activity.push({ ...A[0] }, { ...A[0] })); const m = await marks(); ok(m.length === A.length + 2 && new Set(m).size === m.length, 'equal activities are kept apart', m);
  // an object the source gave no id: the focus stays on its row when another one comes before it
  const odd = n => d => { d.goals = [...Array.from({ length: n }, (_, i) => ({ id: null, display_title: 'Before ' + i })), { id: null, display_title: 'No id' }, ...d.goals]; }; await fresh(odd(0)); await nav(p, 'v-objects'); const row = p.locator('#obBody tr', { hasText: 'No id' }).locator('button').first();
  if (await row.count()) { await row.evaluate(e => e.focus()); await fresh(odd(2)); ok(await p.evaluate(() => !!document.activeElement.closest('tr') && document.activeElement.closest('tr').textContent.includes('No id')), 'an object without an id keeps the focus when others come before it', await foc()); } else ok(false, 'an object without an id is listed');
  // two old-style pending items without an id that differ only in their effect: the open detail stays with its own
  const pend = list => d => { delete d.queue; d.overview.pending_approvals = null; d.pending_approvals = { status: 'connected', items: list.map(e => ({ id: null, display_title: 'Same title', effect: e, proposer: 'Test', subject_ref: null })) }; }; await fresh(pend(['EFFECT ONE'])); await nav(p, 'v-objects'); const one = await p.evaluate(() => { const e = [...document.querySelectorAll('#obBody [data-obj^="queue:"]')][0]; return e && e.dataset.obj; });
  if (one) { await p.evaluate(k => { location.hash = '#/objects/' + encodeURIComponent(k); }, one); await p.locator('#dTitle').waitFor(); const body = () => p.locator('#detailBody').textContent(), b0 = await body(); await fresh(pend(['EFFECT TWO', 'EFFECT ONE'])); const b1 = await body(); ok(/EFFECT ONE/.test(b0) && /EFFECT ONE/.test(b1) && !/EFFECT TWO/.test(b1), 'items without an id that differ only in their effect are told apart', b1.slice(0, 200)); await p.keyboard.press('Escape'); await p.locator('#detail').waitFor({ state: 'hidden' }); } else ok(false, 'an old-style pending item without an id is listed');
  await fresh(null);
  // the buttons of "Search around"
  await nav(p, 'v-graph'); await p.locator('#gBody .nodes>.gn').first().waitFor(); const goal = 'goal:' + F.goals[0].id, onBtn = s => p.evaluate(s => document.activeElement.matches(s), s);
  if (w >= 1024) { await p.evaluate(k => { location.hash = '#/graph/' + encodeURIComponent(k); }, goal); await p.locator('#dTitle').waitFor(); const ring = '#gBar [data-sa="ring"]', back = '#gBar [data-sa="back"]', press = async () => { await p.keyboard.press('Enter'); await p.waitForTimeout(60); }, shown = () => p.locator('#gBody .nodes>.gn:not(.out)').count();
    await p.locator(ring).focus(); let n = 0; while (n++ < 9 && await p.locator(ring).getAttribute('aria-disabled') !== 'true' && await onBtn(ring)) await press(); const full = await shown(), stay = await onBtn(ring); await press(); ok(stay && await onBtn(ring) && await p.locator(ring).getAttribute('aria-disabled') === 'true' && await shown() === full, 'the last ring: the button keeps the focus and another press does nothing', [n, await foc()]);
    await p.locator(back).focus(); n = 0; while (n++ < 9 && await p.locator(back).getAttribute('aria-disabled') !== 'true' && await onBtn(back)) await press(); ok(await onBtn(back), 'the first ring: "one ring less" keeps the focus', [n, await foc()]);
    await p.keyboard.press('Escape'); await p.locator('#detail').waitFor({ state: 'hidden' }); const all = p.locator('#gBar [data-sa="all"]'); await all.focus(); await press(); const mode = () => p.locator('#gBar [data-gm="canvas"]').getAttribute('aria-pressed'); ok(await onBtn('#gBar [data-gm="canvas"]') && await mode() === 'true', '"Show whole graph" ends the search: the focus goes to "Graph" beside it', await foc()); await press(); ok(await mode() === 'true' && await onBtn('#gBar [data-gm="canvas"]'), 'pressing again changes nothing'); }
  // the tooltip of a control that is gone
  await nav(p, 'v-ops'); await fresh(newer(1)); const ev = p.locator('#opsBody .ev[data-tip*="Newer activity 0"]').first(), tip = () => p.evaluate(() => { const t = document.getElementById('tip'); return t.hidden ? '' : t.textContent; }); await ev.evaluate(e => e.scrollIntoView({ block: 'center' })); await p.waitForTimeout(60); await ev.evaluate(e => e.focus({ preventScroll: true })); const said = await tip(); await fresh(null); ok(/Newer activity 0/.test(said) && await ev.count() === 0 && await tip() === '', 'new data takes a focused mark away: its tooltip goes too', [said, await tip()]);
  if (w >= 1024) { await fresh(newer(1)); await p.evaluate(() => document.activeElement.blur()); await ev.evaluate(e => e.scrollIntoView({ block: 'center' })); const b = await ev.boundingBox(); await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await p.waitForTimeout(80); const over = await tip(); await fresh(null); ok(/Newer activity 0/.test(over) && !/Newer activity 0/.test(await tip()), 'the same for a mark under a mouse that rests', [over, await tip()]); await p.mouse.move(2, 2); }
  ok(r.errs.length === 0, 'zero page errors (the same thing)', r.errs); await r.ctx.close();
}

// An item without a content hash changes between review and confirmation: nothing is recorded, and the notice does not speak of a hash.
async function noHashFlow(browser, w, h) {
  console.log(`\n== an item without a content hash changes @ ${w}x${h}`);
  let text = 'First effect', gen = 60, asked = null; const route = page => page.route('**/tests/fixtures/snapshot.queue.json', q => { const d = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/snapshot.queue.json'), 'utf8')), it = d.queue.items.find(i => i.queue_id === 'cq18'); it.content_hash = null; it.effect = text; if (asked) it.requested_at = asked; d.generation_seq = ++gen; return q.fulfill({ contentType: 'application/json', body: JSON.stringify(freshen(d)) }); });
  const { ctx, page, errs } = await open(browser, w, h, 'snapshot.queue.json', { route, locale: 'en-US' }), S = page.locator('#inboxSheet'), fresh = async () => { const a = page.waitForResponse(x => x.url().includes('snapshot.queue.json')); await page.evaluate(() => document.getElementById('refreshSnapshot').click()); await a; await page.waitForTimeout(300); };
  const review = async () => { await S.locator('#inboxSubmit').click(); await S.locator('#inboxConfirm').waitFor(); };
  await openSheet(page, 'cq18'); await S.locator('.inbox-opt').first().click(); await S.locator('#inboxReason').fill('Fine as it is'); await review(); const n = await logLen(page); text = 'Second effect'; await fresh(); await S.locator('#inboxConfirm').click(); await page.waitForTimeout(100);
  const flash = await S.locator('.inbox-flash').first().textContent(); ok(await logLen(page) === n && /changed before confirmation/.test(flash) && /no content hash/.test(flash) && await S.locator('#inboxReason').inputValue() === 'Fine as it is', 'changed after the review: nothing is recorded, the notice says why, the reason is kept', [n, flash]);
  await review(); asked = '2026-01-02T03:04:05.000Z'; await fresh(); await S.locator('#inboxConfirm').click(); await page.waitForTimeout(100); ok(await logLen(page) === n && await S.locator('#inboxConfirm').count() === 0, 'only the time of the request changed: not recorded either', await logLen(page));
  await review(); await fresh(); await S.locator('#inboxConfirm').click(); await page.waitForTimeout(100); ok(await logLen(page) === n + 1, 'unchanged after the next review (new data, same item): it is recorded once', await logLen(page));
  ok(errs.length === 0, 'zero page errors (no content hash)', errs); await ctx.close();
  // the built-in data moves its times at every load: that alone is no change of an item
  const SD = JSON.parse(fs.readFileSync(path.join(REPO, 'demo-snapshot.json'), 'utf8')), di = SD.queue.items.find(i => i.state === 'pending' && i.requested_at); di.content_hash = null;
  const o = await open(browser, w, h, '', { locale: 'en-US', route: q => q.route('**/demo-snapshot.json', x => x.fulfill({ contentType: 'application/json', body: JSON.stringify(SD) })) }), DS = o.page.locator('#inboxSheet');
  await openSheet(o.page, di.queue_id); await DS.locator('.inbox-opt').first().click(); await DS.locator('#inboxReason').fill('Time moves'); await DS.locator('#inboxSubmit').click(); await DS.locator('#inboxConfirm').waitFor();
  const again = o.page.waitForResponse(x => x.url().includes('demo-snapshot.json')); await o.page.evaluate(() => { const real = Date.now; Date.now = () => real() + 600000; document.getElementById('refreshSnapshot').click(); }); await again; await o.page.waitForTimeout(400); await DS.locator('#inboxConfirm').click(); await o.page.waitForTimeout(100);
  const note = await DS.locator('.inbox-flash').first().textContent(); ok(!/changed/.test(note) && await DS.locator('#inboxConfirm').count() === 0 && await DS.locator('#inboxReason').inputValue().catch(() => '') !== 'Time moves', 'built-in data loaded again ten minutes later: the decision is recorded, no false notice', note); ok(o.errs.length === 0, 'zero page errors (built-in data, no hash)', o.errs); await o.ctx.close();
}

// Which control gets the focus back when a detail closes, and the tooltip a focused line of the graph keeps while the view changes.
async function openerFlow(browser, w, h) {
  console.log(`\n== opener of a detail, tooltip of a focused line @ ${w}x${h}`);
  const F = JSON.parse(fs.readFileSync(path.join(REPO, 'demo-snapshot.json'), 'utf8')), now = Date.now(), ago = n => new Date(now - n * 3600000).toISOString(), goal = F.goals[0].id; let gen = 1, edit = () => {};
  const item = (id, x) => ({ ...F.queue.items[0], queue_id: id, display_title: 'Opener ' + id, subject_ref: goal, state: 'approved', requested_at: null, decided_at: null, ...x });
  const Q = { add: item('op-add', { state: 'pending' }), two: item('op-two', { requested_at: ago(90), decided_at: ago(20) }), other: item('op-other', { display_title: 'Opener op-other ' + 'with a title too long for its label in the graph '.repeat(4), requested_at: ago(70), decided_at: ago(30) }) };
  const r = await open(browser, w, h, 'snapshot.queue.json', { view: 'ops', locale: 'en-US', route: p => p.route(FIX + '/**', q => { const d = JSON.parse(JSON.stringify(F)); d.generation_seq = 200 + gen; d.generated_at = new Date().toISOString(); d.queue.items = JSON.parse(JSON.stringify(Object.values(Q))); edit(d.queue.items); return q.fulfill({ contentType: 'application/json', body: JSON.stringify(d) }); }) }), p = r.page;
  const own = id => p.locator(`#opsBody button[data-obj="queue:${id}"]`), row = id => p.locator(`#opsBody .row[data-obj="queue:${id}"]`), at = () => p.evaluate(() => document.activeElement.outerHTML.slice(0, 140)), has = l => l.evaluate(e => e === document.activeElement);
  const shut = async () => { await p.keyboard.press('Escape'); await p.locator('#detail').waitFor({ state: 'hidden' }); }, title = t => p.waitForFunction(t => (document.getElementById('dTitle') || {}).textContent?.includes(t), t);
  const fresh = async (fn, id, n) => { edit = fn; gen++; await p.evaluate(() => document.getElementById('refreshSnapshot').click()); await p.waitForFunction(([k, n]) => [...document.querySelectorAll('#opsBody button[data-obj]')].filter(e => e.dataset.obj === k).length === n, ['queue:' + id, n]); await p.waitForTimeout(50); };
  for (const [what, id, a, b, fn] of [['adds a timeline mark', 'op-add', 1, 2, q => { q[0].requested_at = ago(5); }], ['takes one of two timeline marks away', 'op-two', 3, 2, q => { q[1].requested_at = null; }]]) {
    await fresh(() => {}, id, a); await row(id).click(); await p.locator('#dTitle').waitFor(); await fresh(fn, id, b); await shut(); ok(await has(row(id)), `new data ${what}: the focus goes back to the row that opened the detail`, await at()); }
  await fresh(() => {}, 'op-two', 3); const mark = own('op-two').nth(1), when = await mark.getAttribute('aria-label'); await mark.click(); await title('op-two'); await fresh(q => { q[1].requested_at = null; }, 'op-two', 2); await shut();
  ok(await has(own('op-two').first()) && await own('op-two').first().getAttribute('aria-label') === when, 'opened from the second mark, and the first one goes: the focus goes back to the same mark', await at());
  // outside the graph a tooltip of the keyboard focus stays when new data arrives under a resting mouse and the mouse then moves a little
  if (w >= 1024) for (const [what, l] of [['timeline mark', own('op-two').nth(1)], ['bar', p.locator('#opsBody button[data-fk^="age:"][data-tip]:not([disabled])').first()]]) {
    await fresh(() => {}, 'op-two', 3); await row('op-two').scrollIntoViewIfNeeded(); await p.waitForTimeout(60); const b = await row('op-two').boundingBox(), x = b.x + b.width / 2, y = b.y + b.height / 2; await p.mouse.move(x, y); await p.keyboard.press('Shift'); await l.evaluate(e => { document.activeElement.blur(); e.focus({ preventScroll: true }); });
    const tip = () => p.evaluate(() => { const t = document.getElementById('tip'), a = document.activeElement; return !t.hidden && getComputedStyle(t).visibility === 'visible' && !!a.dataset.tip && t.textContent === a.dataset.tip; }), t1 = await tip(); await fresh(q => { q[0].display_title = 'Opener op-add, new title'; }, 'op-two', 3); await p.waitForTimeout(100); const t2 = await tip(); await p.mouse.move(x + 1, y); await p.waitForTimeout(40); const t3 = await tip();
    ok(t1 && t2 && t3, `${what} focused, new data, then the mouse moves a little: the tooltip stays`, [t1, t2, t3]); }
  await fresh(() => {}, 'op-two', 3);
  await row('op-two').click(); await title('op-two'); const inner = p.locator(`#detail [data-obj="goal:${goal}"]`).first(); await inner.click(); await title(F.goals[0].display_title); await shut();
  ok(await has(row('op-two')), 'a link followed inside the detail: the focus goes back to the row that opened it', await at());
  if (w >= 1024) {
    await row('op-two').click(); await title('op-two'); await row('op-other').click(); await title('op-other'); await shut(); ok(await has(row('op-other')), 'another row clicked while the detail is open: the focus goes back to that row', await at());
    await row('op-two').click(); await title('op-two'); await row('op-other').click(); await title('op-other'); await p.goBack(); await title('op-two'); await shut(); ok(await has(row('op-two')), 'then Back: the focus goes back to the row of the object shown', await at());
    await row('op-two').click(); await title('op-two'); await own('op-other').first().click(); await title('op-other'); await shut(); ok(await has(own('op-other').first()), 'the same with a timeline mark', await at());
    // the table of objects: the whole row can be clicked
    await nav(p, 'v-objects'); const cell = k => p.locator(`#obBody tr[data-obj="queue:${k}"] .c-type`), btn = k => p.locator(`#obBody tr[data-obj="queue:${k}"] button[data-obj]`);
    await cell('op-two').click(); await title('op-two'); await cell('op-other').click(); await title('op-other'); await shut(); ok(await has(btn('op-other')), 'table: a click beside the title of another row counts as well', await at());
    await cell('op-two').click(); await title('op-two'); await cell('op-other').click(); await title('op-other'); await cell('op-add').click(); await title('op-add'); await p.goBack(); await title('op-other'); await shut(); ok(await has(btn('op-other')), 'table: then Back', await at());
    // graph: a node clicked while another is open
    await nav(p, 'v-graph'); const node = k => p.locator(`#gBody .nodes>.gn[data-obj="queue:${k}"]`), mid = async k => { const b = await node(k).locator('.bd').boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; }, hit = async k => { const c = await mid(k); await p.mouse.click(c[0], c[1]); await title(k); };
    await node('op-two').waitFor(); await hit('op-two'); await hit('op-other'); await shut(); ok(await has(node('op-other')), 'graph: another node clicked while the detail is open gets the focus back', await at());
    // tooltip of a line that has the keyboard focus
    const tip = () => p.evaluate(() => { const t = document.getElementById('tip'), a = document.activeElement, b = t.getBoundingClientRect(), s = document.querySelector('.g-stage').getBoundingClientRect(), L = a.getTotalLength(), m = a.getScreenCTM(), all = [...Array(1001)].map((_, i) => a.getPointAtLength(L * i / 1000).matrixTransform(m)), pts = all.filter(q => q.x >= Math.max(0, s.left) && q.x <= Math.min(innerWidth, s.right) && q.y >= Math.max(0, s.top) && q.y <= Math.min(innerHeight, s.bottom)), xs = pts.map(q => q.x), ys = pts.map(q => q.y), l = Math.min(...xs), r = Math.max(...xs), o = Math.min(...ys), u = Math.max(...ys);
      return { on: !t.hidden && getComputedStyle(t).visibility === 'visible', own: t.textContent === a.dataset.tip, out: !pts.length, part: pts.length < 1001, at: [all[0].x, all[0].y], dx: pts.length ? Math.abs(Math.max(6, Math.min(innerWidth - b.width - 6, (l + r) / 2 - b.width / 2)) - b.left) : 0, dy: pts.length ? Math.abs((o - b.height - 6 > 4 ? o - b.height - 6 : u + 6) - b.top) : 0, lost: b.bottom > innerHeight || b.right > innerWidth || b.top < 0 || b.left < 0 }; });
    const press = k => p.evaluate(k => document.querySelector(`[data-gv="${k}"]`).click(), k), line = async () => { await p.keyboard.press('Shift'); await p.locator('#gBody path.hit[data-obj="link:queue:op-two"]').evaluate(e => { e.blur(); e.focus(); }); await p.waitForTimeout(40); };
    await press('fit'); const box = await p.locator('.g-stage').boundingBox(); await p.mouse.move(box.x + 4, box.y + box.height - 4); await line(); const t0 = await tip(); await press('in'); await p.waitForTimeout(60); const t1 = await tip();
    ok(t0.on && t0.own && t1.own && (t1.out ? !t1.on : t1.on && t1.dx < 4 && t1.dy < 4) && Math.hypot(t1.at[0] - t0.at[0], t1.at[1] - t0.at[1]) > 5, 'zoom: the tooltip of the focused line moves with it', [t0, t1]);
    await press('fit'); await p.waitForTimeout(60); const t2 = await tip(); ok(t2.on && t2.own && t2.dx < 4 && t2.dy < 4, 'Fit: the same', t2);
    for (let i = 0; i < 8 && !(await tip()).out; i++) { await press('in'); await p.waitForTimeout(40); } const t3 = await tip(); await press('fit'); await p.waitForTimeout(60); const t4 = await tip(); ok((!t3.out || !t3.on) && t4.on && t4.dx < 4 && t4.dy < 4, 'the line out of sight: no tooltip; back in sight: it is there again', [t3, t4]);
    // nodes with a cut label have a tooltip too: reached with Tab, and again under the mouse after their detail was closed
    const cut = await p.evaluate(() => [...document.querySelectorAll('#gBody .nodes>.gn[data-tip]')].map(e => e.dataset.n)), lit = new Set(), off = [], look = () => p.evaluate(() => { const t = document.getElementById('tip'), a = document.activeElement, r = a.getBoundingClientRect(), b = t.getBoundingClientRect(); return [a.dataset.n || a.tagName, !!a.dataset.tip, !t.hidden && getComputedStyle(t).visibility === 'visible' && t.textContent === a.dataset.tip, Math.abs(Math.max(6, Math.min(innerWidth - b.width - 6, r.left + r.width / 2 - b.width / 2)) - b.left)]; });
    await p.evaluate(() => document.querySelector('[data-gv="reset"]').focus()); for (let i = 0; i < 250 && lit.size < cut.length; i++) { await p.keyboard.press('Tab'); await p.waitForTimeout(40); const [k, has, on, dx] = await look(); if (!has || !cut.includes(k)) continue; lit.add(k); if (!on || dx > 1.5) off.push([k, on, dx]); }
    ok(cut.length > 0 && lit.size === cut.length && !off.length, `Tab to a node with a cut label: its tooltip is there (${lit.size - off.length}/${cut.length})`, off.slice(0, 4));
    await p.keyboard.press('Shift'); await press('in'); await p.waitForTimeout(60); const big = await look(); ok(big[2] && big[3] < 1.5, 'zoom: the tooltip of the focused node moves with it', big); await press('fit'); await p.waitForTimeout(60);
    const mids = k => p.evaluate(k => { const b = [...document.querySelectorAll('#gBody .nodes>.gn')].find(e => e.dataset.n === k).querySelector('.bd').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }, k), one = cut[0]; let m = await mids(one); await p.mouse.click(m[0], m[1]); await p.locator('#dTitle').waitFor(); await shut(); await p.waitForTimeout(60); m = await mids(one); await p.mouse.move(m[0], m[1]); await p.waitForTimeout(40); const a1 = await look(); await p.mouse.wheel(0, -60); await p.waitForTimeout(60); const a2 = await look();
    ok(a1[0] === one && a1[2] && a2[2], 'the same node under the mouse after its detail was closed, and after the wheel: the tooltip is there', [a1, a2]); await press('fit'); await p.waitForTimeout(60);
    // every line, zoomed in until many of them reach over the edges of the canvas or lie beyond them
    const bad = []; let n = 0, outs = 0, parts = 0; const ks = await p.evaluate(() => [...document.querySelectorAll('#gBody path.hit')].map(e => e.dataset.obj));
    for (const z of [2, 5]) { await press('fit'); for (let i = 0; i < z; i++) await press('in'); await p.waitForTimeout(40);
      for (const k of ks) { await p.keyboard.press('Shift'); await p.evaluate(k => { const e = [...document.querySelectorAll('#gBody path.hit')].find(e => e.dataset.obj === k); e.blur(); e.focus(); }, k); await press('in'); await p.waitForTimeout(30); const v = await tip(); n++; outs += v.out; parts += !v.out && v.part; if (v.out ? v.on : !v.on || !v.own || v.dx > 4 || v.dy > 4) bad.push([k, z, v]); await press('out'); await p.waitForTimeout(30); } }
    ok(!bad.length && outs > 0 && parts > 0, `each line zoomed in: the tooltip is at the part in sight, and off for a line out of sight (${n} times, ${outs} out of sight, ${parts} partly)`, bad.slice(0, 3)); await press('fit'); await p.waitForTimeout(60);
    // a node comes under the resting mouse: the first move ends the tooltip, also where it crosses no edge
    const spot = await p.evaluate(() => { const s = document.querySelector('.g-stage').getBoundingClientRect(), cx = s.x + s.width / 2, cy = s.y + s.height / 2; for (const e of document.querySelectorAll('#gBody .nodes>.gn .bd')) { const b = e.getBoundingClientRect(), x = Math.round(cx + (b.x + b.width / 2 - cx) * 1.3), y = Math.round(cy + (b.y + b.height / 2 - cy) * 1.3), u = document.elementFromPoint(x, y); if (x > s.x + 20 && x < s.right - 20 && y > s.y + 20 && y < s.bottom - 20 && u && !u.closest('.gn,.hit,.wd,.un')) return [x, y]; } return null; });
    await p.mouse.move(spot[0], spot[1]); await line(); await press('in'); await p.waitForTimeout(60); const t5 = await tip(), under = await p.evaluate(([x, y]) => !!document.elementFromPoint(x, y).closest('.gn'), spot); await p.mouse.move(spot[0] + 1, spot[1]); await p.waitForTimeout(40); const t6 = await p.evaluate(() => { const t = document.getElementById('tip'); return t.hidden || t.textContent !== document.activeElement.dataset.tip; });
    ok(under && t5.on && t5.own && t6, 'zoom brings a node under the resting mouse: the tooltip stays, and goes with the first move of the mouse', [under, t5, t6]);
  }
  ok(r.errs.length === 0, 'zero page errors (opener)', r.errs); await r.ctx.close();
  const c = await open(browser, w, h, ''), url = () => c.page.evaluate(() => [location.href.split('/').pop(), history.length].join()), bare = async () => { await c.page.goto('about:blank'); await c.page.goto(BASE + '/index.html'); await c.page.locator('#opsBody .row').first().waitFor(); }; await bare(); const was = await url(); await nav(c.page, 'v-ops'); ok(await url() === was && !was.includes('#'), 'an address without a view stays as it is when its own view is chosen', [was, await url()]); await c.ctx.close();
}

async function stateFixtures(browser, w, h) {
  console.log(`\n== not-connected / empty / legacy / local-only @ ${w}x${h}`);
  let r = await open(browser, w, h, 'snapshot.queue-not-connected.json', { dsf: 2 });
  let H = r.page.locator(HOST);
  ok((await H.textContent()).includes('待决队列未连接。本快照没有取得队列镜像读数，这里不列出任何待决件，也不以 0 代替。'), 'not_connected: honest text');
  ok(await H.locator('[data-obj]').count() === 0 && (await r.page.locator('#navActN').textContent()) === '' && await H.locator('.inbox-tab').count() === 0, 'not_connected: no rows, no capsule, no tabs');
  await r.page.screenshot({ path: path.join(SHOTS, `inbox-not-connected-${w}.png`) });
  ok(r.errs.length === 0, 'zero page errors (not_connected)', r.errs); await r.ctx.close();

  r = await open(browser, w, h, 'snapshot.queue-empty.json');
  H = r.page.locator(HOST);
  ok((await H.textContent()).includes('队列已连接，当前没有任何件。') && await H.locator('[data-obj]').count() === 0 && (await r.page.locator('#navActN').textContent()) === '', 'empty: honest text, no rows, no capsule');
  await r.page.screenshot({ path: path.join(SHOTS, `inbox-empty-${w}.png`) });
  ok(r.errs.length === 0, 'zero page errors (empty)', r.errs); await r.ctx.close();

  r = await open(browser, w, h, 'snapshot.vnext-approvals.json');
  H = r.page.locator(HOST);
  const tx = await H.textContent();
  ok(tx.includes('Increase Helm budget') && tx.includes('Finance') && tx.includes('Budget +$100') && tx.includes('Ship Helm overview') && await H.locator('[data-obj]').count() === 2 && await H.locator('.inbox-tab').count() === 0, 'legacy pending_approvals listed as items without queue tabs');
  ok((await r.page.locator('#navActN').textContent()) === '2', 'legacy count still 2');
  ok(r.errs.length === 0, 'zero page errors (legacy approvals)', r.errs); await r.ctx.close();

  r = await open(browser, w, h, 'snapshot.vnext.json');
  H = r.page.locator(HOST);
  ok((await H.textContent()).includes('待决定未连接'), 'legacy not_connected fixture unchanged');
  ok(r.errs.length === 0, 'zero page errors (legacy vnext)', r.errs); await r.ctx.close();

  for (const f of ['snapshot.sample.json', 'snapshot.vnext-desktop.json']) {
    r = await open(browser, w, h, f);
    ok(r.errs.length === 0, 'zero page errors (' + f + ')', r.errs); await r.ctx.close();
  }
  r = await open(browser, w, h, '', NO_DEMO);
  ok(await r.page.locator(HOST + ' [data-obj]').count() === 0, 'local-only: no inbox rows');
  for (const v of ['v-ops', 'v-objects', 'v-graph', 'v-onto', 'v-actions', 'v-plan', 'v-team', 'v-chat', 'v-me']) { await nav(r.page, v); ok(await r.page.locator('#' + v).isVisible(), 'view ' + v + ' navigable'); }
  await nav(r.page, 'v-me');
  ok((await r.page.locator('#inboxLogCard').textContent()).includes('本地日志还没有记录') && await r.page.locator('#inboxLogExport').isDisabled(), 'Me card: empty log, export disabled');
  ok(r.errs.length === 0, 'zero page errors (local-only)', r.errs); await r.ctx.close();

  // F-1 regression with the inbox in place: a stored http snapshot URL is cleared on load and never fetched.
  {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: 'zh-CN' });
    const page = await ctx.newPage(); const errs = [], reqs = [];
    page.on('pageerror', e => errs.push(e.message)); page.on('request', q => reqs.push(q.url()));
    await page.addInitScript((u) => { if (!sessionStorage.getItem('s')) { sessionStorage.setItem('s', '1'); localStorage.setItem('fit.snapshot.url', u); } }, BASE + '/tests/fixtures/snapshot.queue.json');
    await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
    ok((await page.evaluate(() => localStorage.getItem('fit.snapshot.url'))) === null && !reqs.some(u => u.includes('snapshot.queue.json')) && await page.locator(HOST + ' [data-obj]:not([data-obj^="queue:demo-"])').count() === 0, 'F-1: http snapshot URL cleared, not fetched, only demo rows');
    ok(errs.length === 0, 'zero page errors (F-1 probe)', errs); await ctx.close();
  }
  r = await open(browser, w, h, 'snapshot.queue.json', { locale: 'en-US' });
  H = r.page.locator(HOST);
  ok((await H.textContent()).includes('40 in queue · 31 awaiting your decision'), 'en locale strings');
  ok(r.errs.length === 0, 'zero page errors (en)', r.errs); await r.ctx.close();
}

(async () => {
  const srv = await serve();
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  // Optional: HELM_ONLY=realtimeFlow,cspFlow runs only the named flows (default: all). HELM_WIDTHS=390 limits widths.
  const only = (process.env.HELM_ONLY || '').split(',').filter(Boolean);
  const run = n => !only.length || only.includes(n);
  const widths = [[390, 844], [1440, 900]].filter(([w]) => !process.env.HELM_WIDTHS || process.env.HELM_WIDTHS.split(',').includes(String(w)));
  for (const [w, h] of widths) {
    if (run('mainFlow')) await mainFlow(browser, w, h);
    if (run('staleHashFlow')) await staleHashFlow(browser, w, h);
    if (run('sealFlow')) await sealFlow(browser, w, h);
    if (run('cachedFlow')) await cachedFlow(browser, w, h);
    if (run('freshnessFlow')) await freshnessFlow(browser, w, h);
    if (run('cspFlow')) await cspFlow(browser, w, h);
    if (run('realtimeFlow')) await realtimeFlow(browser, w, h);
    if (run('imeFlow')) await imeFlow(browser, w, h);
    if (run('honestStatesFlow')) await honestStatesFlow(browser, w, h);
    if (run('edgeFlow')) await edgeFlow(browser, w, h);
    if (run('demoFlow')) await demoFlow(browser, w, h);
    if (run('stateFixtures')) await stateFixtures(browser, w, h);
    if (run('epochFlow')) await epochFlow(browser, w, h);
    if (run('boundsFlow')) await boundsFlow(browser, w, h);
    if (run('loadingFlow')) await loadingFlow(browser, w, h);
    if (run('demoLocalFlow')) await demoLocalFlow(browser, w, h);
    if (run('ontologyFlow')) await ontologyFlow(browser, w, h);
    if (run('vizFlow')) await vizFlow(browser, w, h);
    if (run('graphFlow')) await graphFlow(browser, w, h);
    if (run('linkHitFlow')) await linkHitFlow(browser, w, h);
    if (run('linkFocusFlow')) await linkFocusFlow(browser, w, h);
    if (run('focusBackFlow')) await focusBackFlow(browser, w, h);
    if (run('openerFlow')) await openerFlow(browser, w, h);
    if (run('crowdFlow')) await crowdFlow(browser, w, h);
    if (run('limitFlow')) await limitFlow(browser, w, h);
    if (run('sameThingFlow')) await sameThingFlow(browser, w, h);
    if (run('noHashFlow')) await noHashFlow(browser, w, h);
    if (run('acceptanceFlow')) await acceptanceFlow(browser, w, h);
    if (run('colorFlow')) await colorFlow(browser, w, h);
    if (run('liveFlow')) await liveFlow(browser, w, h);
    if (run('firstFrameFlow')) await firstFrameFlow(browser, w, h);
    if (run('shortcutFlow')) await shortcutFlow(browser, w, h);
  }
  await browser.close();
  srv.close();
  console.log(`\nRESULT pass=${pass} fail=${fail}`);
  if (fail) { console.log('FAILED: ' + failures.join(' | ')); process.exit(1); }
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(2); });
