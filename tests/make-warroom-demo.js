// Writes warroom-demo.json: the fictional world behind the mock adapter of the war room (docs/contract/warroom-api.v1.md).
//   node tests/make-warroom-demo.js          rewrite the file
//   node tests/make-warroom-demo.js --check  exit 1 when the file differs from what this script writes
// Everything here is invented and named "demo". Deterministic: no clock, no randomness.
const fs = require('fs');
const path = require('path');
const OUT = path.resolve(__dirname, '..', 'warroom-demo.json');
const T0 = Date.parse('2026-11-30T09:00:00Z');
const ago = min => new Date(T0 - min * 60000).toISOString();
const D = 1440;

const domains = [['product', '产品研发'], ['market', '市场内容'], ['customer', '客户服务'], ['finance', '财务法务'], ['ops', '运营支撑'], ['case', '案件']]
  .map(([id, name]) => ({ id, name: name + ' demo' }));
// [slug, name, domain, hours since the last activity]
const G = [
  ['atlas', '航图', 'product', 1], ['beacon', '信标', 'product', 3], ['compass', '罗盘', 'product', 110], ['delta', '三角洲', 'product', 2], ['ember', '余烬', 'product', 6], ['fjord', '峡湾', 'product', 20], ['glacier', '冰川', 'product', 1],
  ['harbor', '港湾', 'market', 2], ['iris', '鸢尾', 'market', 5], ['juniper', '刺柏', 'market', 130], ['kestrel', '红隼', 'market', 9], ['lumen', '流明', 'market', 1], ['mosaic', '马赛克', 'market', 4],
  ['nimbus', '雨云', 'customer', 1], ['orchard', '果园', 'customer', 7], ['pebble', '卵石', 'customer', 88], ['quartz', '石英', 'customer', 3],
  ['ripple', '涟漪', 'finance', 2], ['sable', '紫貂', 'finance', 12], ['tundra', '苔原', 'finance', 5],
  ['umbra', '本影', 'ops', 1], ['vesper', '昏星', 'ops', 4], ['willow', '柳', 'ops', 96], ['xenon', '氙', 'ops', 2], ['yarrow', '蓍草', 'ops', 3], ['zephyr', '西风', 'ops', 8],
  ['case-a', '甲线', 'case', 30], ['case-b', '乙线', 'case', 52],
];
const people = ['林舟', '陈野', '苏禾', '周渡', '何岸', '许澜', '沈砚', '顾川', '叶汀', '江祁', '宋溪', '陆衡'].map((n, i) => ({
  id: 'person:p' + String(i + 1).padStart(2, '0'), type: 'person', name: 'demo·' + n, state: 'none', rev: 1, updated_at: ago(D * (i % 5 + 1)),
  comms: 'open', actions: ['annotate', 'question', 'directive', 'dispatch'],
  props: [['role', '职责', ['负责人', '工程', '内容', '客户', '财务', '运营'][i % 6], 1], ['seat', '席位', 'demo-seat-' + (i + 1), 1], ['zone', '时区', 'UTC+8', 0], ['cost_center', '成本中心（隐藏属性）', 'demo-cc', 0, true]],
}));
const objects = [...people], events = [];
const ev = (at, kind, object, text, o) => events.push(Object.assign({ id: 'ev' + String(events.length + 1).padStart(4, '0'), at: ago(at), kind, object, text }, o || {}));
const P = (key, label, value, prominent, hidden) => ({ key, label, value, prominent: !!prominent, hidden: !!hidden });
people.forEach(p => { p.props = p.props.map(a => P(...a)); });

const TRACK = ['接口联调', '首页改版', '续约谈判', '月度对账', '监控告警', '素材排期', '工单清理', '权限梳理', '发布检查', '培训材料', '竞品跟踪', '数据修复'];
const OUTS = ['周报', '发布说明', '方案稿', '对账表', '复盘记录', '演示片'];
const groups = G.map(([slug, name, domain, h], gi) => {
  const id = 'group:demo-' + slug, lead = people[gi % people.length].id, closed = domain === 'case';
  const g = { id, ref: 'demo-' + slug, type: 'group', name: 'demo·' + name, domain, last_activity_at: ago(h * 60), rev: 1, updated_at: ago(h * 60), status_read_age_min: slug === 'yarrow' ? 190 : 4 + gi % 6 };
  if (closed) return Object.assign(g, { state: gi % 2 ? 'stalled' : 'active', since_at: ago((gi % 2 ? 9 : 16) * D), restricted: true, comms: 'none' });
  Object.assign(g, {
    owner: lead, comms: 'open', actions: ['annotate', 'question', 'directive', 'dispatch', 'remind'],
    props: [P('mandate', '职能', name + '线的日常推进（虚构）', 1), P('cadence', '例会', '每周一', 1), P('channel', '频道', 'demo-' + slug, 1), P('seats', '席位数', String(3 + gi % 5), 1), P('budget_code', '预算码（隐藏属性）', 'demo-bc', 0, true)],
    numbers: [['本周产出', 2 + gi % 6, '件'], ['按期率', 72 + (gi * 7) % 27, '%'], ['在办', 3 + gi % 4, '项'], ['平均周期', 2 + gi % 5, '天']].map(([label, value, unit]) => ({ label, value, unit })),
  });
  return g;
});
const open = groups.filter(g => !g.restricted);
const ALL = ['annotate', 'question', 'directive', 'approve', 'reject', 'dispatch', 'remind'];

// goals: every third group leads one
open.filter((g, i) => i % 3 === 0).forEach((g, i) => {
  const late = i === 2, id = 'goal:demo-g' + (i + 1);
  objects.push({ id, type: 'goal', name: 'demo·' + g.name.slice(5) + '季度目标', state: late ? 'overdue' : 'active', group: g.id, owner: g.owner, priority: 'P' + (i % 3 + 1), due_at: ago(late ? 3 * D : -(20 + i) * D), since_at: ago((late ? 3 : 12 + i) * D), updated_at: ago(200 + i * 60), rev: 2, comms: 'open', actions: ALL.filter(a => a !== 'approve' && a !== 'reject'),
    props: [P('metric', '衡量', '完成率', 1), P('target', '目标值', (70 + i * 3) + '%', 1), P('current', '现值', (41 + i * 5) + '%', 1), P('source', '口径', '虚构数据', 0)], links: [{ rel: 'owned_by', to: g.owner }, { rel: 'led_by', to: g.id }] });
  ev(9 * D + i * 30, 'edit', id, '目标值调整', { actor: g.owner, prop: 'target', from: (65 + i * 3) + '%', to: (70 + i * 3) + '%' });
});
const goals = objects.filter(o => o.type === 'goal');
// tracked items: 1-3 per group, with the exceptional ones placed by hand
const EXC = { atlas: ['awaiting', 'error'], beacon: ['awaiting'], compass: ['stalled'], delta: ['error', 'overdue'], harbor: ['awaiting'], iris: ['overdue'], juniper: ['stalled', 'overdue'], lumen: ['awaiting'], nimbus: ['error'], pebble: ['stalled'], quartz: ['awaiting'], ripple: ['awaiting', 'awaiting'], tundra: ['overdue'], umbra: ['error'], willow: ['stalled'], xenon: ['overdue'] };
let n = 0;
open.forEach((g, gi) => {
  const exc = EXC[g.ref.slice(5)] || [], states = exc.concat(gi % 2 ? ['active', 'done'] : ['active']);
  states.forEach((state, k) => {
    n++; const id = 'track:demo-t' + String(n).padStart(2, '0'), name = TRACK[(gi * 2 + k) % TRACK.length], h = { awaiting: 2 + n % 30, error: 1 + n % 9, overdue: 20 + n * 3, stalled: 80 + n * 2, active: 10 + n, done: 3 + n % 12 }[state];
    const owner = people[(gi + k + 1) % people.length].id, goal = goals[gi % goals.length].id, pay = g.ref === 'demo-ripple' && k === 1;
    const o = { id, type: 'track', name: 'demo·' + g.name.slice(5) + (pay ? '付款申请' : name), state, group: g.id, owner, priority: 'P' + (state === 'active' || state === 'done' ? 3 : k + 1), since_at: ago(h * 60), due_at: ago(state === 'overdue' ? h * 60 : -(2 + n % 9) * D), updated_at: ago(Math.min(h * 60, 300 + n)), rev: 3, comms: 'open', actions: state === 'awaiting' ? ALL : ALL.filter(a => a !== 'approve' && a !== 'reject'),
      props: [P('stage', '阶段', ['立项', '执行', '验收'][n % 3], 1), P('effort', '投入', (1 + n % 5) + ' 人日', 1), P('channel', '频道', g.ref, 0), P('risk', '风险说明', state === 'error' ? '自动作业连续失败（虚构）' : '无', state === 'error'), P('trace_id', '追踪号（隐藏属性）', 'demo-trace-' + n, 0, true)],
      links: [{ rel: 'belongs_to', to: g.id }, { rel: 'serves', to: goal }, { rel: 'owned_by', to: owner }] };
    if (pay) o.category = 'payment';
    if (state === 'awaiting') o.ask = pay ? '付款类事项：只在财务系统内处理，本控制台不提供动作。' : '请董事长决定是否按此方案继续（虚构）。';
    if (state === 'error' || state === 'stalled' || state === 'overdue') { o.waiting_on = people[(gi + 5) % people.length].id; o.block = { error: '作业连续失败，等修复', stalled: '等上游材料', overdue: '验收人未回复' }[state]; o.blocked_at = ago(h * 60); }
    objects.push(o);
    ev(h * 60 + 6 * D, 'event', id, '立项', { actor: owner });
    ev(h * 60 + 2 * D, 'edit', id, '阶段推进', { actor: owner, prop: 'stage', from: '立项', to: '执行' });
    ev(h * 60, 'action', id, { awaiting: '提请董事长决定', error: '作业报错', overdue: '到期未交付', stalled: '最后一次进展', active: '进展更新', done: '验收通过' }[state], { actor: owner, prop: 'state', from: 'active', to: state });
  });
});
// deliverables
open.forEach((g, i) => {
  if (i % 3 === 2) return;
  const id = 'deliverable:demo-d' + String(i + 1).padStart(2, '0'), today = i % 2 === 0, at = today ? 40 + i * 14 : D + i * 60, track = objects.find(o => o.type === 'track' && o.group === g.id);
  objects.push({ id, type: 'deliverable', name: 'demo·' + g.name.slice(5) + OUTS[i % OUTS.length], state: 'done', group: g.id, owner: g.owner, since_at: ago(at), delivered_at: ago(at), updated_at: ago(at), rev: 1, comms: 'open', actions: ['annotate', 'question', 'directive'],
    props: [P('format', '格式', ['文档', '表格', '演示'][i % 3], 1), P('version', '版本', 'v' + (1 + i % 4), 1), P('pages', '页数', String(4 + i), 0)], links: [{ rel: 'produced_by', to: g.id }, { rel: 'owned_by', to: g.owner }].concat(track ? [{ rel: 'delivers', to: track.id }] : []) });
  ev(at, 'event', id, '交付', { actor: g.owner });
});
// one finished communication round, so a thread is visible without acting first
const th = objects.find(o => o.type === 'track' && o.state === 'error');
ev(300, 'comm', th.id, '先停掉自动重试，查清原因再恢复。', { role: 'chairman', actor: 'chairman', action: 'directive', thread: 'demo-thread-1' });
ev(296, 'exec', th.id, '已停用自动重试，分派给负责人排查。', { role: 'exec', actor: 'system', action: 'directive', thread: 'demo-thread-1' });
ev(210, 'receipt', th.id, '原因已定位：上游接口改了字段名，修复排在今天。', { role: 'receipt', actor: th.owner, action: 'directive', thread: 'demo-thread-1' });
groups.forEach(g => { if (!g.restricted) { g.links = [{ rel: 'led_by', to: g.owner }]; ev(Math.round((T0 - Date.parse(g.last_activity_at)) / 60000), 'event', g.id, '例行同步', { actor: g.owner }); } });
const world = { demo: true, note: 'Fictional data for the war room mock adapter. No real company, person or case.', company: '示例公司 demo', generated_at: ago(0),
  read_age_min: { overview: 3, anomalies: 3, blockers: 95, outputs: 12, goals: 140, groups: 30, group: 5, object: 6, events: 4, search: 40 }, domains, groups, objects, events: events.sort((a, b) => a.at < b.at ? 1 : -1) };
const text = JSON.stringify(world, null, 0).replace(/\},\{/g, '},\n{') + '\n';
if (process.argv.includes('--check')) { const same = fs.existsSync(OUT) && fs.readFileSync(OUT, 'utf8') === text; console.log('WARROOM-DEMO ' + (same ? 'PASS in step with its generator' : 'FAIL differs from its generator')); process.exit(same ? 0 : 1); }
fs.writeFileSync(OUT, text);
console.log('warroom-demo.json: ' + groups.length + ' groups, ' + objects.length + ' objects, ' + events.length + ' events, ' + Buffer.byteLength(text) + ' bytes');
