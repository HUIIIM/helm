'use strict';
/* Question -> cited facts. Retrieval is lexical and the answer is extractive: each line restates one object or one
 * event, so there is no step that could invent a fact. No language model is called. */
const P = require('./policy');
const M = require('./object-model');
const { HelmError, onlyKeys, parseTime } = require('./util');
const { createLedger } = require('./citations');
const { requireAiView } = require('./gateway');
const { CLASSES, anomalyIndex } = require('./alerts');

const TYPE_LABEL = { group: '组', person: '人员', goal: '目标', tracked_item: '跟踪项', deliverable: '交付物', task: '任务' };
const STATE_LABEL = {
  active: '活跃', idle: '空闲', blocked: '受阻', offline: '离线', away: '暂离', inactive: '停用', proposed: '提议中', paused: '暂停', achieved: '已达成', abandoned: '已放弃',
  open: '未结', watching: '观察中', awaiting_chairman: '等董事长', closed: '已结', draft: '草稿', in_review: '待审', delivered: '已交付', rejected: '已驳回',
  queued: '排队中', dispatched: '已派出', in_progress: '进行中', done: '已完成', cancelled: '已取消', unknown: '未知'
};
const KIND_LABEL = { dispatch: '派工', reply: '回件', naming: '命名', deployment: '部署', decision: '决定', state_change: '状态变化', communication: '沟通', unknown: '未知事件' };
const HIT_LABEL = { awaiting_chairman: '等董事长', overdue: '已逾期', errored: '出错', stalled: '停滞' };
/* Question wording that carries no subject. */
const STOP = /请问|现在|目前|如何|怎么样|怎样|怎么|什么|哪些|哪个|有没有|是否|多少|情况|进展|进度|告诉我|一下|有关|关于|对象|吗|呢|的|了|是|有|在|和|与/g;
const STOP_WORDS = new Set(['the', 'is', 'are', 'of', 'what', 'which', 'how', 'and', 'or', 'to', 'in', 'on', 'for', 'about', 'status', 'an', 'do', 'does', 'any', 'there']);

function tokens(text) {
  const t = text.normalize('NFKC').toLowerCase().replace(STOP, ' '), out = new Set();
  for (const w of t.match(/[a-z0-9]+/g) || []) if (w.length > 1 && !STOP_WORDS.has(w)) out.add(w);
  for (const run of t.match(/\p{Script=Han}+/gu) || []) for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2));
  return out;
}

function hitLabels(gw, now) {
  const m = new Map();
  for (const cls of CLASSES) for (const h of anomalyIndex(cls, gw, now).entries) m.set(h.object_ref, [...(m.get(h.object_ref) || []), HIT_LABEL[cls]]);
  return m;
}

function buildIndex(gw, now) {
  const labels = hitLabels(gw, now), docs = [];
  for (const o of gw.objects) docs.push({ object: o, labels: labels.get(o.id) || [], terms: tokens([o.id, o.number, TYPE_LABEL[o.type], ...M.groupsOf(o), o.display_name, ...(o.keywords || []), o.state, STATE_LABEL[o.state], ...(labels.get(o.id) || [])].filter(Boolean).join(' ')) });
  for (const e of gw.events) { const about = e.object_refs.map(gw.get); docs.push({ event: e, object: about[0], terms: tokens([...about.map(M.nameOf), e.kind, KIND_LABEL[e.kind], e.summary].filter(Boolean).join(' ')) }); }
  return docs;
}

function sentence(d) {
  const o = d.object, name = M.nameOf(o);
  if (d.event) return name + '：' + KIND_LABEL[d.event.kind] + (d.event.summary ? '，' + d.event.summary : '') + '（事件，' + d.event.at + '）';
  return name + '：' + [...new Set([STATE_LABEL[o.state], ...d.labels])].join('、') + '（截至 ' + o.as_of + '）';
}
/* Between equal matches: the object itself, then what happened to it, then that someone spoke about it. */
const rank = d => !d.event ? 0 : d.event.kind === 'communication' ? 2 : 1;
const moment = d => parseTime(d.event ? d.event.at : d.object.last_activity_at || d.object.as_of);

function checkQuestion(q) {
  if (typeof q !== 'string' || !q.trim() || q.length > 500) throw new HelmError(400, 'BAD_INPUT', 'question must be 1 to 500 characters');
}
/* All matches, best first. Saved searches rerun this same function. */
function retrieve(question, gw, now) {
  requireAiView(gw);
  const asked = [...tokens(question)], docs = buildIndex(gw, now);
  const weight = new Map(asked.map(t => [t, Math.log(1 + docs.length / (docs.filter(d => d.terms.has(t)).length || 0.5))]));
  const total = asked.reduce((s, t) => s + weight.get(t), 0);
  const matches = docs.map(d => ({ d, score: total ? asked.reduce((s, t) => s + (d.terms.has(t) ? weight.get(t) : 0), 0) / total : 0 }))
    .filter(x => x.score >= P.QUERY_MIN_COVERAGE)
    .sort((a, b) => b.score - a.score || rank(a.d) - rank(b.d) || moment(b.d) - moment(a.d));
  return { asked, matches };
}

function runQuery(input, gw, now) {
  onlyKeys(input, ['question'], 'body');
  checkQuestion(input.question);
  const { asked, matches } = retrieve(input.question, gw, now), found = matches.slice(0, P.QUERY_MAX_CLAIMS), ledger = createLedger(gw);
  const claims = found.map(({ d }) => ({ text: sentence(d), cites: [d.event ? ledger.event(d.event) : ledger.object(d.object)] }));
  const seen = new Set(found.flatMap(x => asked.filter(t => x.d.terms.has(t))));
  return {
    endpoint: 'query', question: input.question, grounded: claims.length > 0,
    answer: claims.length ? claims.map(c => c.text + ' [' + c.cites.join('][') + ']').join('\n') : P.NO_EVIDENCE,
    claims,
    objects: [...new Set(found.map(x => x.d.object))].map(o => ({ object_ref: o.id, type: o.type, groups: M.groupsOf(o), display_name: o.display_name || null, state: o.state, as_of: o.as_of })),
    unmatched_terms: asked.filter(t => !seen.has(t)),
    citations: ledger.list,
    visibility: ledger.visibility(['ai', 'object'], claims.length ? [] : gw.objects)
  };
}

module.exports = { runQuery, retrieve, checkQuestion, tokens, STATE_LABEL };
