// Live test for the pending inbox (Helm slice 3): two widths (390 / 1440), every queue fixture, zero-PAGEERROR gate.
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
let BASE = '';
// The app accepts https snapshot URLs only (F-1), so fixtures are served under an https test host and fulfilled from the repo by a route.
const FIX = 'https://fixtures.helm.test';
const SW_VERSION = (fs.readFileSync(path.join(REPO, 'sw.js'), 'utf8').match(/SW_VERSION = '([^']+)'/) || [])[1];
const SHOTS = process.argv[2] || path.join(os.tmpdir(), 'helm-live-shots');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
function serve() {
  return new Promise(resolve => {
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
async function open(browser, w, h, fixture, opts) {
  opts = opts || {};
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: opts.dsf || 1, locale: opts.locale || 'zh-CN', acceptDownloads: true });
  const page = await ctx.newPage();
  const errs = [], reqs = [];
  page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text()); });
  page.on('request', r => reqs.push(r.method() + ' ' + r.url()));
  await page.route(FIX + '/**', async r => { const u = new URL(r.request().url()); const f = path.join(REPO, decodeURIComponent(u.pathname)); if (!f.startsWith(REPO + '/tests/fixtures/') || !fs.existsSync(f)) return r.fulfill({ status: 404, body: 'not found' }); await r.fulfill({ contentType: 'application/json', body: JSON.stringify(freshen(JSON.parse(fs.readFileSync(f, 'utf8')), opts.generatedAt)) }); });
  // Record every CSP violation the page reports (the page ships a meta CSP; see tests/node-check.js).
  await page.addInitScript(() => { window.__rtStates = []; new MutationObserver(ms => ms.forEach(m => { const v = m.target.getAttribute && m.target.getAttribute('data-rt-state'); if (v && window.__rtStates[window.__rtStates.length - 1] !== v) window.__rtStates.push(v); })).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-rt-state'] }); });
  await page.addInitScript(() => { window.__cspv = []; document.addEventListener('securitypolicyviolation', e => window.__cspv.push(e.violatedDirective + ' ' + e.blockedURI)); });
  if (opts.route) await opts.route(page);
  await page.addInitScript((u) => { if (!localStorage.getItem('__seeded')) { localStorage.setItem('__seeded', '1'); if (u) localStorage.setItem('fit.snapshot.url', u); } }, fixture ? FIX + '/tests/fixtures/' + fixture : '');
  await page.goto(BASE + '/index.html');
  await page.waitForTimeout(700);
  return { ctx, page, errs, reqs };
}
// The demo answers with JSON null: the page then has no snapshot at all and falls back to true local-only.
const NO_DEMO = { route: page => page.route('**/demo-snapshot.json', q => q.fulfill({ contentType: 'application/json', body: 'null' })) };
const hostSel = w => (w >= 1024 ? '#wp-pending-b' : '#approvalsBlock');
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
  const host = hostSel(w);
  const H = page.locator(host);
  ok(await H.isVisible(), 'inbox host visible');
  const badgeSel = w >= 1024 ? '.pend-badge' : '.ov-badge';
  ok((await H.locator(badgeSel).first().textContent()) === '31', 'orange capsule shows 31 awaiting decision');
  ok((await H.locator('.inbox-sum').textContent()).includes('队列 40 件 · 待你决定 31 · 已记录待封印 0'), 'summary line 40 / 31 / 0');
  ok((await H.locator('.inbox-tab[aria-pressed="true"]').textContent()).startsWith('待决'), 'default tab is pending');
  const rowsTodo = await H.locator('.inbox-row').count();
  ok(w >= 1024 ? rowsTodo === 31 : rowsTodo === 6, 'pending rows listed (31 desktop / 6 collapsed on phone)', rowsTodo);
  await page.screenshot({ path: path.join(SHOTS, `inbox-list-${w}.png`), fullPage: w < 1024 });
  if (w < 1024) {
    await H.locator('[data-inbox-more]').click();
    ok(await H.locator('.inbox-row').count() === 31, 'phone: show-all expands to 31');
  }
  const allText = await H.textContent();
  ok(allText.includes('cq18 · ceo_ruling'), 'title fallback "cq18 · ceo_ruling"');
  ok(allText.includes('Tooling budget cap'), 'title_map title shown when present (cq01)');
  ok(allText.includes('effect 未记录'), 'null effect rendered as words');
  ok(allText.includes('actor 未记录'), 'null actor rendered as words');
  ok(allText.includes('提请时间未记录'), 'null requested_at rendered as words');
  // first row is the longest-waiting item
  const firstId = await H.locator('.inbox-row').first().getAttribute('data-inbox-open');
  const expectFirst = await page.evaluate(async () => { const d = await (await fetch('/tests/fixtures/snapshot.queue.json')).json(); const p = d.queue.items.filter(i => i.state === 'pending' && i.requested_at).sort((a, b) => a.requested_at < b.requested_at ? -1 : 1); return p[0].queue_id; });
  ok(firstId === expectFirst, 'pending sorted longest-waiting first', [firstId, expectFirst]);
  // tabs
  await H.locator('[data-inbox-tab="approved"]').click();
  ok(await H.locator('.inbox-row').count() === 4, 'approved tab: 4');
  await H.locator('[data-inbox-tab="rejected"]').click();
  ok(await H.locator('.inbox-row').count() === 2, 'rejected tab: 2');
  await H.locator('[data-inbox-tab="executed"]').click();
  ok(await H.locator('.inbox-row').count() === 2, 'executed tab: 2');
  await H.locator('[data-inbox-tab="unknown"]').click();
  ok(await H.locator('.inbox-row').count() === 1, 'unknown tab: 1');
  await H.locator('[data-inbox-tab="all"]').click();
  if (w < 1024) await H.locator('[data-inbox-more]').click();
  ok(await H.locator('.inbox-row').count() === 40, 'all tab: 40');
  ok((await H.locator('[data-inbox-tab="logged"]').count()) === 0, 'logged tab hidden while empty');
  await H.locator('[data-inbox-tab="todo"]').click();
  if (w < 1024) await H.locator('[data-inbox-more]').click();

  // detail: cq18
  await H.locator('[data-inbox-open="cq18"]').click();
  const S = page.locator('#inboxSheet');
  ok(await S.isVisible(), 'detail sheet opens');
  ok((await S.locator('#inboxSheetTitle').textContent()) === 'cq18 · ceo_ruling', 'detail title uses fallback');
  ok((await S.textContent()).includes('无显示标题（title_map 无此件）'), 'fallback note shown');
  ok(await S.locator('.inbox-f').count() === 12, 'all 12 fields listed');
  const fields = await S.locator('.inbox-fields').textContent();
  ok(fields.includes('decided_at待决') && fields.includes('decided_via待决') && fields.includes('decision_note待决'), 'decided_* null shown as 待决');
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
  ok((await H.locator(badgeSel).first().textContent()) === '30', 'capsule drops to 30 after local decision');
  ok((await H.locator('.inbox-sum').textContent()).includes('待你决定 30 · 已记录待封印 1'), 'summary 30 / 1');
  // next pending
  await S.locator('[data-inbox-nexttodo]').click();
  const nextTitle = await S.locator('#inboxSheetTitle').textContent();
  ok(nextTitle !== 'cq18 · ceo_ruling', 'next-pending moves to another item', nextTitle);
  await page.keyboard.press('Escape');
  ok(!(await S.isVisible()), 'Esc closes the sheet');
  // logged tab + re-decide + withdraw
  await H.locator('[data-inbox-tab="logged"]').click();
  ok(await H.locator('.inbox-row').count() === 1 && (await H.locator('.inbox-local').textContent()).includes('本地已记录：批准 · 待封印（未回写）'), 'logged tab shows the item with a not-written-back marker');
  await H.locator('[data-inbox-open="cq18"]').click();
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
  await S.locator('[data-inbox-close]').click();
  ok((await H.locator(badgeSel).first().textContent()) === '31', 'capsule back to 31 after withdraw');
  // hub-decided and unknown items are closed
  await H.locator('[data-inbox-tab="approved"]').click();
  await H.locator('.inbox-row').first().click();
  ok(await S.locator('#inboxForm').count() === 0 && (await S.textContent()).includes('中枢队列已有决定，不在此改写'), 'approved item: no form');
  ok(!(await S.locator('.inbox-fields').textContent()).includes('decided_at待决'), 'approved item shows its decided_at');
  await S.locator('[data-inbox-close]').click();
  await H.locator('[data-inbox-tab="unknown"]').click();
  await H.locator('.inbox-row').first().click();
  ok(await S.locator('#inboxForm').count() === 0 && (await S.textContent()).includes('fail-closed'), 'unknown-state item: closed (fail-closed)');
  await S.locator('[data-inbox-close]').click();
  // subject link -> object detail
  await H.locator('[data-inbox-tab="all"]').click();
  if (w < 1024) await H.locator('[data-inbox-more]').click();
  await H.locator('[data-inbox-open="cq01"]').click();
  ok((await S.locator('#inboxSheetTitle').textContent()) === 'Tooling budget cap', 'titled item uses title_map title');
  ok((await S.locator('.inbox-d-sub').textContent()).includes('cq01'), 'queue_id still shown next to a display title');
  await S.locator('[data-inbox-subject-type]').click();
  ok(!(await S.isVisible()), 'subject link closes the sheet');
  ok(await page.locator(w >= 1024 ? '#wp-detail-b .obj-title' : '#objDetail.open .obj-title').first().textContent() === 'Ship Helm overview', 'subject link opens the goal object');
  if (w < 1024) await page.locator('#objDetail [data-obj-close]').click();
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
  await S.locator('[data-inbox-close]').click();
  // search -> detail
  await page.locator(w >= 1024 ? '#searchFieldBtn' : '#searchBtn').click();
  await page.locator('#globalSearch').fill('cq27');
  ok(await page.locator('#searchResults .item').count() === 1, 'search by queue_id finds one item');
  await page.locator('#searchResults [data-inbox-open]').click();
  ok((await S.locator('#inboxSheetTitle').textContent()) === 'cq27 · ceo_ruling', 'search result opens the item detail');
  await S.locator('[data-inbox-close]').click();
  // Me view card
  await page.locator('nav button[data-v="v-me"]').click();
  ok((await page.locator('#inboxLogCard').textContent()).includes('3 条记录'), 'Me view log card shows the count');
  // persistence across reload + storage hygiene
  await page.reload(); await page.waitForTimeout(700);
  lg = await log(page);
  ok(lg.entries.length === 3, 'log survives reload');
  const keys = await page.evaluate(() => Object.keys(localStorage).sort());
  ok(keys.every(k => !/token|secret|auth|credential|key$/i.test(k)), 'no token-like localStorage keys', keys);
  const dump = await page.evaluate(() => JSON.stringify(localStorage));
  ok(!/bearer|ghp_|sk-|authorization/i.test(dump), 'no credential-looking values in localStorage');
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
  const H = page.locator(hostSel(w)), S = page.locator('#inboxSheet');
  if (w < 1024) await H.locator('[data-inbox-more]').click();
  await H.locator('[data-inbox-open="cq18"]').click();
  await decide(page, S, 'approve', 'Approve v1 content.');
  await S.locator('[data-inbox-close]').click();
  ok((await H.locator('.inbox-sum').textContent()).includes('待你决定 30'), 'logged before the change (30 pending)');
  mutate = true;
  await page.reload(); await page.waitForTimeout(700);
  ok((await H.locator('.inbox-sum').textContent()).includes('待你决定 31 · 已记录待封印 0'), 'after hash change the item is back in pending (31)');
  if (w < 1024) await H.locator('[data-inbox-more]').click();
  ok((await H.locator('[data-inbox-open="cq18"] .inbox-local').textContent()).includes('本地记录基于旧内容'), 'row flags the stale local record');
  await H.locator('[data-inbox-open="cq18"]').click();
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
  const H = page.locator(hostSel(w)), S = page.locator('#inboxSheet');
  if (w < 1024) await H.locator('[data-inbox-more]').click();
  await H.locator('[data-inbox-open="cq20"]').click();
  await decide(page, S, 'approve', 'Approve cq20.');
  ok((await S.locator('.inbox-local-now .eyebrow').textContent()).includes('待封印 · 未回写'), 'pending hub item: local record awaiting seal');
  await S.locator('[data-inbox-close]').click();
  hub = 'approved';
  await page.reload(); await page.waitForTimeout(700);
  await H.locator('[data-inbox-tab="approved"]').click();
  ok(await H.locator('.inbox-row').count() === 5, 'hub approved: item moves to the approved tab (5)');
  ok((await H.locator('[data-inbox-open="cq20"] .inbox-local').textContent()).includes('中枢已定 · 与本地记录一致（已批准）'), 'row: hub state matches the local record');
  await H.locator('[data-inbox-open="cq20"]').click();
  ok(await S.locator('#inboxForm').count() === 0 && (await S.locator('.inbox-local-now').textContent()).includes('与本地记录一致'), 'detail: closed, seal line shown');
  ok((await S.locator('.inbox-entry .tags').first().textContent()).includes('与本地记录一致'), 'history entry tagged with the seal');
  await page.screenshot({ path: path.join(SHOTS, `inbox-sealed-${w}.png`) });
  await S.locator('[data-inbox-close]').click();
  hub = 'rejected';
  await page.reload(); await page.waitForTimeout(700);
  await H.locator('[data-inbox-tab="rejected"]').click();
  ok((await H.locator('[data-inbox-open="cq20"] .inbox-local').textContent()).includes('中枢已定 · 与本地记录不同（中枢：已否决）'), 'row: hub decision differs from the local record');
  await H.locator('[data-inbox-log]').click();
  ok((await S.locator('.inbox-entry .tags').first().textContent()).includes('与本地记录不同'), 'log sheet shows the differing seal');
  ok(errs.length === 0, 'zero page errors', errs);
  await ctx.close();
}

async function freshnessFlow(browser, w, h) {
  console.log(`\n== freshness from generated_at (ADR-0001 §4.4) @ ${w}x${h}`);
  const top = page => page.locator('#topSignalText').textContent();
  const dataLine = async page => w >= 1024 ? page.locator('#wp-data-age').textContent() : page.locator('#snapshotNote').textContent();
  const iso = ms => new Date(Date.now() + ms).toISOString();
  let r = await open(browser, w, h, 'snapshot.queue.json');
  ok((await top(r.page)).startsWith('已连接'), 'generated 5 min ago: Live', await top(r.page));
  ok((await dataLine(r.page)).includes('数据生成于 5 分钟前'), 'data age shown (5 min)', await dataLine(r.page));
  ok(r.errs.length === 0, 'zero page errors (fresh)', r.errs); await r.ctx.close();

  r = await open(browser, w, h, 'snapshot.queue.json', { generatedAt: iso(-8 * 86400000) });
  ok((await top(r.page)).startsWith('快照较旧'), 'fetched just now but generated 8 days ago: Stale, not Live', await top(r.page));
  ok((await dataLine(r.page)).includes('数据生成于 8 天前'), 'data age shown (8 days)', await dataLine(r.page));
  await r.page.locator('nav button[data-v="v-me"]').click();
  ok((await r.page.locator('#snapshotStatus').textContent()).includes('数据生成于 8 天前'), 'Me view states the data age');
  await r.page.locator('nav button[data-v="v-brief"]').click();
  const H = r.page.locator(hostSel(w)), S = r.page.locator('#inboxSheet');
  await H.locator('.inbox-row').first().click();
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
  ok((await p.locator('.inbox-row').count()) > 0 && (await p.locator('#topSignalText').textContent()).startsWith('已连接'), 'app runs and loads the https snapshot under the CSP');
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
  await p.locator('nav button[data-v="v-me"]').click();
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
  if (w >= 1024) {
    await p.locator('nav button[data-v="v-brief"]').click();
    ok((await p.locator('#wp-rt-state').textContent()).includes('401'), 'Wall situation panel shows the realtime state separately');
    await p.locator('nav button[data-v="v-me"]').click();
  }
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
  await p.waitForFunction(() => window.__rtStates.includes('live') && document.getElementById('rtDisconnect') && !document.getElementById('rtDisconnect').disabled, null, { timeout: 8000 });
  await p.reload(); await p.waitForTimeout(900);
  const nAfterReload = log.stream.length;
  await p.locator('nav button[data-v="v-me"]').click();
  ok((await state()).startsWith('实时通道未连接') && (await p.locator('#rtDetail').textContent()).includes('刷新或重新打开页面后需要重新提供令牌'), 'refresh: token gone, state says why');
  await p.waitForTimeout(1500);
  ok(log.stream.length === nAfterReload, 'refresh: no stream request without a new token');
  ok((await p.evaluate(() => window.__cspv)).length === 0, 'zero CSP violations in the realtime flow', await p.evaluate(() => window.__cspv));
  const real = r.errs.filter(e => !/Failed to load resource/.test(e));
  ok(real.length === 0, 'no page errors (expected 400/401/403 resource logs excluded)', real);
  await r.ctx.close();
}

async function honestStatesFlow(browser, w, h) {
  console.log(`\n== honest loading / failure / null counts (#18 DES-6, INT-4) @ ${w}x${h}`);
  const host = w >= 1024 ? '#wall' : '#companyBody';
  const text = async p => (await p.locator(host).innerText()).replace(/\s+/g, ' ');
  const top = p => p.locator('#topSignalText').textContent();
  // 1. configured snapshot still loading (fixture held back 3 s)
  let r = await open(browser, w, h, 'snapshot.queue.json', { route: async page => { await page.route('**/tests/fixtures/snapshot.queue.json', async q => { await new Promise(res => setTimeout(res, 3000)); await q.fallback(); }); } });
  let tx = await text(r.page);
  ok((await top(r.page)).startsWith('正在加载'), 'loading: top bar says loading, not "not connected"', await top(r.page));
  ok(tx.includes('正在加载') && !tx.includes('本地模式'), 'loading: panels say loading, never "local-only"', tx.slice(0, 200));
  if (w < 1024) ok(!/目标总数 0|24小时内有更新 0/.test(tx) && /目标总数 —/.test(tx), 'loading: twin stats show — not 0', tx.slice(0, 80));
  await r.page.waitForFunction(() => document.getElementById('topSignalText').textContent.startsWith('已连接'), null, { timeout: 8000 });
  ok(!(await text(r.page)).includes('正在加载'), 'after load: loading text gone');
  ok(r.errs.length === 0, 'zero page errors (loading)', r.errs); await r.ctx.close();
  // 2. configured snapshot whose fetch fails, no cache
  r = await open(browser, w, h, 'snapshot.queue.json', { route: async page => { await page.route('**/tests/fixtures/snapshot.queue.json', q => q.abort()); } });
  tx = await text(r.page);
  ok((await top(r.page)).startsWith('未连接') && tx.includes('快照未取得') && !tx.includes('本地模式') && !tx.includes('正在加载'), 'failed fetch, no cache: says "not obtained", not local-only or loading', tx.slice(0, 200));
  ok(r.errs.filter(e => !/Failed to load resource|ERR_FAILED/.test(e)).length === 0, 'zero page errors (failed fetch)'); await r.ctx.close();
  // 3. true local-only (no URL configured, demo not available): local-only is the honest word here
  r = await open(browser, w, h, '', NO_DEMO);
  ok((await text(r.page)).includes('本地模式') && (await top(r.page)).startsWith('本地模式'), 'no URL: local-only stated');
  ok(r.errs.length === 0, 'zero page errors (local-only)', r.errs); await r.ctx.close();
  // 4. counts the snapshot does not carry render as —, never 0
  r = await open(browser, w, h, 'snapshot.queue.json', { route: async page => { await page.route('**/tests/fixtures/snapshot.queue.json', async q => {
    const body = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/snapshot.queue.json'), 'utf8'));
    body.overview.goals_total = null; body.overview.goals_named = null; body.overview.goals_activity_buckets.updated_last_24h = null; body.overview.staleness = null; body.fleet_health.degraded = null; delete body.fleet_health.down;
    await q.fulfill({ contentType: 'application/json', body: JSON.stringify(freshen(body)) }); }); } });
  if (w >= 1024) {
    const pano = (await r.page.locator('#wp-goals-pano-b').innerText()).replace(/\s+/g, ' ');
    const sit = (await r.page.locator('#wp-situation-b').innerText()).replace(/\s+/g, ' ');
    ok(/^— /.test(pano) && pano.includes('个已命名目标 —') && pano.includes('24小时内有更新 —') && pano.includes('过期目标 —') && pano.includes('7天内有更新 1'), 'Wall goals: null total, named, 24 h and staleness show —; carried values unchanged', pano);
    ok(sit.includes('降级 —') && sit.includes('宕机 —') && sit.includes('健康 3'), 'Wall health: null and missing counts show —', sit);
  } else {
    const ph = (await r.page.locator('#companyBody').innerText()).replace(/\s+/g, ' ');
    ok(ph.includes('目标总数 — 24小时内有更新 —') && ph.includes('24小时内有更新: —') && ph.includes('7天内有更新: 1') && ph.includes('降级 —') && ph.includes('宕机 —'), 'phone: null counts show —, carried values unchanged', ph.slice(0, 300));
  }
  ok(r.errs.length === 0, 'zero page errors (null counts)', r.errs);
  await r.page.screenshot({ path: path.join(SHOTS, `honest-nulls-${w}.png`) });
  await r.ctx.close();
}

async function imeFlow(browser, w, h) {
  console.log(`\n== IME composition guard (#18 INT-7) @ ${w}x${h}`);
  const r = await open(browser, w, h, 'snapshot.queue.json');
  const p = r.page;
  const send = (key, composing, target) => p.evaluate(([k, c, sel]) => (sel ? document.querySelector(sel) : document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, isComposing: c, keyCode: c ? 229 : 0, bubbles: true, cancelable: true })), [key, composing, target || null]);
  if (w >= 1024) {
    const focus = () => p.locator('#wall-focus').textContent();
    const pal = () => p.evaluate(() => document.getElementById('cmd-palette').classList.contains('open'));
    const f0 = await focus();
    const act = () => p.evaluate(() => { const a = document.activeElement; return a ? (a.id || a.className || a.tagName) : ''; });
    const a0 = await act();
    await send('P', true); ok((await focus()) === f0 && (await act()) === a0, 'composing P: no jump to pending (focus text and keyboard focus unchanged)', [await focus(), await act()]);
    await send('/', true); ok(!(await pal()), 'composing /: palette stays closed');
    await send('k', true); ok(!(await pal()), 'composing k: no shortcut');
    await send('/', false); ok(await pal(), 'control: plain / opens the palette');
    await send('Escape', true); ok(await pal(), 'composing Escape: palette stays open (composition owns Escape)');
    await send('Escape', false); ok(!(await pal()), 'control: plain Escape closes the palette');
  }
  const H = p.locator(hostSel(w)), S = p.locator('#inboxSheet');
  if (w < 1024) await H.locator('[data-inbox-more]').click();
  await H.locator('.inbox-row').first().click();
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
  await p.locator('nav button[data-v="v-me"]').click();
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
  ok(await visible('v-brief'), 'G then B: Briefing view');
  if (w >= 1024) {
    await p.keyboard.press('/'); ok(await p.evaluate(() => document.getElementById('cmd-palette').classList.contains('open')), '/ still opens the palette');
    await p.keyboard.press('Escape');
    const hint = await p.locator('#kbd-hints').textContent();
    ok(hint.includes('? 快捷键一览') && hint.includes('G 再按 B 前往简报') && hint.includes('P 跳到待审批'), 'Wall hint line is generated from the registry', hint);
    await p.keyboard.press('p'); ok((await p.evaluate(() => (document.activeElement || {}).className || '')).includes('inbox-row'), 'P still jumps to pending');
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
  const H = page.locator(hostSel(w)), S = page.locator('#inboxSheet');
  ok(await H.locator('.inbox-row').count() > 0, 'inbox renders from the cached snapshot');
  ok((await page.locator('#topSignalText').textContent()).includes('#46'), 'cached snapshot keeps its generation number', await page.locator('#topSignalText').textContent());
  await H.locator('.inbox-row').first().click();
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
  const H = page.locator(hostSel(w)), S = page.locator('#inboxSheet');
  if (w < 1024) await H.locator('[data-inbox-more]').click();
  const sum = await H.locator('.inbox-sum').textContent();
  ok(sum.includes('队列 9 件') && sum.includes('队列申报 12 件，本快照携带明细 9 件') && sum.includes('2 件缺少 queue_id 或编号重复，未列出'), 'count mismatch and dropped items stated', sum);
  ok(!(await page.content()).includes('RAW REVIEW TITLE'), 'raw [review] title never reaches the DOM');
  ok((await H.textContent()).includes('Title supplied by title_map'), 'envelope title_map title is used');
  ok((await H.textContent()).includes('cqe05 · ceo_ruling'), 'item with only a raw title falls back to queue_id · kind');
  await H.locator('[data-inbox-open="cqe01"]').click();
  ok(await S.locator('.inbox-diff tbody tr').count() === 3 && await S.locator('.inbox-diff th').count() === 3, 'structured effect: 3 rows, 3 columns');
  ok(await S.locator('.inbox-diff tr.is-changed').count() === 2 && await S.locator('.inbox-diff tr.is-same').count() === 1, 'changed / unchanged rows marked');
  const r0 = await S.locator('.inbox-diff tbody tr').first().textContent();
  ok(r0.includes('budget_cap_usd') && r0.includes('60') && r0.includes('100'), 'row carries field, current and proposed values', r0);
  await page.screenshot({ path: path.join(SHOTS, `inbox-diff-${w}.png`) });
  await S.locator('[data-inbox-step="1"]').click();
  const id2 = await S.locator('.inbox-d-sub').textContent();
  await S.locator('[data-inbox-close]').click();
  await H.locator('[data-inbox-open="cqe02"]').click();
  ok(await S.locator('.inbox-diff th').count() === 2 && (await S.textContent()).includes('effect 没有携带现状值'), 'map effect without current values: proposed-only, no invented diff');
  await S.locator('[data-inbox-close]').click();
  await H.locator('[data-inbox-open="cqe03"]').click();
  ok(await S.locator('.inbox-diff tbody tr').count() === 2 && (await S.locator('.inbox-verbatim').first().textContent()) === 'Move the briefing earlier and shorten it', 'summary + changes[] form');
  await S.locator('[data-inbox-close]').click();
  await H.locator('[data-inbox-open="cqe04"]').click();
  ok(await S.locator('.inbox-diff').count() === 0 && (await S.locator('pre.inbox-verbatim').textContent()).includes('"steps"'), 'unrecognised structure rendered verbatim, no table');
  await S.locator('[data-inbox-close]').click();
  await H.locator('[data-inbox-tab="unknown"]').click();
  await H.locator('[data-inbox-open="cqe07"]').click();
  ok(await S.locator('#inboxForm').count() === 0, 'out-of-enum state is unknown and closed');
  await S.locator('[data-inbox-close]').click();
  await H.locator('[data-inbox-tab="todo"]').click();
  if (w < 1024) await H.locator('[data-inbox-more]').click();
  await H.locator('[data-inbox-open="cqe08"]').click();
  ok((await S.locator('.inbox-subject').textContent()).includes('goal-999（不在本快照内）') && await S.locator('[data-inbox-subject-type]').count() === 0, 'unresolvable subject_ref shown as text, no link');
  await S.locator('[data-inbox-close]').click();
  await H.locator('[data-inbox-open="cqe09"]').click();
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
  let p = r.page, H = p.locator(hostSel(w)), S = p.locator('#inboxSheet');
  ok(demoReqs(r) === 1 && r.reqs.every(u => u.startsWith('GET ' + BASE + '/')), 'no URL: demo-snapshot.json fetched, same-origin only', r.reqs);
  ok(await p.locator('#demoBanner').isVisible() && (await p.locator('#demoTag').textContent()) === 'DEMO / 示例数据' && (await top(p)).startsWith('DEMO / 示例数据'), 'DEMO label in banner and top bar');
  ok(await H.locator('.inbox-row').count() === 4 && (await H.locator('.inbox-sum').textContent()).includes('队列 9 件 · 待你决定 4'), 'queue: 4 pending of 9');
  for (const [tab, n] of [['approved', 2], ['rejected', 1], ['executed', 2]]) { await H.locator(`[data-inbox-tab="${tab}"]`).click(); ok(await H.locator('.inbox-row').count() === n, `decided items: ${tab} ${n}`); }
  await H.locator('[data-inbox-tab="todo"]').click();
  const body = await p.locator(w >= 1024 ? '#wall' : '#companyBody').innerText();
  ok(['Pinewick Lanterns', 'Launch the spring lantern collection', 'Hold the folding lantern price', '3 new wholesale accounts'].every(x => body.includes(x)), 'briefing, goals, decisions and activity rendered');
  ok(!/本地模式|正在加载|快照较旧/.test(body), 'no local-only / loading / stale wording left');
  for (const v of ['v-plan', 'v-team', 'v-chat', 'v-me', 'v-brief']) { await p.locator(`nav button[data-v="${v}"]`).click(); ok(await p.locator('#demoBanner').isVisible(), 'DEMO label visible in ' + v); }
  ok((await ls(p, 'fit.snapshot.cache.v1')) === null, 'demo never written to the snapshot cache');
  // a demo decision stays out of the real log
  await H.locator('.inbox-row').first().click();
  ok((await S.textContent()).includes('这是示例件') && (await S.textContent()).includes('DEMO / 示例数据'), 'sheet says it is a demo item');
  await S.locator('.inbox-opt').first().click(); await S.locator('#inboxReason').fill('demo try'); await S.locator('#inboxSubmit').click(); await S.locator('#inboxConfirm').click();
  ok((await S.locator('.inbox-flash').textContent()).includes('没有发送到任何地方'), 'demo decision: honest confirmation');
  ok((await ls(p, 'helm.decisions.v1')) === null && await p.evaluate(() => JSON.parse(sessionStorage.getItem('helm.demo.decisions.v1')).entries.length === 1), 'demo decision kept in sessionStorage only');
  await S.locator('[data-inbox-close]').click();
  // configure an own URL: the demo is gone, no demo refetch
  await p.locator('#demoConnect').click();
  await p.locator('#snapshotUrl').fill(FIX + '/tests/fixtures/snapshot.queue.json'); await p.locator('#saveSnapshotUrl').click(); await p.waitForTimeout(500);
  ok(!(await p.locator('#demoBanner').isVisible()) && (await top(p)).startsWith('已连接') && demoReqs(r) === 1, 'own URL saved: demo label gone, Live');
  await p.locator('nav button[data-v="v-brief"]').click();
  ok((await H.locator('.inbox-sum').textContent()).includes('队列 40 件 · 待你决定 31 · 已记录待封印 0'), 'own queue shown, demo decision not carried over');
  await p.reload(); await p.waitForTimeout(700);
  ok(!(await p.locator('#demoBanner').isVisible()) && demoReqs(r) === 1, 'reload with own URL: no demo request');
  // clear the URL: back to the demo, own cache removed
  await p.locator('nav button[data-v="v-me"]').click(); await p.locator('#snapshotUrl').fill(''); await p.locator('#saveSnapshotUrl').click(); await p.waitForTimeout(500);
  ok(await p.locator('#demoBanner').isVisible() && demoReqs(r) === 2 && (await ls(p, 'fit.snapshot.cache.v1')) === null, 'URL cleared: demo again, own cache removed');
  ok((await p.evaluate(() => window.__cspv)).length === 0 && r.errs.length === 0, 'zero CSP violations and page errors', r.errs); await r.ctx.close();
  // own URL that fails must not fall back to the demo
  r = await open(browser, w, h, 'snapshot.queue.json', { route: page => page.route('**/tests/fixtures/snapshot.queue.json', q => q.abort()) });
  ok(demoReqs(r) === 0 && !(await r.page.locator('#demoBanner').isVisible()) && (await top(r.page)).startsWith('未连接'), 'own URL failing: no demo fallback'); await r.ctx.close();
  // races: a late answer from the other mode is dropped
  r = await open(browser, w, h, '', { route: page => page.route('**/demo-snapshot.json', async q => { await new Promise(x => setTimeout(x, 1800)); await q.continue(); }) });
  p = r.page; await p.locator('nav button[data-v="v-me"]').click();
  await p.locator('#snapshotUrl').fill(FIX + '/tests/fixtures/snapshot.queue.json'); await p.locator('#saveSnapshotUrl').click(); await p.waitForTimeout(2000);
  ok(!(await p.locator('#demoBanner').isVisible()) && (await top(p)).includes('已连接'), 'late demo answer does not replace own snapshot'); await r.ctx.close();
  r = await open(browser, w, h, 'snapshot.queue.json', { route: page => page.route('**/tests/fixtures/snapshot.queue.json', async q => { await new Promise(x => setTimeout(x, 1800)); await q.fallback(); }) });
  p = r.page; await p.locator('nav button[data-v="v-me"]').click();
  await p.locator('#snapshotUrl').fill(''); await p.locator('#saveSnapshotUrl').click(); await p.waitForTimeout(2000);
  ok(await p.locator('#demoBanner').isVisible() && (await top(p)).startsWith('DEMO') && (await ls(p, 'fit.snapshot.cache.v1')) === null, 'late own answer after clearing the URL is dropped'); await r.ctx.close();
  // a year later the demo day still ends now, so the 24 h activity filter keeps every row
  r = await open(browser, w, h, '', { route: page => page.clock.setFixedTime(new Date('2027-12-01T09:00:00Z')) });
  const seen = await r.page.locator(w >= 1024 ? '#wp-briefing-b' : '#companyBody').innerText();
  ok(seen.includes('2027-12-01') && !seen.includes('2026-12-30'), 'demo times move to now', seen.slice(0, 120));
  if (w >= 1024) { await r.page.locator('#wp-goals-pano-b [data-bucket="24h"]').click(); ok(await r.page.locator('#wp-activity-b .act-row').count() === 10, '24 h filter keeps all 10 demo activities'); }
  ok((await r.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)), 'no horizontal overflow'); await r.ctx.close();
}

async function stateFixtures(browser, w, h) {
  console.log(`\n== not-connected / empty / legacy / local-only @ ${w}x${h}`);
  let r = await open(browser, w, h, 'snapshot.queue-not-connected.json', { dsf: 2 });
  let H = r.page.locator(hostSel(w));
  ok((await H.textContent()).includes('待决队列未连接。本快照没有取得队列镜像读数，这里不列出任何待决件，也不以 0 代替。'), 'not_connected: honest text');
  ok(await H.locator('.inbox-row').count() === 0 && await H.locator('.ov-badge,.pend-badge').count() === 0 && await H.locator('.inbox-tab').count() === 0, 'not_connected: no rows, no capsule, no tabs');
  await r.page.screenshot({ path: path.join(SHOTS, `inbox-not-connected-${w}.png`) });
  ok(r.errs.length === 0, 'zero page errors (not_connected)', r.errs); await r.ctx.close();

  r = await open(browser, w, h, 'snapshot.queue-empty.json');
  H = r.page.locator(hostSel(w));
  ok((await H.textContent()).includes('队列已连接，当前没有任何件。') && await H.locator('.inbox-row').count() === 0 && await H.locator('.ov-badge,.pend-badge').count() === 0, 'empty: honest text, no rows, no capsule');
  await r.page.screenshot({ path: path.join(SHOTS, `inbox-empty-${w}.png`) });
  ok(r.errs.length === 0, 'zero page errors (empty)', r.errs); await r.ctx.close();

  r = await open(browser, w, h, 'snapshot.vnext-approvals.json');
  H = r.page.locator(hostSel(w));
  const tx = await H.textContent();
  ok(tx.includes('Increase Helm budget') && tx.includes('Finance') && tx.includes('Budget +$100') && tx.includes('Ship Helm overview') && await H.locator('.inbox-row').count() === 0, 'legacy pending_approvals fixture renders as before (no inbox takeover)');
  ok((await H.locator('.ov-badge,.pend-badge').first().textContent()) === '2', 'legacy capsule still 2');
  ok(r.errs.length === 0, 'zero page errors (legacy approvals)', r.errs); await r.ctx.close();

  r = await open(browser, w, h, 'snapshot.vnext.json');
  H = r.page.locator(hostSel(w));
  ok((await H.textContent()).includes('待决定未连接'), 'legacy not_connected fixture unchanged');
  ok(r.errs.length === 0, 'zero page errors (legacy vnext)', r.errs); await r.ctx.close();

  for (const f of ['snapshot.sample.json', 'snapshot.vnext-desktop.json']) {
    r = await open(browser, w, h, f);
    ok(r.errs.length === 0, 'zero page errors (' + f + ')', r.errs); await r.ctx.close();
  }
  r = await open(browser, w, h, '', NO_DEMO);
  ok(await r.page.locator('.inbox-row').count() === 0, 'local-only: no inbox rows');
  for (const v of ['v-plan', 'v-team', 'v-chat', 'v-me', 'v-brief']) { await r.page.locator(`nav button[data-v="${v}"]`).click(); ok(await r.page.locator('#' + v).isVisible(), 'view ' + v + ' navigable'); }
  await r.page.locator('nav button[data-v="v-me"]').click();
  ok((await r.page.locator('#inboxLogCard').textContent()).includes('本地日志还没有记录') && await r.page.locator('#inboxLogExport').isDisabled(), 'Me card: empty log, export disabled');
  ok(r.errs.length === 0, 'zero page errors (local-only)', r.errs); await r.ctx.close();

  // F-1 regression with the inbox in place: a stored http snapshot URL is cleared on load and never fetched.
  {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, locale: 'zh-CN' });
    const page = await ctx.newPage(); const errs = [], reqs = [];
    page.on('pageerror', e => errs.push(e.message)); page.on('request', q => reqs.push(q.url()));
    await page.addInitScript((u) => { if (!sessionStorage.getItem('s')) { sessionStorage.setItem('s', '1'); localStorage.setItem('fit.snapshot.url', u); } }, BASE + '/tests/fixtures/snapshot.queue.json');
    await page.goto(BASE + '/index.html'); await page.waitForTimeout(700);
    ok((await page.evaluate(() => localStorage.getItem('fit.snapshot.url'))) === null && !reqs.some(u => u.includes('snapshot.queue.json')) && await page.locator('.inbox-row:not([data-inbox-open^="demo-"])').count() === 0, 'F-1: http snapshot URL cleared, not fetched, only demo rows');
    ok(errs.length === 0, 'zero page errors (F-1 probe)', errs); await ctx.close();
  }
  r = await open(browser, w, h, 'snapshot.queue.json', { locale: 'en-US' });
  H = r.page.locator(hostSel(w));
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
    if (run('shortcutFlow')) await shortcutFlow(browser, w, h);
  }
  await browser.close();
  srv.close();
  console.log(`\nRESULT pass=${pass} fail=${fail}`);
  if (fail) { console.log('FAILED: ' + failures.join(' | ')); process.exit(1); }
})().catch(e => { console.error('HARNESS ERROR', e); process.exit(2); });
