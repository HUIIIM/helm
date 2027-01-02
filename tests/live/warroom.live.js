// War room in a real browser: pages, keyboard, the communication round, freshness, failure, colours and measured numbers.
// Run: node tests/live/warroom.live.js   (Node 18+, Playwright with Chromium). SHOTS=<dir> keeps screenshots. Serves the repo itself.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http'), zlib = require('zlib');
const REPO = path.join(__dirname, '..', '..'), SHOTS = process.env.SHOTS || '';
const W = JSON.parse(fs.readFileSync(path.join(REPO, 'warroom-demo.json'), 'utf8'));
const audit = /function colorAudit\(\[signal, allow\]\) \{[\s\S]*?\n\}\n/.exec(fs.readFileSync(path.join(__dirname, 'inbox.live.js'), 'utf8'))[0];
const colorAudit = new Function('arg', audit + 'return colorAudit(arg)');
const auditSrc = '(' + colorAudit.toString() + ')';
let pass = 0, failed = []; const M = {};
const ok = (c, n, x) => { if (c) { pass++; console.log('  PASS ' + n); } else { failed.push(n); console.log('  FAIL ' + n + (x === undefined ? '' : ' :: ' + JSON.stringify(x))); } };
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
let BASE = '';
const url = k => BASE + '/#/war' + (k ? '/' + encodeURIComponent(k) : '');
const ERR = W.objects.find(o => o.state === 'error' && o.comms === 'open'), ASK = W.objects.find(o => o.state === 'awaiting' && o.category !== 'payment'), PAY = W.objects.find(o => o.category === 'payment'), CASE = W.groups.filter(g => g.restricted);
const G = W.groups.find(g => g.id === ERR.group);

async function open(b, w, h, hash, o = {}) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, locale: o.locale || 'zh-CN', serviceWorkers: 'block', hasTouch: w < 800, isMobile: w < 800 }), page = await ctx.newPage(), errs = []; page.setDefaultTimeout(6000);
  page.on('pageerror', e => errs.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
  await page.addInitScript(([th, http]) => { localStorage.setItem('helm.theme', th); if (http) localStorage.setItem('helm.war.source', 'http'); }, [o.theme || 'light', !!o.http]);
  if (o.route) await o.route(page);
  await page.goto(BASE + '/#/war' + (hash ? '/' + encodeURIComponent(hash) : ''));
  if (!o.raw) await page.waitForFunction(() => document.querySelector('#warMain .w-b,#warMain .w-cmp,#warMain .w-help') && document.querySelector('#warRailBody .w-foot'));
  return { ctx, page, errs };
}
const done = async (r, n) => { ok(!r.errs.length, 'zero page errors (' + n + ')', r.errs); await r.ctx.close(); };
const key = p => p.evaluate(() => decodeURIComponent(location.hash.split('/')[2] || ''));
const wide = p => p.evaluate(() => Math.max(document.documentElement.scrollWidth - innerWidth, (e => e.scrollWidth - e.clientWidth)(document.getElementById('warMain'))));
const text = (p, s) => p.locator(s).first().innerText();

async function pages(b, w, h) {
  console.log(`\n== pages @ ${w}x${h}`); const desk = w > 1000;
  let r = await open(b, w, h), p = r.page;
  ok(await p.locator('.w-an').count() === 4 && (await p.locator('.w-an').evaluateAll(l => l.map(e => e.dataset.an).join())) === 'awaiting,overdue,error,stalled', 'four kinds of anomaly first, in order');
  const cnt = s => W.objects.filter(o => o.state === s).length;
  ok(['awaiting', 'overdue', 'error'].every(s => true) && await text(p, '.w-an[data-an=awaiting] .v') === String(cnt('awaiting')) && await text(p, '.w-an[data-an=error] .v') === String(cnt('error')), 'counts agree with the data');
  ok(await p.evaluate(() => { const y = s => document.querySelector(s).getBoundingClientRect().top; return y('.w-4') < y('#ws-census') && y('#ws-census') < y('#ws-block') && y('#ws-block') <= y('#ws-out'); }), 'census, blockers and output follow');
  ok(await p.locator('#warMain .w-head .w-fr').count() && (await p.locator('#warMain .w-sec').evaluateAll(l => l.every(e => e.querySelector('.w-fr')))), 'every surface states when it was read');
  ok(await p.locator('#ws-block .w-stale').count() === 1 && (await text(p, '#ws-block .w-fr')).includes('超龄') && await p.locator('#ws-out .w-stale').count() === 0, 'a source read 95 min ago is gray and says so; the others are not');
  ok((await p.locator('#warSrc').innerText()).toLowerCase().includes('demo'), 'the source is named as demo');
  const rail = await p.evaluate(() => [...document.querySelectorAll('#warRailBody [data-fk^="rg:"]')].map(e => e.dataset.fk.slice(3)));
  const num = id => W.objects.filter(o => o.group === id && ['awaiting', 'overdue', 'error', 'stalled'].includes(o.state)).length, g = id => W.groups.find(x => x.id === id), age = x => { const a = x.restricted ? x.since_at : x.last_activity_at; return a ? -Date.parse(a) : Infinity; };
  const want = W.domains.flatMap(d => W.groups.filter(x => x.domain === d.id).sort((a, c) => num(c.id) - num(a.id) || age(c) - age(a)).map(x => x.id));
  ok(rail.length === W.groups.length && rail.every((id, i) => num(id) === num(want[i]) && age(g(id)) === age(g(want[i]))), 'rail: every group by domain, most anomalies then longest idle first', rail.map((x, i) => [x, want[i], num(x), age(g(x))]).filter(x => x[0] !== x[1]));
  ok(await p.evaluate(() => [...document.querySelectorAll('#warRailBody [data-fk^="rg:"]')].every(e => e.querySelector('svg') && e.querySelector('.w').textContent)), 'every group row has an icon and a state word');
  ok(await p.evaluate(() => { const c = document.createElement('i'), root = getComputedStyle(document.documentElement); document.body.append(c); const ok = [['error', 'down'], ['stalled', 'degraded'], ['active', 'healthy'], ['awaiting', 'signal']].every(([s, v]) => { c.style.color = root.getPropertyValue('--' + v); return [...document.querySelectorAll('#warRailBody .w-nav:not(.w-stale) .si.st-' + s)].every(e => getComputedStyle(e).color === getComputedStyle(c).color); }); c.remove(); return ok; }), 'rail icons carry the colour of their state');
  if (!desk) { await p.locator('#warMenu').click(); ok(await p.locator('#warRail.open').count() === 1, 'phone: the top bar opens the groups'); }
  await p.locator('#warRailBody [data-fk="ra:overdue"]').click(); ok(await key(p) === 'a:overdue' && await p.locator('#warMain .w-row').count() === cnt('overdue'), 'an anomaly count opens its list');
  // hop along the links: group > goal > person > track > deliverable or back
  await p.goto(BASE + '/#/war/' + encodeURIComponent('g:' + G.ref)); await p.locator('#ws-nums').waitFor();
  for (const s of ['acts', 'nums', 'pend', 'block', 'recent', 'out', 'goals', 'graph', 'hist']) ok(await p.locator('#ws-' + s).count() === 1, 'group page has ' + s);
  await p.locator('#ws-goals .w-row').first().click(); if (desk) { await p.locator('[data-w=full]').click(); } await p.waitForFunction(() => location.hash.includes('goal')); ok(true, 'group to goal');
  await p.locator('#ws-links').waitFor(); const hop = async t => { await p.locator(`#ws-links .w-tree .w-lk[data-k^="${t}:"]`).first().click(); await p.waitForFunction(x => decodeURIComponent(location.hash).includes('/o:' + x + ':') || decodeURIComponent(location.hash).includes('/g:') && x === 'group', t); await p.locator('#ws-links,#ws-nums').first().waitFor(); ok(true, 'hop to ' + t); };
  await hop('track'); await hop('person'); await hop('deliverable'); await hop('group'); await p.goBack(); await p.locator('#ws-links').waitFor();
  ok(await p.locator('.w-crumb .w-lk').count() >= 2, 'the trail keeps the way');
  // object
  await p.goto(BASE + '/#/war/' + encodeURIComponent('o:' + ERR.id)); await p.locator('#ws-props').waitFor();
  const hid = ERR.props.filter(x => x.hidden)[0], props = await text(p, '#ws-props'); ok(!props.includes(hid.value) && !props.includes(hid.label) && ERR.props.filter(x => !x.hidden).every(x => props.includes(x.value)), 'all properties but the hidden ones');
  ok(await p.locator('#warPane .w-kv dt').count() <= 8 && await p.locator('#warPane .w-kv dt').count() >= 4, 'the panel shows at most eight');
  await p.locator('#ws-links .tw[aria-expanded=false]').first().click(); await p.locator('#ws-links .w-tree .w-tree').waitFor(); ok(true, 'links unfold in place');
  ok(await p.locator('#warSlot #warGraph .nodes .gn').count() === 4, 'the graph canvas shows the object and its links', await p.locator('#warSlot .gn').count());
  await p.locator('#warGraph .gn[data-n^="goal:"] .sh').first().click(); await p.waitForFunction(() => location.hash.includes('goal')); ok(true, 'a graph node opens its object');
  // history filters
  await p.goto(BASE + '/#/war/' + encodeURIComponent('o:' + ERR.id)); await p.locator('#ws-hist .is-comm').first().waitFor();
  ok((await p.locator('#ws-hist .is-comm .k').allInnerTexts()).join() === '回执,系统执行,董事长', 'the thread sits in the timeline: chairman, execution and receipt told apart');
  const all = await p.locator('#ws-hist .w-tl li').count(); await p.locator('#ws-hist [data-k=edit]').click(); const ed = await p.locator('#ws-hist .w-tl li').count(); ok(ed > 0 && ed < all, 'history: edits only');
  await p.locator('#ws-hist [data-k=""][data-w=hk]').click(); await p.locator('#ws-hist select').selectOption('stage'); ok((await p.locator('#ws-hist .w-tl li').allInnerTexts()).every(x => x.includes('stage')), 'history: one property only');
  await p.goto(BASE + '/#/war/t'); await p.locator('#warTlObj').selectOption(ERR.id); await p.waitForFunction(() => decodeURIComponent(location.hash).includes('t:track')); ok(await p.locator('#warMain .w-tl li').count() === all, 'timeline: filtered by object', [all, await p.locator('#warMain .w-tl li').count()]);
  // search
  await p.locator('#warQ').fill(ERR.name.slice(5)); await p.locator('.w-hit').first().waitFor(); await p.waitForTimeout(150); ok((await text(p, '.w-hit')).includes(ERR.id) && /\d/.test(await p.locator('#warLive').textContent()), 'search: hits carry the reference, the count is announced');
  await p.locator('.w-hit').first().click(); await p.waitForFunction(k => decodeURIComponent(location.hash).includes(k), ERR.id); ok(await p.locator('#warHits').isHidden(), 'a hit opens its object');
  for (const k of ['', 'list', 'a:awaiting', 'g:' + G.ref, 'o:' + ERR.id, 't', 'h:object', 'c:' + ERR.id + '|' + ASK.id]) { await p.goto(url(k)); await p.waitForTimeout(180); const x = await wide(p); ok(x <= 0, 'no sideways scroll: ' + (k || 'overview'), x); }
  await done(r, 'pages');
}

async function rules(b, w, h) {
  console.log(`\n== case lines and payments @ ${w}x${h}`);
  let r = await open(b, w, h, 'g:' + CASE[0].ref), p = r.page; await p.locator('#warMain .w-meta').waitFor();
  const t = await text(p, '#warMain'); ok(await p.locator('[data-w=act],#ws-hist,#ws-links,#ws-graph').count() === 0 && t.includes('案件线') && !t.includes('负责人'), 'case line: state and age, no action, link, graph or history');
  ok(await p.evaluate(() => { const o = [...document.querySelectorAll('#warRailBody .w-nav')].filter(e => e.dataset.fk.includes('case')); return o.length === 2 && o.every(e => !e.querySelector('.w-hb,.w-pill')); }), 'case line in the rail: no health, no figures');
  await p.goto(BASE + '/#/war/t'); await p.locator('.w-tl').waitFor(); ok(!(await p.locator('#warMain').innerHTML()).includes('demo-case'), 'case lines are not in the timeline');
  await p.goto(BASE + '/#/war/' + encodeURIComponent('o:' + PAY.id)); await p.locator('#ws-acts').waitFor();
  ok((await p.locator('#ws-acts [data-w=act]').evaluateAll(l => l.map(e => e.dataset.k).sort().join())) === 'annotate,question', 'payment item: annotate and ask only');
  if (w > 1000) { await p.keyboard.press('Control+k'); await p.locator('#cmd-input').fill('approve'); ok(!(await p.locator('#cmd-list').innerText()).includes('批准'), 'nor does the palette offer a payment approval'); await p.keyboard.press('Escape'); }
  await done(r, 'rules');
}

async function round(b, w, h) {
  console.log(`\n== communication round @ ${w}x${h}`);
  let r = await open(b, w, h, 'o:' + ERR.id), p = r.page; await p.locator('#ws-acts').waitFor();
  const before = await p.locator('#ws-hist .is-comm').count(); await p.locator('#ws-acts [data-k=directive]').click();
  ok(await p.evaluate(() => document.activeElement.id) === 'warBody' && await p.locator('#warNext').isDisabled(), 'dialog: focus in the text, no empty order'); if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `dialog-${w}.png`) });
  const said = 'demo 指令 <b>x</b> ' + w; await p.keyboard.type(said); await p.locator('#warNext').click();
  ok(await p.locator('.w-sim tbody tr').count() >= 3 && await p.locator('#ws-hist .is-comm').count() === before, 'simulation: what would change, nothing sent');
  const t0 = Date.now(); await p.locator('#warDo').click(); await p.locator('#ws-hist .is-comm', { hasText: 'demo 指令' }).waitFor(); ok(Date.now() - t0 < 300 && !await p.locator('#warDlg').isVisible(), 'confirmed: on the timeline at once');
  await p.waitForFunction(n => document.querySelectorAll('#ws-hist .is-comm').length === n + 3, before, { timeout: 5000 }); const th = await p.locator('#ws-hist .is-comm').evaluateAll(l => l.slice(0, 3).map(e => e.dataset.thread + '|' + e.querySelector('.k').textContent));
  ok(new Set(th.map(x => x.split('|')[0])).size === 1 && th.map(x => x.split('|')[1]).join() === '回执,系统执行,董事长', 'execution and receipt arrive in the same thread', th);
  ok((await text(p, '#warMain .w-meta .ws')).includes('活跃') && await p.locator('#ws-hist b b,#ws-hist .b > b').count() === 0, 'the state follows the result; text stays text');
  await p.locator('#ws-hist .is-comm [data-w=thread]').first().click(); ok(await p.locator('#ws-hist .w-tl li').count() === 3, 'one thread can be read alone');
  // approve changes the counts everywhere; a reject needs a reason
  await p.goto(BASE + '/#/war/' + encodeURIComponent('o:' + ASK.id)); await p.locator('#ws-acts [data-k=reject]').click(); await p.keyboard.type('   '); ok(await p.locator('#warNext').isDisabled(), 'no reject without a reason'); await p.keyboard.press('Escape');
  ok(await p.evaluate(() => document.activeElement.dataset.k) === 'reject', 'Escape closes the dialog only and gives the focus back');
  await p.locator('#ws-acts [data-k=approve]').click(); await p.keyboard.type('demo 同意'); await p.locator('#warNext').click(); await p.locator('#warDo').click(); await p.waitForFunction(() => document.querySelector('#warMain .w-meta .ws').textContent.includes('已批准'));
  ok(await p.locator('#ws-acts [data-k=approve]').count() === 0, 'approved: no second approval'); await p.goto(BASE + '/#/war'); await p.waitForFunction(n => document.querySelector('.w-an[data-an=awaiting] .v').textContent === String(n), W.objects.filter(o => o.state === 'awaiting').length - 1); ok(true, 'and one fewer waits for the chairman');
  await done(r, 'round');
}

async function keys(b) {
  console.log('\n== keyboard'); let r = await open(b, 1440, 900, 'list'), p = r.page, k = async (...l) => { for (const x of l) await p.keyboard.press(x); };
  const act = () => p.evaluate(() => document.activeElement.getAttribute('data-wo')); await p.evaluate(() => document.activeElement.blur());
  await k('j'); const a = await act(); await k('j'); const c = await act(); await k('k'); ok(a && c && a !== c && await act() === a, 'J and K move along the rows');
  await k('Space'); await p.locator('#warPeek').waitFor(); ok(await p.locator('#warPeek').isVisible(), 'Space peeks'); await k('j'); ok(await p.locator('#warPeek').isVisible() && await act() === c, 'the peek follows the row');
  await k('Escape'); ok(await p.locator('#warPeek').isHidden() && await p.locator('#warPane').isHidden(), 'Escape closes the peek'); await k('Enter'); await p.locator('#warPane .w-kv').waitFor(); ok(await key(p) === 'list', 'Enter opens the panel'); await k('Enter'); await p.waitForFunction(() => location.hash.includes('g%3A')); ok(true, 'Enter again opens the full view');
  await k('Escape'); await p.waitForFunction(() => location.hash.endsWith('/list')); await p.waitForTimeout(100); ok(await act() === c, 'Escape goes back to the row', await act());
  await k('x', 'j', 'x'); ok(await p.locator('.w-sel').count() === 1 && await p.locator('[data-w=cmp]').count() === 1, 'X selects'); await p.locator('[data-w=cmp]').click(); await p.locator('.w-cmp .diff').first().waitFor(); ok(await p.locator('.w-cmp section').count() === 2, 'two objects side by side, differences marked');
  await k('Control+Escape'); await p.waitForFunction(() => !location.hash.split('/')[2]); ok(true, 'Ctrl+Escape goes to the root');
  await k('g', 'o'); ok(await p.evaluate(() => !document.body.classList.contains('war')), 'G O leaves'); await k('g', 'w'); ok(await p.evaluate(() => document.body.classList.contains('war')), 'G W returns');
  await k('o', 'p'); ok(await p.evaluate(() => document.activeElement.id) === 'warQ', 'O P asks for a person'); await p.waitForTimeout(150); ok((await p.locator('.w-hit').evaluateAll(l => l.length > 0 && l.every(e => e.dataset.k.startsWith('person:')))), 'and lists people only'); await p.keyboard.type('林舟'); await p.waitForTimeout(150); await k('Enter'); await p.waitForFunction(() => location.hash.includes('person')); ok(true, 'Enter opens the first hit');
  await p.evaluate(() => document.activeElement.blur()); await k('/'); ok(await p.evaluate(() => document.activeElement.id) === 'warQ' && !await p.locator('#cmd-palette.open').count(), '/ is the search, not the palette'); await k('Escape');
  await k('Control+b'); await p.waitForTimeout(50); ok(await p.evaluate(() => document.getElementById('warRail').getBoundingClientRect().width) === 0, 'Ctrl+B hides the rail (0 px)'); await k('Control+b'); await p.locator('[data-w=icons]').click(); ok(Math.round(await p.evaluate(() => document.getElementById('warRail').getBoundingClientRect().width)) === 64, 'icon rail 64 px'); await p.locator('[data-w=icons]').click();
  const gr = async (s, d) => { const q = await p.locator(s).boundingBox(); await p.mouse.move(q.x + q.width / 2, 400); await p.mouse.down(); await p.mouse.move(q.x + d, 400, { steps: 4 }); await p.mouse.up(); };
  const wd = s => p.evaluate(x => Math.round(document.querySelector(x).getBoundingClientRect().width), s); ok(await wd('#warRail') === 240, 'rail 240 px'); await gr('[data-grip=rail]', 200); const r1 = await wd('#warRail'); await gr('[data-grip=rail]', -200); ok(r1 === 280 && await wd('#warRail') === 200, 'rail drags between 200 and 280', r1);
  ok(await wd('#warPane') === 320, 'panel 320 px', await wd('#warPane')); await gr('[data-grip=pane]', -200); const r2 = await wd('#warPane'); await gr('[data-grip=pane]', 200); ok(r2 === 360 && await wd('#warPane') === 280, 'panel drags between 280 and 360', r2);
  await k('Control+/'); await p.locator('#scQ').fill('速览'); ok(await p.locator('.sc-table tbody tr:visible').count() === 1, 'Ctrl+/ lists the shortcuts, with a filter'); await k('Escape');
  await k('Control+k'); await p.locator('#cmd-input').fill('航图'); await p.waitForTimeout(200); ok(await p.locator('#cmd-list .cmd-g').count() >= 2 && /\d/.test(await p.locator('#cmd-live').textContent()), 'palette: grouped, count announced'); await p.locator('#cmd-input').fill('新鲜'); await p.waitForTimeout(150); ok((await p.locator('#cmd-list').innerText()).includes('帮助'), 'help is found through the palette');
  await p.locator('#cmd-input').fill(''); ok(await p.locator('#cmd-list kbd').count() > 5, 'commands show their keys'); await k('Escape');
  await done(r, 'keyboard');
}

async function source(b) {
  console.log('\n== live source: waiting, failing, out of date'); let mode = 'slow', posts = 0; const wait = ms => new Promise(f => setTimeout(f, ms));
  const obj = (x = {}) => Object.assign({ id: 'track:z', type: 'track', name: '<img src=x onerror=alert(1)>', state: 'active', comms: 'open', actions: ['annotate', 'directive'], props: [] }, x), env = (d, age) => JSON.stringify({ generated_at: new Date().toISOString(), source_read_at: age === null ? undefined : new Date(Date.now() - age * 1000).toISOString(), sections: {}, data: d });
  const route = pg => pg.route('**/api/**', async q => { if (q.request().method() !== 'GET') posts++; const u = new URL(q.request().url()).pathname, age = mode === 'old' ? 3700 : mode === 'goal' ? 21700 : mode === 'none' ? null : mode === 'future' ? -4000 : 60; if (mode === 'down') return q.fulfill({ status: 503, body: 'x' }); if (mode === 'slow') await wait(260); if (mode === 'quick') await wait(80); if (mode === 'junk') return q.fulfill({ contentType: 'application/json', body: '[]' });
    const d = u.endsWith('/groups') ? { domains: [], groups: [] } : u.endsWith('/events') ? { events: [] } : u.includes('/objects/') ? { object: obj(), links: [] } : { anomalies: {}, census: {}, blockers: [obj()], outputs_today: [] }; return q.fulfill({ contentType: 'application/json', body: env(d, age) }); });
  let r = await open(b, 1440, 900, '', { http: true, raw: true, route }), p = r.page;
  const watch = () => p.evaluate(() => new Promise(f => { const t = performance.now(), s = { on: null, off: null }; const tick = () => { const e = document.querySelector('#warMain .w-spin'), n = performance.now() - t; if (e && s.on === null) s.on = n; if (!e && s.on !== null && s.off === null) s.off = n; if (n > 1100) f(s); else requestAnimationFrame(tick); }; tick(); }));
  await p.locator('#warMain .w-b').first().waitFor(); ok((await p.locator('#warSrc').innerText()).toLowerCase().indexOf('demo') < 0, 'live source is not labelled demo'); ok(await p.locator('#warMain img').count() === 0, 'markup from the source stays text'); ok((await p.locator('.w-cen b').allInnerTexts()).every(x => x === '—'), 'missing counts are a dash, never 0');
  const go = async m => { mode = m; await p.evaluate(() => { location.hash = '#/ops'; }); await p.reload(); await p.waitForTimeout(100); const w = (async () => 0)(); await w; await p.evaluate(() => { location.hash = '#/war'; }); };
  await go('slow'); let s = await watch(); ok(s.on !== null && s.on >= 130 && s.off - s.on >= 280, 'a slow answer: spinner after 150 ms, kept 300 ms', s); M.spinner = s;
  await go('quick'); s = await watch(); ok(s.on === null, 'a quick answer: no spinner', s);
  await go('down'); await p.locator('#warMain .w-err').waitFor(); ok((await text(p, '#warMain .w-err')).includes('503'), 'a failure is named'); mode = 'ok'; await p.locator('#warMain [data-w=retry]').click(); await p.locator('#ws-census').waitFor(); ok(await p.locator('#warMain .w-err').count() === 0, 'try again works');
  mode = 'down'; await p.locator('#warPause').click(); await p.locator('#warPause').click(); await p.locator('#warMain .w-err').first().waitFor(); ok(await p.locator('#ws-census').count() === 1 && await p.locator('#warMain .w-err').count() === 1, 'a later failure keeps the last reading and says so');
  for (const [m, want] of [['ok', 0], ['old', 1], ['none', 1], ['future', 1]]) { await go(m); await p.locator('#ws-block .w-fr').waitFor(); ok(await p.locator('#ws-block .w-fr').getAttribute('data-stale') === String(want), 'freshness: ' + m, want); }
  await go('junk'); await p.locator('#warMain .w-err').waitFor(); ok(true, 'an answer of the wrong shape is an error, not an empty page');
  for (const [m, want] of [['old', '0'], ['goal', '1']]) { await go(m); await p.evaluate(() => { location.hash = '#/war/o%3Atrack%3Az'; }); await p.locator('#ws-props .w-fr').waitFor(); ok(await p.locator('#ws-props .w-fr').getAttribute('data-stale') === want, 'tracking has six hours: ' + m); }
  ok(await p.locator('#ws-acts button:not([disabled])').count() === 0 && (await text(p, '#ws-acts')).length > 20 && posts === 0, 'live: actions are off, with the reason; nothing is sent');
  await done(r, 'source');
}

const ALLOW = { await: '.w-await,.w-await *,.st-awaiting,.st-awaiting *', node: '.gn.pd,.gn.pd *,path.ln.pd,.lg *,.g-legend *,.gl *' };
/* share of the pixels of a PNG that are signal orange */
function share(buf) { let i = 8, w, h, t, z = []; while (i < buf.length) { const n = buf.readUInt32BE(i), k = buf.toString('latin1', i + 4, i + 8), d = buf.subarray(i + 8, i + 8 + n); if (k === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); t = d[9]; } if (k === 'IDAT') z.push(d); i += n + 12; } const raw = zlib.inflateSync(Buffer.concat(z)), bp = t === 6 ? 4 : 3, st = w * bp, prev = new Uint8Array(st), cur = new Uint8Array(st); let o = 0;
  for (let y = 0; y < h; y++) { const f = raw[y * (st + 1)]; for (let x = 0; x < st; x++) { const v = raw[y * (st + 1) + 1 + x], a = x >= bp ? cur[x - bp] : 0, b = prev[x], c = x >= bp ? prev[x - bp] : 0; let q = 0; if (f === 1) q = a; else if (f === 2) q = b; else if (f === 3) q = (a + b) >> 1; else if (f === 4) { const e = a + b - c, A = Math.abs(e - a), B = Math.abs(e - b), C = Math.abs(e - c); q = A <= B && A <= C ? a : B <= C ? b : c; } cur[x] = v + q; } for (let x = 0; x < st; x += bp) if (cur[x] > 190 && cur[x + 1] > 35 && cur[x + 1] < 125 && cur[x + 2] < 80) o++; prev.set(cur); } return o / w / h; }
async function colours(b, w, h) {
  console.log(`\n== colours @ ${w}x${h}`); for (const th of ['light', 'dark']) { const r = await open(b, w, h, '', { theme: th }), p = r.page;
    for (const k of ['', 'list', 'a:awaiting', 'g:' + G.ref, 'o:' + ASK.id, 't', 'h:action', 'c:' + ERR.id + '|' + ASK.id]) { await p.goto(url(k)); await p.waitForTimeout(200); const a = await p.evaluate(`${auditSrc}(${JSON.stringify([th === 'light' ? ['#ff4713', '#d63a0e'] : ['#ff4713'], ALLOW])})`), n = k || 'overview'; ok(!a.stray.length && !a.banned.length, `${th} ${n}: orange only on what awaits the chairman, no blue`, [a.stray, a.banned]); ok(!a.low.length, `${th} ${n}: every text at 4.5:1 or more`, a.low);
      const s = share(await p.screenshot()); M.orange = Math.max(M.orange || 0, s); ok(s <= .02, `${th} ${n}: orange at most 2 % of the screen`, s); if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `c-${th}-${w}-${n.replace(/\W+/g, '_')}.png`) }); }
    await done(r, 'colours'); } }

async function measure(b) {
  console.log('\n== measured'); let r = await open(b, 1440, 900, 'list'), p = r.page;
  const dens = () => p.evaluate(() => { const m = document.getElementById('warMain').getBoundingClientRect(), l = [...document.querySelectorAll('#warMain .w-tbl tbody tr')]; return { rows: l.filter(e => { const q = e.getBoundingClientRect(); return q.bottom <= m.bottom + .5; }).length, h: l[0].getBoundingClientRect().height, cols: l[0].querySelectorAll('td').length }; });
  const d = await dens(); M.table = d; ok(d.h === 36 && d.cols - 1 >= 6, 'table: 36 px rows, six or more data columns', d); ok(d.rows === Math.floor((900 - 48 - 48 - 29) / 36), 'table: as many rows as 900 px hold', d.rows);
  const rl = await p.evaluate(() => { const e = [...document.querySelectorAll('#warRailBody .w-nav')]; return [e[0].getBoundingClientRect().height, e.filter(x => x.getBoundingClientRect().bottom <= innerHeight).length]; }); M.rail = rl; ok(rl[0] === 32, 'rail: 32 px rows', rl);
  await p.locator('[data-w=dens]').click(); M.roomy = await dens(); ok(M.roomy.h === 44, 'roomy rows 44 px', M.roomy);
  // switching: click to the new page drawn (task end), and to the next frame
  const sw = await p.evaluate(async keys => { const out = []; for (let n = 0; n < 4; n++) for (const k of keys) { const e = document.querySelector(`#warRailBody [data-fk="${k}"]`); const t = performance.now(); e.click(); while (document.querySelector(`#warRailBody [data-fk="${k}"]`).getAttribute('aria-current') !== 'page') await new Promise(f => setTimeout(f)); document.getElementById('warMain').getBoundingClientRect(); const a = performance.now() - t; await new Promise(f => requestAnimationFrame(() => requestAnimationFrame(f))); out.push([a, performance.now() - t]); await new Promise(f => setTimeout(f, 60)); } return out.slice(keys.length); }, ['rn:', 'rn:list', 'rn:t', 'ra:awaiting', 'rg:' + G.id, 'ra:error']);
  const q = (l, x) => l.slice().sort((a, c) => a - c)[Math.floor((l.length - 1) * x)], js = sw.map(x => x[0]); M.switch = { n: js.length, median: +q(js, .5).toFixed(1), p95: +q(js, .95).toFixed(1), max: +Math.max(...js).toFixed(1), paint_median: +q(sw.map(x => x[1]), .5).toFixed(1) }; ok(M.switch.p95 < 50, 'page switch under 50 ms (p95)', M.switch);
  const mv = await p.evaluate(() => [...document.styleSheets].flatMap(s => [...s.cssRules]).flatMap(c => c.cssRules && c.cssRules.length ? [...c.cssRules] : [c]).filter(c => c.selectorText && /\.w-|#war/.test(c.selectorText) && c.style.transitionProperty).map(c => [c.style.transitionProperty, c.style.transitionDuration])); ok(mv.every(x => x[0].split(/, ?/).every(y => ['transform', 'opacity', 'visibility', 'none'].includes(y)) && x[1].split(/, ?/).every(y => parseFloat(y) * (/ms/.test(y) ? 1 : 1000) <= 250)), 'motion: transform and opacity only, at most 250 ms', mv);
  await done(r, 'measured');
  r = await open(b, 390, 844); p = r.page; const first = await p.evaluate(() => { const v = e => { const q = e.getBoundingClientRect(); return q.top >= 0 && q.bottom <= innerHeight - 64; }; return { cards: [...document.querySelectorAll('.w-an .v')].filter(v).length, size: parseFloat(getComputedStyle(document.querySelector('.w-an .v')).fontSize), census: v(document.querySelector('.w-cen')) }; }); M.phone = first; ok(first.cards === 4 && first.size >= 20 && first.census, 'phone: four counts and the census on the first screen, figures 20 px or more', first);
  for (const k of ['', 'list', 'g:' + G.ref, 'o:' + ERR.id, 't', 'a:awaiting']) { await p.goto(url(k)); await p.waitForTimeout(200); const sm = await p.evaluate(() => [...document.querySelectorAll('.topbar button,.topbar input,#warMain button,#warMain select,#warMain .w-row,#warPane button,#warTabs button')].filter(e => e.getClientRects().length && e.getBoundingClientRect().height < 43.5).map(e => (e.id || e.dataset.fk || e.className) + ' ' + e.getBoundingClientRect().height)); ok(!sm.length, 'phone: targets of 44 px or more: ' + (k || 'overview'), sm.slice(0, 6)); }
  await p.goto(BASE + '/#/war/list'); await p.waitForTimeout(150); ok(await p.evaluate(() => { const t = document.getElementById('warTabs'); return t.querySelectorAll('button').length <= 5 && [...document.querySelector('#warMain .w-tbl tbody tr').children].filter(e => e.getClientRects().length).length === 2; }), 'phone: five tabs at most, tables have two columns'); await p.locator('#warTabs [data-w=draw]').click(); await p.waitForTimeout(260); const dr = await p.evaluate(() => document.getElementById('warRail').getBoundingClientRect().left); ok(dr === 0, 'phone: the groups slide in', dr); await p.locator('#warRailBody [data-fk="rg:' + G.id + '"]').click(); await p.locator('#ws-nums').waitFor(); ok(await p.locator('#warRail.open').count() === 0, 'and close on a choice');
  await done(r, 'phone');
  r = await open(b, 1440, 900, 'o:' + ERR.id, { locale: 'en-US' }); ok(!/\bw[A-Z]\w+/.test(await r.page.locator('#v-war').innerText()), 'English: no raw label keys'); await done(r, 'English');
}

(async () => {
  const srv = http.createServer((q, s) => { const f = path.join(REPO, decodeURIComponent(new URL(q.url, 'http://x').pathname).replace(/\/$/, '/index.html')); if (!f.startsWith(REPO) || !fs.existsSync(f)) { s.writeHead(404); return s.end(); } s.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); s.end(fs.readFileSync(f)); });
  await new Promise(f => srv.listen(0, '127.0.0.1', f)); BASE = 'http://127.0.0.1:' + srv.address().port; if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true }); const b = await chromium.launch();
  const part = async (n, f) => { if (process.env.ONLY && !process.env.ONLY.split(',').includes(n)) return; try { await f(); } catch (e) { ok(false, n + ' stopped: ' + e.message.split('\n').slice(0, 3).join(' '), (e.stack.match(/warroom\.live\.js:\d+:\d+/g) || []).slice(0, 2)); } };
  for (const [w, h] of [[1440, 900], [390, 844]]) { await part('pages', () => pages(b, w, h)); await part('rules', () => rules(b, w, h)); await part('round', () => round(b, w, h)); await part('colours', () => colours(b, w, h)); }
  await part('keys', () => keys(b)); await part('source', () => source(b)); await part('measure', () => measure(b));
  await b.close(); srv.close(); console.log('\nMEASURED ' + JSON.stringify(M)); console.log(`RESULT pass=${pass} fail=${failed.length}`); if (failed.length) console.log('FAILED: ' + failed.join(' | ')); process.exit(failed.length ? 1 : 0);
})();
