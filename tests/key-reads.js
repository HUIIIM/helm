// Key-read gate for the shortcut registry (#18 INT-1, #35, #36). Dependency-free (the repo has no package manifest): it
// tokenizes the code instead of parsing it. Strings, template text, comments and regex literals are recognised, so their
// contents are never read as code.
//
// Two layers, run by checkPage() over every inline <script> block (joined), with the union of their reports returned:
//   1. analyze(): token-level data flow.
//      - Function literals: declarations, function expressions and arrows (block or expression bodies) are modelled with
//        their parameters, body range and the name they are bound to.
//      - Keyboard sources: the handler of addEventListener('keydown'|'keyup'|'keypress', h) (an event type that is not a
//        literal counts as keyboard); x.onkey*/x['onkey*'] = h; { onkey*: h } (e.g. Object.assign); the global
//        event/window.event. h may be a function literal or a function name. A handler the gate cannot resolve (a member
//        reference, a listener object with handleEvent, a computed handler) is itself reported, and so is
//        setAttribute('onkey*', '...'), whose code is a string.
//      - Flow: events resolve lexically (a closure sees the outer event, a parameter of the same name shadows it), through
//        var/let/const aliases and calls to page functions (direct, .call, .apply). Any other use of an event (stored,
//        wrapped, returned, passed to an unknown function, a default parameter value) is an escape. So are `arguments` in a
//        function that receives an event, and a computed property read such as ev[P] or ev['ke'+'y'].
//      - Reads of key/code/keyCode/which: outside scDispatch, only a direct comparison with a named key of two or more
//        characters (a `code` must not name a printable key), or keyCode/which against the IME 229 guard. Inside
//        scDispatch, every name derived from a key read is tainted; none may be compared with a one-character literal or a
//        key number, or go through a regex, charCodeAt/match/search, switch, indexOf/includes on a literal, or a literal
//        lookup.
//      - Destructuring a key property out of an event, or in the parameter of a function that receives one, is reported.
//   2. patternLayer(): the #32 text patterns, unchanged, so the token layer can only add coverage.
//
// selfTest() runs every case in CASES (analyze) and PAGE_CASES (checkPage). Each case names the report kind it expects, so
// disabling any single rule above, either layer, or the block scan fails at least one case.
//
// Known limit: the flow does not follow an event through object properties or returned closures. Those uses are reported
// as escapes, so they fail closed, not open.
'use strict';
const PROPS = new Set(['key', 'code', 'keyCode', 'which']);
const CMP = new Set(['==', '===', '!=', '!==']);
const PRINTABLE_CODE = /^(?:Key[A-Z]|Digit\d|Numpad\d|Slash|Period|Comma|Semicolon|Quote|Backquote|Backslash|Minus|Equal|Bracket(?:Left|Right)|Space|IntlBackslash)$/;
const KEYWORDS_BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

function tokenize(src) {
  const toks = [];
  let i = 0;
  const n = src.length;
  const PUNCT = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>'];
  const regexAllowed = () => {
    const p = toks[toks.length - 1];
    if (!p) return true;
    if (p.t === 'num' || p.t === 'str' || p.t === 'tpl' || p.t === 're') return false;
    if (p.t === 'id') return KEYWORDS_BEFORE_REGEX.has(p.v);
    return !(p.v === ')' || p.v === ']' || p.v === '}');
  };
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); if (e < 0) throw new Error('unterminated comment at ' + i); i = e + 2; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1, v = '';
      while (j < n && src[j] !== c) { if (src[j] === '\\') { v += src[j + 1]; j += 2; } else { if (src[j] === '\n') throw new Error('unterminated string at ' + i); v += src[j++]; } }
      if (j >= n) throw new Error('unterminated string at ' + i);
      toks.push({ t: 'str', v, p: i }); i = j + 1; continue;
    }
    if (c === '`') {
      // template literal: text is skipped; each ${...} substitution is tokenized as code
      let j = i + 1;
      toks.push({ t: 'tpl', v: '`', p: i });
      while (j < n && src[j] !== '`') {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '$' && src[j + 1] === '{') {
          let d = 1, k = j + 2;
          while (k < n && d) { const ch = src[k]; if (ch === '{') d++; else if (ch === '}') d--; else if (ch === '"' || ch === "'" || ch === '`') { const q = ch; k++; while (k < n && src[k] !== q) { if (src[k] === '\\') k++; k++; } } if (d) k++; }
          for (const t of tokenize(src.slice(j + 2, k))) toks.push({ ...t, p: t.p + j + 2 });
          toks.push({ t: 'tpl', v: '`', p: k });
          j = k + 1; continue;
        }
        j++;
      }
      if (j >= n) throw new Error('unterminated template at ' + i);
      i = j + 1; continue;
    }
    if (c === '/' && regexAllowed()) {
      let j = i + 1, cls = false;
      while (j < n) { const ch = src[j]; if (ch === '\\') { j += 2; continue; } if (ch === '\n') throw new Error('unterminated regex at ' + i); if (cls) { if (ch === ']') cls = false; } else if (ch === '[') cls = true; else if (ch === '/') break; j++; }
      j++; while (j < n && /[a-z]/i.test(src[j])) j++;
      toks.push({ t: 're', v: src.slice(i, j), p: i }); i = j; continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1]))) { let j = i; while (j < n && /[0-9a-fA-FxXoObBn._eE]/.test(src[j])) j++; toks.push({ t: 'num', v: src.slice(i, j), p: i }); i = j; continue; }
    if (/[A-Za-z_$\u0080-￿]/.test(c)) { let j = i; while (j < n && /[\w$\u0080-￿]/.test(src[j])) j++; toks.push({ t: 'id', v: src.slice(i, j), p: i }); i = j; continue; }
    const op = PUNCT.find(o => src.startsWith(o, i));
    if (op) { toks.push({ t: 'p', v: op, p: i }); i += op.length; continue; }
    toks.push({ t: 'p', v: c, p: i }); i++;
  }
  return toks;
}

// index of the token that closes the bracket opened at `open`
function closer(toks, open) {
  const pair = { '(': ')', '[': ']', '{': '}' }[toks[open].v];
  let d = 0;
  for (let k = open; k < toks.length; k++) { if (toks[k].v === toks[open].v && toks[k].t === 'p') d++; else if (toks[k].v === pair && toks[k].t === 'p') { if (--d === 0) return k; } }
  return -1;
}

// token range [start, end] of the body of the function literal whose `function` keyword is at f
function fnBody(toks, f) {
  let k = f + 1;
  while (k < toks.length && toks[k].v !== '(') k++;
  const pc = closer(toks, k);
  if (pc < 0 || !toks[pc + 1] || toks[pc + 1].v !== '{') return null;
  return [pc + 1, closer(toks, pc + 1)];
}

// index of the token that opens the bracket closed at `close`
function opener(toks, close) {
  const pair = { ')': '(', ']': '[', '}': '{' }[toks[close].v];
  let d = 0;
  for (let k = close; k >= 0; k--) { if (toks[k].t !== 'p') continue; if (toks[k].v === toks[close].v) d++; else if (toks[k].v === pair && --d === 0) return k; }
  return -1;
}

function analyze(src) {
  const toks = tokenize(src);
  const errs = [];
  const at = k => src.slice(toks[k].p, toks[k].p + 60).replace(/\s+/g, ' ');
  const isP = (k, v) => toks[k] && toks[k].t === 'p' && toks[k].v === v;
  const isId = k => toks[k] && toks[k].t === 'id';

  // ---- every function literal: declarations, function expressions and arrow functions ----
  // { params: [name|null], body: [a, b] (exclusive), name: binding name or null }
  const fns = [];
  const paramList = (open, close) => { const out = []; let cur = null, d = 0; for (let j = open + 1; j < close; j++) { const t = toks[j]; if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) d++; else if (t.t === 'p' && [')', ']', '}'].includes(t.v)) d--; if (d === 0 && isP(j, ',')) { out.push(cur); cur = null; } else if (d === 0 && cur === null && t.t === 'id') cur = t.v; } out.push(cur); return out; };
  const bindingName = s => { // name a literal starting at token s is bound to: `NAME =`, `var NAME =`, `.NAME =`, `NAME:`
    if (isP(s - 1, '=') && isId(s - 2)) return toks[s - 2].v;
    if (isP(s - 1, ':') && (isId(s - 2) || (toks[s - 2] && toks[s - 2].t === 'str'))) return toks[s - 2].v;
    return null;
  };
  for (let k = 0; k < toks.length; k++) {
    if (toks[k].t === 'id' && toks[k].v === 'function') {
      let o = k + 1; const declName = isId(o) ? toks[o].v : null; if (declName) o++;
      if (!isP(o, '(')) continue;
      const c = closer(toks, o); if (c < 0 || !isP(c + 1, '{')) continue;
      fns.push({ params: paramList(o, c), body: [c + 1, closer(toks, c + 1)], name: declName || bindingName(k), start: k });
    } else if (isP(k, '=>')) {
      let ps, s;
      if (isId(k - 1)) { ps = [toks[k - 1].v]; s = k - 1; }
      else if (isP(k - 1, ')')) { const o = opener(toks, k - 1); if (o < 0) continue; ps = paramList(o, k - 1); s = o; }
      else continue;
      let body;
      if (isP(k + 1, '{')) body = [k + 1, closer(toks, k + 1)];
      else { let d = 0, e = k + 1; for (; e < toks.length; e++) { const t = toks[e]; if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) d++; else if (t.t === 'p' && [')', ']', '}'].includes(t.v)) { if (d === 0) break; d--; } else if (d === 0 && t.t === 'p' && [',', ';'].includes(t.v)) break; } body = [k, e]; }
      fns.push({ params: ps, body, name: bindingName(s), start: s, arrow: true });
    }
  }
  const byName = new Map();
  for (const f of fns) if (f.name) { if (!byName.has(f.name)) byName.set(f.name, []); byName.get(f.name).push(f); }
  const fnAt = k => fns.filter(f => f.start === k || (f.body[0] === k + 1 && false));
  const inside = (f, k) => k > f.body[0] && k < f.body[1];
  const containing = k => fns.filter(f => inside(f, k)).sort((x, y) => (x.body[1] - x.body[0]) - (y.body[1] - y.body[0]));
  for (const f of fns) { f.ev = new Set(); f.decl = new Set(f.params.filter(Boolean)); f.evPattern = false; }
  // parameter declarations are not uses; default-value expressions inside the parameter list are
  const inParams = new Set();
  for (const f of fns) { let d = 0, dflt = false; for (let j = f.start; j <= f.body[0]; j++) { const t = toks[j]; if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) d++; else if (t.t === 'p' && [')', ']', '}'].includes(t.v)) d--; if (d === 1 && isP(j, '=')) dflt = true; else if (d <= 1 && (isP(j, ',') || isP(j, ')'))) dflt = false; if (!dflt) inParams.add(j); } }
  const globalEv = new Set();

  // the function literal (or named functions) a handler expression starting at token h denotes
  const handlerFns = h => {
    const direct = fns.filter(f => f.start === h);
    if (direct.length) return direct;
    if (isId(h) && (isP(h + 1, ')') || isP(h + 1, ',') || isP(h + 1, ';') || isP(h + 1, '}'))) return byName.get(toks[h].v) || [];
    return [];
  };
  const markParam = (f, idx) => { if (idx >= f.params.length) return false; const n = f.params[idx]; if (n === null) { if (!f.evPattern) { f.evPattern = true; return true; } return false; } if (!f.ev.has(n)) { f.ev.add(n); return true; } return false; };
  // ---- keyboard listener roots ----
  const roots = [];
  for (let k = 0; k < toks.length - 3; k++) {
    if (toks[k].v === 'addEventListener' && isP(k + 1, '(')) {
      const c = closer(toks, k + 1); let comma = -1, d = 0;
      for (let j = k + 2; j < c; j++) { const t = toks[j]; if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) d++; else if (t.t === 'p' && [')', ']', '}'].includes(t.v)) d--; else if (d === 0 && isP(j, ',')) { comma = j; break; } }
      if (comma < 0) continue;
      const typeIsLiteral = comma === k + 3 && toks[k + 2].t === 'str';
      if (typeIsLiteral && !/^key/.test(toks[k + 2].v)) continue; // a non-keyboard event such as 'storage' or 'input'
      const hs = handlerFns(comma + 1);                              // 'keydown' etc., or a type the gate cannot read
      if (hs.length) roots.push(...hs); else errs.push('keyboard listener the gate cannot follow (member reference, listener object, computed handler): ' + at(comma + 1));
    } else if ((toks[k].t === 'id' || toks[k].t === 'str') && /^onkey(?:down|up|press)$/.test(toks[k].v) && (isP(k + 1, '=') || isP(k + 1, ':') || (isP(k + 1, ']') && isP(k + 2, '=')))) {
      // x.onkeydown = h, x['onkeydown'] = h, { onkeydown: h } (e.g. Object.assign)
      const h = isP(k + 1, ']') ? k + 3 : k + 2;
      if (isP(k + 1, ':') && !(isP(k - 1, '{') || isP(k - 1, ','))) continue;
      const hs = handlerFns(h);
      if (hs.length) roots.push(...hs); else errs.push('keyboard listener the gate cannot follow (member reference, listener object, computed handler): ' + at(h));
    } else if (toks[k].v === 'setAttribute' && isP(k + 1, '(') && toks[k + 2] && toks[k + 2].t === 'str' && /^onkey/i.test(toks[k + 2].v)) {
      errs.push('inline keyboard handler attribute (code in a string the gate cannot read): ' + at(k));
    }
  }
  for (const f of roots) markParam(f, 0);

  // is the identifier at k (not a property name) a keyboard event here? resolved lexically
  const notProp = k => !(isP(k - 1, '.') && !(toks[k - 2] && toks[k - 2].v === 'window'));
  const isEvTok = k => {
    if (!isId(k) || !notProp(k) || inParams.has(k)) return false;
    const n = toks[k].v;
    for (const f of containing(k)) if (f.decl.has(n)) return f.ev.has(n);
    return n === 'event' || globalEv.has(n);
  };
  const escapes = new Set();
  // ---- propagate through aliases and calls until nothing changes ----
  for (let changed = true; changed;) {
    changed = false;
    for (let k = 0; k < toks.length; k++) {
      if (!isEvTok(k)) continue;
      const next = toks[k + 1], prev = toks[k - 1];
      if (next && next.t === 'p' && (next.v === '.' || next.v === '[' || next.v === '?.')) continue;          // member access: reads are checked below
      if (isP(k + 1, '=')) continue;                                                                          // an assignment target, not a use
      // `window.event` is the same global event: classify the whole expression
      const s0 = (toks[k].v === 'event' && isP(k - 1, '.') && toks[k - 2] && toks[k - 2].v === 'window') ? k - 2 : k;
      // `{ ..key.. } = ev` is reported as destructuring below
      if (isP(s0 - 1, '=') && isP(s0 - 2, '}')) continue;
      // `var/let/const x = ev` declares an alias in the innermost function
      if (isP(s0 - 1, '=') && isId(s0 - 2) && toks[s0 - 3] && ['var', 'let', 'const'].includes(toks[s0 - 3].v) && next && [';', ',', ')', '}'].includes(next.v)) {
        const f = containing(k)[0]; const n = toks[s0 - 2].v;
        if (f) { f.decl.add(n); if (!f.ev.has(n)) { f.ev.add(n); changed = true; } } else if (!globalEv.has(n)) { globalEv.add(n); changed = true; }
        continue;
      }
      // a call argument: fn(..ev..), fn.call(this, ..ev..), fn.apply(this, [..ev..])
      if (prev && (prev.v === '(' || prev.v === ',' || prev.v === '[') && next && (next.v === ',' || next.v === ')' || next.v === ']')) {
        let o = k - 1; let idx = 0, d = 0;
        for (; o >= 0; o--) { const t = toks[o]; if (t.t === 'p' && [')', ']', '}'].includes(t.v)) d++; else if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) { if (d === 0) break; d--; } else if (d === 0 && isP(o, ',')) idx++; }
        if (isP(o, '(') && isId(o - 1)) {
          let callee = o - 1, shift = 0;
          if ((toks[callee].v === 'call') && isP(callee - 1, '.') && isId(callee - 2)) { callee -= 2; shift = 1; }
          const targets = isP(callee - 1, '.') ? [] : (byName.get(toks[callee].v) || []);
          if (targets.length && idx - shift >= 0) { for (const f of targets) if (markParam(f, idx - shift)) changed = true; continue; }
        }
        if (isP(o, '[') && isP(o - 1, ',') ) { // fn.apply(this, [ ..ev.. ])
          const po = (() => { let d2 = 0; for (let q = o - 2; q >= 0; q--) { const t = toks[q]; if (t.t === 'p' && [')', ']', '}'].includes(t.v)) d2++; else if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) { if (d2 === 0) return q; d2--; } } return -1; })();
          if (po > 2 && toks[po - 1].v === 'apply' && isP(po - 2, '.') && isId(po - 3) && !isP(po - 4, '.')) { const targets = byName.get(toks[po - 3].v) || []; if (targets.length) { for (const f of targets) if (markParam(f, idx)) changed = true; continue; } }
        }
      }
      escapes.add(k);
    }
  }
  for (const f of fns) {
    if (!f.ev.size && !f.evPattern) continue;
    for (let k = f.body[0] + 1; k < f.body[1]; k++) if (toks[k].v === 'arguments' && isId(k) && !isP(k - 1, '.') && containing(k).filter(g => !g.arrow)[0] === f) errs.push('keyboard event read through arguments: ' + at(k));
  }
  for (const k of escapes) if (isEvTok(k)) errs.push('keyboard event escapes the gate (stored, wrapped or passed where it cannot be followed): ' + at(k));

  // ---- the registry dispatcher ----
  const disp = (byName.get('scDispatch') || [])[0];
  if (!disp) errs.push('registry dispatcher function scDispatch not found');
  const inDisp = k => disp && inside(disp, k);

  // ---- every key read: start token (event), property, end token ----
  const reads = [];
  for (let k = 1; k < toks.length - 1; k++) {
    const t = toks[k];
    if ((t.v === '.' || t.v === '?.') && isId(k + 1) && PROPS.has(toks[k + 1].v) && isEvTok(k - 1)) {
      let s = k - 1; while (s >= 2 && isP(s - 1, '.') && isId(s - 2)) s -= 2;
      reads.push({ s, prop: toks[k + 1].v, e: k + 1 });
    } else if (isP(k, '[') && toks[k + 1].t === 'str' && PROPS.has(toks[k + 1].v) && isP(k + 2, ']') && isEvTok(k - 1)) {
      let s = k - 1; while (s >= 2 && isP(s - 1, '.') && isId(s - 2)) s -= 2;
      reads.push({ s, prop: toks[k + 1].v, e: k + 2 });
    } else if (isP(k, '[') && isEvTok(k - 1) && !(toks[k + 1].t === 'str' && isP(k + 2, ']'))) {
      errs.push('computed property read on a keyboard event: ' + at(k - 1));
    }
  }
  const after = e => (isP(e + 1, '.') && toks[e + 2] && /^to(?:Lower|Upper)Case$/.test(toks[e + 2].v) && isP(e + 3, '(') && isP(e + 4, ')')) ? e + 5 : e + 1;
  const comparedWith = (s, e) => {
    const a = after(e);
    if (toks[a] && toks[a].t === 'p' && CMP.has(toks[a].v) && toks[a + 1] && (toks[a + 1].t === 'str' || toks[a + 1].t === 'num')) return toks[a + 1];
    if (toks[s - 1] && toks[s - 1].t === 'p' && CMP.has(toks[s - 1].v) && toks[s - 2] && (toks[s - 2].t === 'str' || toks[s - 2].t === 'num') && !isP(s - 3, '.')) return toks[s - 2];
    return null;
  };
  const named = (prop, lit) => {
    if (!lit) return false;
    if (prop === 'keyCode' || prop === 'which') return lit.t === 'num' && lit.v === '229';
    if (lit.t !== 'str' || [...lit.v].length < 2) return false;
    return !(prop === 'code' && PRINTABLE_CODE.test(lit.v));
  };
  const singleCharOrNumber = lit => lit && ((lit.t === 'str' && [...lit.v].length === 1) || (lit.t === 'num' && lit.v !== '229'));

  for (const r of reads) {
    const lit = comparedWith(r.s, r.e);
    if (inDisp(r.s)) {
      if (singleCharOrNumber(lit) || (r.prop === 'code' && lit && lit.t === 'str' && PRINTABLE_CODE.test(lit.v))) errs.push('dispatcher tests a key itself: ' + at(r.s));
      continue;
    }
    if (!named(r.prop, lit)) errs.push('stray key read outside the registry dispatcher: ' + at(r.s));
  }

  // ---- inside the dispatcher: every name derived from a key read is tainted; none may be tested against a key ----
  const taint = new Set();
  if (disp) {
    const readStarts = new Set(reads.filter(r => inDisp(r.s)).map(r => r.s));
    for (let changed = true; changed;) {
      changed = false;
      for (let k = disp.body[0] + 1; k < disp.body[1]; k++) {
        if (!(isP(k, '=') && isId(k - 1) && !isP(k - 2, '.'))) continue;
        let d = 0, hit = false;
        for (let j = k + 1; j < disp.body[1]; j++) { const t = toks[j]; if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) d++; else if (t.t === 'p' && [')', ']', '}'].includes(t.v)) { if (d === 0) break; d--; } else if (d === 0 && t.t === 'p' && [';', ','].includes(t.v)) break; if (readStarts.has(j) || (isId(j) && taint.has(t.v) && !isP(j - 1, '.'))) hit = true; }
        if (hit && !taint.has(toks[k - 1].v)) { taint.add(toks[k - 1].v); changed = true; }
      }
    }
    for (let k = disp.body[0] + 1; k < disp.body[1]; k++) {
      if (!isId(k) || !taint.has(toks[k].v) || isP(k - 1, '.') || (isP(k + 1, '=') )) continue;
      const lit = comparedWith(k, k), a = after(k);
      const bad = singleCharOrNumber(lit)
        || (isP(a, '.') && toks[a + 1] && /^(?:charCodeAt|codePointAt|match|matchAll|search)$/.test(toks[a + 1].v))
        || (isP(k - 1, '(') && toks[k - 2] && /^(?:test|exec)$/.test(toks[k - 2].v) && isP(k - 3, '.'))
        || (isP(k - 1, '(') && toks[k - 2] && toks[k - 2].v === 'switch')
        || (isP(k - 1, '(') && toks[k - 2] && /^(?:indexOf|includes)$/.test(toks[k - 2].v) && isP(k - 3, '.') && toks[k - 4] && toks[k - 4].t === 'str')
        || (isP(k - 1, '[') && isP(k + 1, ']') && (isP(k - 2, '}') || isP(k - 2, ')')));
      if (bad) errs.push('dispatcher tests a key itself: ' + at(k));
    }
  }

  // ---- destructuring a key property out of an event, or as a parameter of a function that receives one ----
  for (let k = 0; k < toks.length; k++) {
    if (!isP(k, '{')) continue;
    const c = closer(toks, k); if (c < 0) continue;
    const fromEvent = isP(c + 1, '=') && isEvTok(c + 2);
    const asParam = fns.some(f => f.evPattern && k > f.start && k < f.body[0]);
    if (!fromEvent && !asParam) continue;
    let d = 0;
    for (let j = k + 1; j < c; j++) {
      const v = toks[j].v;
      if (['{', '[', '('].includes(v) && toks[j].t === 'p') d++; else if (['}', ']', ')'].includes(v) && toks[j].t === 'p') d--;
      if (d === 0 && (toks[j].t === 'id' || toks[j].t === 'str') && PROPS.has(toks[j].v) && [',', '{'].includes(toks[j - 1].v) && toks[j + 1] && [',', '}', ':', '='].includes(toks[j + 1].v)) errs.push('key property destructured: ' + at(k));
    }
  }
  const events = new Set(['event', ...globalEv]); for (const f of fns) for (const n of f.ev) events.add(n);
  return { errs: [...new Set(errs)], reads: reads.length, aliases: [...taint], events: [...events], roots: roots.length, tokens: toks.length };
}

// Second layer: the #32 text patterns, kept as they were and run over the same source. The union of both layers is
// reported, so the token-level gate can only add coverage, never lose what the patterns already caught.
function patternLayer(src) {
  let aliasScan = src;
  const di = src.indexOf('function scDispatch(');
  if (di >= 0) { const body = (() => { let d = 0, q = null, i = src.indexOf('{', di); for (let j = i; j < src.length; j++) { const c = src[j]; if (q) { if (c === '\\') j++; else if (c === q) q = null; continue; } if (c === "'" || c === '"' || c === '`') q = c; else if (c === '{') d++; else if (c === '}' && --d === 0) return src.slice(di, j + 1); } return ''; })(); aliasScan = src.replace(body, ''); }
  const ONE = `(['"\`])[^'"\`\\\\]\\1`;
  const aliases = [...aliasScan.matchAll(/(?:\b(?:var|let|const)\s+|,\s*)(\w+)\s*=\s*\w+\.key\b(?!\s*[!=]=)/g)].map(m => m[1]);
  const keyExpr = '(?:\\b(?:\\w+\\.)+key\\b' + (aliases.length ? '|\\b(?:' + aliases.join('|') + ')\\b' : '') + ')(?:\\.to(?:Lower|Upper)Case\\(\\))?';
  const pats = [
    new RegExp(keyExpr + '\\s*[!=]==?\\s*' + ONE, 'g'),
    new RegExp(ONE + '\\s*[!=]==?\\s*' + keyExpr, 'g'),
    /\b\w+\.(?:keyCode|which)\s*[!=]==?\s*(?!229\b)\d+/g,
    /\b\d+\s*[!=]==?\s*\w+\.(?:keyCode|which)\b/g,
    /\b\w+\.code\s*[!=]==?\s*(['"`])(?:Key[A-Z]|Digit\d|Slash|Period|Comma|Semicolon|Quote|Backquote|Backslash|Minus|Equal|Bracket(?:Left|Right))\1/g,
    new RegExp('switch\\s*\\(\\s*(?:' + keyExpr + '|\\b\\w+\\.(?:code|keyCode|which))\\s*\\)', 'g'),
    new RegExp('\\.(?:indexOf|includes)\\(\\s*' + keyExpr + '\\s*\\)', 'g'),
  ];
  return pats.flatMap(re => src.match(re) || []).map(m => 'pattern layer: ' + m);
}

// Both layers over every inline <script> block of the page (joined, so a handler in one block can reach a function in another).
function checkPage(blocks) {
  const src = blocks.join('\n;\n');
  let errs;
  try { errs = analyze(src).errs; } catch (e) { errs = ['key-read gate could not tokenize the inline script: ' + e.message]; }
  return [...errs, ...patternLayer(src)];
}

// Self-test: each known evasion must produce the named kind of report, and each legitimate form must produce none.
// Run by tests/node-check.js. Kinds: D = dispatcher tests a key itself, S = stray key read, E = event escapes,
// X = key property destructured, U = listener the gate cannot follow, I = inline handler attribute, A = arguments,
// C = computed property read, P = pattern layer (page cases only), '' = no report. Each case pins one rule: disabling that rule changes the kind or
// removes the report, so the case fails.
const DISP = "function scDispatch(ev,inField){var k=ev.key||'';var mod=ev.ctrlKey;var name=mod?(k.length===1?'mod+'+k.toLowerCase():null):(k==='Escape'?'escape':(k.length===1?k.toLowerCase():null));return name}";
const LISTEN = body => "document.addEventListener('keydown',function(ev){if(ev.isComposing||ev.keyCode===229)return;scDispatch(ev,false);" + body + "});";
const H = (body, disp) => (disp || DISP) + LISTEN(body);
const D = edit => DISP.replace('var mod', edit + 'var mod');
const KIND = { D: /^dispatcher tests a key itself/, S: /^stray key read outside/, E: /^keyboard event escapes/, X: /^key property destructured/, U: /^keyboard listener the gate cannot follow/, I: /^inline keyboard handler attribute/, A: /^keyboard event read through arguments/, C: /^computed property read on a keyboard event/, P: /^pattern layer:/ };
const CASES = [
  // [name, source, expected kinds (every listed kind must appear, and no other kind)]
  ['named keys, 229 guard and dispatcher normalisation pass', H("if(ev.key==='Escape'){}if('Enter'===ev.key){}var n=ev.key==='ArrowDown'?1:0;"), ''],
  ['storage listener comparing StorageEvent.key passes', DISP + LISTEN('') + "window.addEventListener('storage',function(ev){if(ev.key!==SOME_KEY)return;});", ''],
  ['seat data with a key field passes', H('') + "var SEATS=[{key:'dev'}];function seatName(key){for(var i=0;i<SEATS.length;i++){if(SEATS[i].key===key)return i}}", ''],
  ['non-key listener with its own event passes', H('') + "document.body.addEventListener('input',function(ev){var v=ev.target.value;});", ''],
  ['click handler with a parameter named event passes', H('') + "document.body.addEventListener('click',function(event){event.preventDefault();});", ''],
  ['regex and comments are not code', H("var r=/ev.key==='q'/;/* ev.key==='q' */// ev.key==='q'\n"), ''],
  ['direct single-key comparison', H("if(ev.key==='q'){}"), 'S'],
  ['reversed operands', H("if('q'===ev.key){}"), 'S'],
  ['case folding', H("if(ev.key.toLowerCase()==='q'){}"), 'S'],
  ['keyCode other than 229', H("if(ev.keyCode===81){}"), 'S'],
  ['code naming a printable key', H("if(ev.code==='KeyQ'){}"), 'S'],
  ['switch on the key', H("switch(ev.key){case 'q':break}"), 'S'],
  ['indexOf on the key', H("if('qw'.indexOf(ev.key)>=0){}"), 'S'],
  ['#35-1 alias by plain assignment', H("var kk;kk=ev.key;if(kk==='q'){}"), 'S'],
  ['alias by declaration', H("var kk=ev.key;if(kk==='q'){}"), 'S'],
  ['#35-2 destructuring', H("var {key}=ev;if(key==='q'){}"), 'X'],
  ['#35-2 destructuring with rename', H("const {key:kk}=ev;if(kk==='q'){}"), 'X'],
  ['#35-3 regex test', H("if(/^q$/.test(ev.key)){}"), 'S'],
  ['#35-4 bracket access', H("if(ev['key']==='q'){}"), 'S'],
  ['#35-5 object map', H("({q:function(){}})[ev.key];"), 'S'],
  ['#35-6 charCodeAt', H("if(ev.key.charCodeAt(0)===113){}"), 'S'],
  ['#35-7 dispatcher alias compared with one character', H('', D("if(k==='q'){}")), 'D'],
  ['dispatcher read compared with one character', H('', D("if(ev.key==='q'){}")), 'D'],
  ['#36 dispatcher alias run through charCodeAt', H('', D("if(k.charCodeAt(0)===113){}")), 'D'],
  ['#36 dispatcher derived name compared with one character', H('', DISP.replace('return name}', "if(name==='q'){}return name}")), 'D'],
  ['helper function handed the event', "function sneak(x){return x.key==='q'}" + H("sneak(ev);"), 'S'],
  ['destructured parameter of a helper', "function sneak({key}){return key==='q'}" + H("sneak(ev);"), 'X'],
  ['global event assigned to a name', H('') + "function f(){var e2=window.event;if(e2.key==='q'){}}", 'S'],
  ['key read inside a template substitution', H("var s=`${ev.key}`;"), 'S'],
  ['#36 arrow keydown listener', DISP + "document.addEventListener('keydown',ev=>{if(ev.key==='q'){}});", 'S'],
  ['#36 named listener reference', DISP + "function qh(ev){if(ev.key==='q'){}}document.addEventListener('keydown',qh);", 'S'],
  ['#36 onkeydown property handler', DISP + "document.onkeydown=function(e){if(e.key==='q'){}};", 'S'],
  ['#36 event type held in a variable', DISP + "var T='keydown';document.addEventListener(T,function(ev){if(ev.key==='q'){}});", 'S'],
  ['#36 arrow helper handed the event', "var sneak=x=>x.key==='q';" + H("sneak(ev);"), 'S'],
  ['#36 function-expression helper via .call', "var qc=function(x){return x.key==='q'};" + H("qc.call(null,ev);"), 'S'],
  ['#36 helper via .apply', "var qa=function(x){return x.key==='q'};" + H("qa.apply(null,[ev]);"), 'S'],
  ['#36 event wrapped in an object', "function qq(o){return o}" + H("qq({e:ev});"), 'E'],
  ['#36 event passed to an unknown method', H("console.log(ev);"), 'E'],
  ['#36 nested non-key listener reading the outer event', H("document.body.addEventListener('input',function(){if(ev.key==='q'){}});"), 'S'],
  ['dispatcher switch on a derived name', H('', DISP.replace('return name}', "switch(name){case 'q':break}return name}")), 'D'],
  ['dispatcher regex test on a derived name', H('', DISP.replace('return name}', "if(/^q$/.test(name)){}return name}")), 'D'],
  ['dispatcher regex exec on a derived name', H('', DISP.replace('return name}', "if(/^q$/.exec(name)){}return name}")), 'D'],
  ['dispatcher literal lookup on a derived name', H('', DISP.replace('return name}', "({q:1})[name];return name}")), 'D'],
  ['member-reference listener', H('') + "var HQ={h:function(e){if(/^q$/.test(e.key)){}}};document.addEventListener('keydown',HQ.h);", 'U'],
  ['listeners registered from an array', H('') + "[['keydown',function(e){if(e['key']==='q'){}}]].forEach(function(x){document.addEventListener(x[0],x[1])});", 'U'],
  ['handleEvent listener object', H('') + "document.addEventListener('keydown',{handleEvent:function(e){if(e.key==='q'){}}});", 'U'],
  ["window['onkeydown'] handler", H('') + "window['onkeydown']=function(e){({q:1})[e.key]};", 'S'],
  ['Object.assign onkeydown handler', H('') + "Object.assign(document,{onkeydown:function(e){if(/^q$/.test(e.key)){}}});", 'S'],
  ['setAttribute onkeydown string handler', H('') + "document.body.setAttribute('onkeydown','if(event.key===\\'q\\'){}');", 'I'],
  ['arguments[0] inside a listener', H("var a=arguments[0];if(/^q$/.test(a.key)){}"), 'A'],
  ['default parameter holding the event', "function dq(x=ev){return x}" + H("var dq2=function(x=ev){return x.key==='q'};dq2();"), 'E'],
  ['computed property name from a variable', H("var P='key';if(ev[P]==='q'){}"), 'C'],
  ['computed property name built from parts', H("if(ev['ke'+'y']==='q'){}"), 'C'],
];
// Page cases run checkPage, i.e. both layers over every inline block: they pin the block scan and the union of the layers.
const PAGE_CASES = [
  ['clean page in two blocks', [H(''), "document.body.addEventListener('click',function(e){e.preventDefault();});"], ''],
  ['stray read in a second inline block (block scan)', [H(''), "document.addEventListener('keydown',function(ev){if(ev.key==='q'){}});"], 'SP'],
  ['route only the pattern layer sees (pattern layer kept)', [H(''), "document.body.addEventListener('click',function(e){if(e.key==='q'){}});"], 'P'],
  ['route only the token layer sees (token layer kept)', [H('', D("if(k==='q'){}"))], 'D'],
];
function selfTest() {
  const fails = [];
  for (const [name, src, expect] of CASES) {
    let errs;
    try { errs = analyze(src).errs; } catch (e) { fails.push(name + ': threw ' + e.message); continue; }
    const got = Object.keys(KIND).filter(k => errs.some(e => KIND[k].test(e))).join('');
    const other = errs.filter(e => !Object.values(KIND).some(re => re.test(e)));
    if (got !== expect || other.length) fails.push(name + ': expected ' + (expect || 'no report') + ', got ' + (got || 'none') + (other.length ? ' + ' + other.join('; ') : ''));
  }
  for (const [name, blocks, expect] of PAGE_CASES) {
    const errs = checkPage(blocks);
    const got = Object.keys(KIND).filter(k => errs.some(e => KIND[k].test(e))).join('');
    const other = errs.filter(e => !Object.values(KIND).some(re => re.test(e)));
    if (got !== expect || other.length) fails.push('page: ' + name + ': expected ' + (expect || 'no report') + ', got ' + (got || 'none') + (other.length ? ' + ' + other.join('; ') : ''));
  }
  return { cases: CASES.length + PAGE_CASES.length, fails };
}

module.exports = { tokenize, analyze, patternLayer, checkPage, selfTest };
