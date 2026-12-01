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
//        reference, a listener object with handleEvent, a computed handler, spread arguments) is itself reported, and so
//        are addEventListener reached any other way than a direct call (x['addEventListener'](...), .call, a stored
//        reference) and setAttribute('onkey*', '...'), whose code is a string.
//      - Flow: events resolve lexically (a closure sees the outer event, a parameter of the same name shadows it), through
//        var/let/const aliases and calls to page functions (direct, .call, .apply). Any other use of an event (stored,
//        wrapped, returned, passed to an unknown function, a default parameter value) is an escape. So are `arguments` in a
//        function that receives an event, and a computed property read such as ev[P] or ev['ke'+'y'].
//      - Reads of key/code/keyCode/which outside scDispatch: only a direct comparison with a named key of two or more
//        characters (a `code` must not name a printable key), or keyCode/which against the IME 229 guard.
//      - Inside scDispatch: an allow-list for every key-derived value (see the section below).
//      - Destructuring a key property out of an event, or in the parameter of a function that receives one, is reported.
//      - The registry is frozen at load: rebinding SHORTCUTS, SC_ACTIONS or scFreeze (assignment, window property,
//        redeclaration, a parameter, a string naming it) or replacing Object.freeze is reported.
//   2. patternLayer(): the #32 text patterns, unchanged, so the token layer can only add coverage.
//
// selfTest() runs every case in CASES (analyze) and PAGE_CASES (checkPage). Each case names the report kind it expects, so
// disabling any single rule above, widening any allow-list entry, or dropping either layer or the block scan fails at
// least one case. Every case embeds a dispatcher of the production shape, so over-tightening fails too.
//
// Known limits: the flow does not follow an event through object properties or returned closures; those uses are
// reported as escapes, so they fail closed. Property names built at run time ('add'+'EventListener', 'on'+'keydown') are
// not recognised.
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
  for (let k = 0; k < toks.length; k++) {
    if (toks[k].v === 'addEventListener' && (toks[k].t === 'str' || (toks[k].t === 'id' && !isP(k + 1, '(')))) {
      // x['addEventListener'](...), EventTarget.prototype.addEventListener.call(...), var f = x.addEventListener, ...
      errs.push('keyboard listener the gate cannot follow (addEventListener reached indirectly): ' + at(k));
    } else if (toks[k].v === 'addEventListener' && isP(k + 1, '(')) {
      const c = closer(toks, k + 1); let comma = -1, d = 0;
      for (let j = k + 2; j < c; j++) { const t = toks[j]; if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) d++; else if (t.t === 'p' && [')', ']', '}'].includes(t.v)) d--; else if (d === 0 && isP(j, ',')) { comma = j; break; } }
      if (comma < 0) { errs.push('keyboard listener the gate cannot follow (arguments it cannot read): ' + at(k)); continue; }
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

  for (const r of reads) {
    const lit = comparedWith(r.s, r.e);
    if (inDisp(r.s)) continue; // checked by the allow-list below
    if (!named(r.prop, lit)) errs.push('stray key read outside the registry dispatcher: ' + at(r.s));
  }

  // ---- key-derived values: an allow-list (#35) ----
  // Seeds are the key reads inside scDispatch (only `key` may be read there). A name assigned from a seed or from another
  // derived name is derived too, in its own lexical scope, wherever it is: a global such as scPrefix is followed into every
  // function. A derived name is raw when every assignment to it is one read or raw name, optionally through
  // toLowerCase()/toUpperCase() or `|| ''`; otherwise (a concatenation, a ternary, ...) it is built. Every use of a read or
  // derived name must be one of:
  //   - .length;
  //   - a statement-level assignment to a plain name, possibly through ternary branches and concatenation with string
  //     literals and other derived values;
  //   - a truthiness test: !v, v && ..., v ? ... : ..., if (v);
  //   - a comparison with a registry entry's keys (x.keys, x the first parameter of a SHORTCUTS.some/filter/find/...
//     callback; inside scDispatch that entry's keys may be used for nothing else, every other `keys` read is reported,
//     and SHORTCUTS may only be called with a callback literal: a find/filter result may only be truth-tested, have
//     properties other than keys read, or be assigned to a plain name held to the same rule),
  //     or, for a raw name or a read only, with a named key of two or more characters (Escape, ArrowDown);
  //   - the argument of a registry entry's keys.indexOf().
  // Anything else is reported: a one-character or numeric comparison, a range comparison, a regex, switch, charCodeAt,
  // startsWith, v[0], `in`, hasOwnProperty, a lookup, String(), a template, a helper call, return, a property or object
  // store, a concatenation or ternary compared with a literal.
  const declTok = new Set();
  fns.forEach((f, i) => { f.idx = i; f.vars = new Set(f.params.filter(Boolean)); });
  for (let j = 0; j < toks.length; j++) {
    if (!(isId(j) && ['var', 'let', 'const'].includes(toks[j].v))) continue;
    let d = 0;
    for (let m = j + 1; m < toks.length; m++) {
      const t = toks[m];
      if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) d++;
      else if (t.t === 'p' && [')', ']', '}'].includes(t.v)) { if (d === 0) break; d--; }
      else if (d === 0 && isP(m, ';')) break;
      else if (d === 0 && isId(m) && (m === j + 1 || isP(m - 1, ',')) && (!toks[m + 1] || ['=', ',', ';', 'in', 'of'].includes(toks[m + 1].v))) {
        declTok.add(m); const f = containing(m)[0]; if (f) f.vars.add(t.v);
      }
    }
  }
  const scopeKey = k => { const n = toks[k].v; for (const f of containing(k)) if (f.vars.has(n)) return f.idx + ':' + n; return 'g:' + n; };
  const dispReads = disp ? reads.filter(r => inDisp(r.s)) : [];
  const readAt = new Map(dispReads.map(r => [r.s, r])), readEndAt = new Map(dispReads.map(r => [r.e, r]));
  const fnStartAt = new Map(fns.map(f => [f.start, f]));
  const taint = new Set(), built = new Set(), taintNames = new Set();
  const isDerived = j => isId(j) && taintNames.has(toks[j].v) && !isP(j - 1, '.') && !isP(j - 1, '?.') && !inParams.has(j) && taint.has(scopeKey(j));
  const ext = e => { for (;;) { if (isP(e + 1, '.') && toks[e + 2] && /^to(?:Lower|Upper)Case$/.test(toks[e + 2].v) && isP(e + 3, '(') && isP(e + 4, ')')) e += 4; else if (isP(e + 1, '||') && toks[e + 2] && toks[e + 2].t === 'str' && toks[e + 2].v === '') e += 2; else return e; } };
  // the derived operand starting at j (a read in scDispatch or a derived name) with its extension: [end, raw], or null
  const operand = j => { const r = readAt.get(j); if (r) return [ext(r.e), true]; return isDerived(j) ? [ext(j), !built.has(scopeKey(j))] : null; };
  for (let changed = true; changed;) {
    changed = false;
    for (let k = 1; k < toks.length; k++) {
      if (!(isP(k, '=') && isId(k - 1) && !isP(k - 2, '.') && !isP(k - 2, '?.'))) continue;
      let d = 0, hit = false, j = k + 1;
      for (; j < toks.length; j++) {
        const f = fnStartAt.get(j);
        if (f) { j = (f.arrow && !isP(f.body[0], '{')) ? f.body[1] - 1 : f.body[1]; continue; } // a callback's own uses are checked where they are
        const t = toks[j];
        if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) d++;
        else if (t.t === 'p' && [')', ']', '}'].includes(t.v)) { if (d === 0) break; d--; }
        else if (d === 0 && t.t === 'p' && [';', ','].includes(t.v)) break;
        if (readAt.has(j) || isDerived(j)) hit = true;
      }
      if (!hit) continue;
      const key = scopeKey(k - 1), op = operand(k + 1), raw = !!op && op[0] === j - 1 && op[1];
      if (!taint.has(key)) { taint.add(key); taintNames.add(toks[k - 1].v); changed = true; }
      if (!raw && !built.has(key)) { built.add(key); changed = true; }
    }
  }
  const NAMED_LIT = /^[A-Za-z][A-Za-z0-9]+$/;
  const REG_METHOD = /^(?:some|filter|find|findIndex|findLast|findLastIndex|every|forEach)$/;
  // a callback passed straight to SHORTCUTS.<some|filter|find|...>, whose first parameter is a registry entry
  const isRegCallback = f => isP(f.start - 1, '(') && !!toks[f.start - 2] && REG_METHOD.test(toks[f.start - 2].v) && isP(f.start - 3, '.') && !!toks[f.start - 4] && toks[f.start - 4].v === 'SHORTCUTS' && !isP(f.start - 5, '.');
  const regEntry = j => { // `x.keys` at j..j+2, x the entry parameter of a registry callback
    if (!(isId(j) && !isP(j - 1, '.') && !isP(j - 1, '?.') && isP(j + 1, '.') && toks[j + 2] && toks[j + 2].v === 'keys')) return false;
    const f = containing(j).find(g => g.vars.has(toks[j].v));
    return !!f && f.params[0] === toks[j].v && isRegCallback(f);
  };
  const regOk = new Set(); // entry tokens whose `.keys` an allowed use consumed
  const regUsed = j => { regOk.add(j); return true; };
  const termAt = j => !toks[j] || (toks[j].t === 'p' && ['&&', '||', '?', ':', ')', ';', ',', '}', ']'].includes(toks[j].v));
  const leadAt = j => !toks[j] || (toks[j].t === 'p' && ['(', '&&', '||', '?', ':', ';', ',', '{', '}', '='].includes(toks[j].v)) || (isId(j) && toks[j].v === 'return');
  const stmtStart = j => { // the assignment target at j starts a statement or a declaration
    if (!toks[j - 1]) return true;
    if (isId(j - 1) && ['var', 'let', 'const', 'else'].includes(toks[j - 1].v)) return true;
    if (toks[j - 1].t === 'p' && [';', '{', '}'].includes(toks[j - 1].v)) return true;
    if (isP(j - 1, ')')) { const o = opener(toks, j - 1); return o > 0 && isId(o - 1) && ['if', 'for', 'while'].includes(toks[o - 1].v); }
    if (isP(j - 1, ',')) { let d = 0; for (let m = j - 2; m >= 0; m--) { const t = toks[m]; if (t.t === 'p' && [')', ']', '}'].includes(t.v)) d++; else if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) { if (d === 0) return false; d--; } else if (d === 0 && isP(m, ';')) return false; else if (d === 0 && isId(m) && ['var', 'let', 'const'].includes(t.v)) return true; } }
    return false;
  };
  const ternaryColon = c => { // the ':' at c closes a `? :` (not an object key or a case label)
    let d = 0, n = 0;
    for (let m = c - 1; m >= 0; m--) {
      const t = toks[m];
      if (t.t === 'p' && [')', ']', '}'].includes(t.v)) d++;
      else if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) { if (d === 0) return false; d--; }
      else if (d === 0 && isP(m, ':')) n++;
      else if (d === 0 && isP(m, '?')) { if (n === 0) return true; n--; }
      else if (d === 0 && (isP(m, ',') || isP(m, ';'))) return false;
    }
    return false;
  };
  const conditional = (s, e) => { // the whole conditional expression around a branch [s, e]
    let L = s - 1, R = e + 1, d = 0;
    for (; L >= 0; L--) { const t = toks[L]; if (t.t === 'p' && [')', ']', '}'].includes(t.v)) d++; else if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) { if (d === 0) break; d--; } else if (d === 0 && ((t.t === 'p' && [',', ';', '=', '=>', '+=', '-=', '||=', '&&=', '??='].includes(t.v)) || (t.t === 'id' && ['return', 'case', 'throw', 'yield'].includes(t.v)))) break; }
    for (d = 0; R < toks.length; R++) { const t = toks[R]; if (t.t === 'p' && ['(', '[', '{'].includes(t.v)) d++; else if (t.t === 'p' && [')', ']', '}'].includes(t.v)) { if (d === 0) break; d--; } else if (d === 0 && t.t === 'p' && [',', ';'].includes(t.v)) break; }
    return [L + 1, R - 1];
  };
  const leftOperand = j => { // start of a string literal or derived operand ending at j, or -1
    if (toks[j] && toks[j].t === 'str') return j;
    let b = j;
    for (;;) {
      if (isP(b, ')') && isP(b - 1, '(') && toks[b - 2] && /^to(?:Lower|Upper)Case$/.test(toks[b - 2].v) && isP(b - 3, '.')) b -= 4;
      else if (toks[b] && toks[b].t === 'str' && toks[b].v === '' && isP(b - 1, '||')) b -= 2;
      else break;
    }
    const r = readEndAt.get(b), st = r ? r.s : (isDerived(b) ? b : -1);
    if (st < 0) return -1;
    const op = operand(st);
    return op && op[0] === j ? st : -1;
  };
  const allowed = (s, e, raw) => {
    if (isP(e + 1, '.') && toks[e + 2] && toks[e + 2].v === 'length' && !isP(e + 3, '(')) return true;
    let concat = false;
    for (;;) {
      for (;;) { // concatenation with string literals and other derived values
        if (isP(s - 1, '+')) { const l = leftOperand(s - 2); if (l < 0) return false; s = l; concat = true; continue; }
        if (isP(e + 1, '+')) { const j = e + 2; if (toks[j] && toks[j].t === 'str') { e = j; concat = true; continue; } const op = operand(j); if (!op) return false; e = op[0]; concat = true; continue; }
        break;
      }
      const p = s - 1, q = e + 1;
      if (toks[q] && toks[q].t === 'p' && CMP.has(toks[q].v)) return !concat && (regEntry(q + 1) ? (termAt(q + 4) && regUsed(q + 1)) : (raw && !!toks[q + 1] && toks[q + 1].t === 'str' && NAMED_LIT.test(toks[q + 1].v) && termAt(q + 2)));
      if (toks[p] && toks[p].t === 'p' && CMP.has(toks[p].v)) return !concat && (regEntry(p - 3) ? (leadAt(p - 4) && regUsed(p - 3)) : (raw && !!toks[p - 1] && toks[p - 1].t === 'str' && NAMED_LIT.test(toks[p - 1].v) && leadAt(p - 2)));
      if (isP(p, '!') || isP(q, '&&') || isP(q, '?')) return true;
      if (isP(p, '(') && isP(q, ')')) {
        if (isId(p - 1) && ['if', 'while'].includes(toks[p - 1].v)) return true;
        if (toks[p - 1] && toks[p - 1].v === 'indexOf' && isP(p - 2, '.') && toks[p - 3] && toks[p - 3].v === 'keys' && isP(p - 4, '.') && regEntry(p - 5)) return regUsed(p - 5);
        if (isId(p - 1) || isP(p - 1, ')') || isP(p - 1, ']')) return false; // a call
        s = p; e = q; continue;                                             // grouping parentheses
      }
      // stmtStart() also rules out a property or element target: the token before it would be '.', '?.' or an index
      if (isP(p, '=') && stmtStart(p - 1) && (!toks[q] || [';', ',', '}'].includes(toks[q].v))) return true;
      if (isP(p, '?') || (isP(p, ':') && ternaryColon(p))) { [s, e] = conditional(s, e); raw = false; continue; }
      return false;
    }
  };
  const uses = dispReads.map(r => [r.s, r.e, true, r.prop]);
  for (let k = 0; k < toks.length; k++) {
    if (!isDerived(k) || declTok.has(k) || isP(k + 1, '=') || (isId(k - 1) && toks[k - 1].v === 'function')) continue;
    if (isP(k + 1, ':') && (isP(k - 1, '{') || isP(k - 1, ','))) continue; // an object key, not a use
    uses.push([k, k, !built.has(scopeKey(k)), null]);
  }
  for (const [s, e, raw, prop] of uses) {
    if (prop && prop !== 'key') errs.push('dispatcher tests a key itself (only `key` may be read in scDispatch): ' + at(s));
    else if (!allowed(s, ext(e), raw)) errs.push('dispatcher tests a key itself (a key-derived value outside the allow-list): ' + at(s));
  }
  // Inside scDispatch a registry entry may only be read as x.<other property>, or as x.keys in an allowed comparison or
  // keys.indexOf() with a derived value: in s.keys===name&&s.keys==='p', the second test is a test of the key itself.
  if (disp && dispReads.length) for (const f of fns) { // only where a key read reaches scDispatch
    if (!inDisp(f.start) || !f.params[0] || !isRegCallback(f)) continue;
    const n = f.params[0];
    for (let j = f.body[0] + 1; j < f.body[1]; j++) {
      if (!isId(j) || toks[j].v !== n || isP(j - 1, '.') || isP(j - 1, '?.') || inParams.has(j)) continue;
      if (containing(j).find(g => g.vars.has(n)) !== f) continue;
      if (isP(j + 1, '.') && isId(j + 2) && toks[j + 2].v !== 'keys' && !isP(j + 3, '(')) continue;
      if (!regOk.has(j)) errs.push("dispatcher tests a key itself (a registry entry's keys outside the allow-list): " + at(j));
    }
  }
  if (disp && dispReads.length) {
    const truthy = (s, e) => isP(s - 1, '!') || isP(e + 1, '&&') || isP(e + 1, '?') || (isP(s - 1, '(') && isP(e + 1, ')') && isId(s - 2) && ['if', 'while'].includes(toks[s - 2].v));
    // every `keys` read inside scDispatch is one an allowed use consumed (x.keys of a registry callback entry)
    for (let j = disp.body[0] + 1; j < disp.body[1]; j++) {
      if (toks[j].v !== 'keys' || !(toks[j].t === 'id' || toks[j].t === 'str')) continue;
      if (toks[j].t === 'id' && (isP(j - 1, '.') || isP(j - 1, '?.')) && regOk.has(j - 2)) continue;
      errs.push("dispatcher tests a key itself (a registry entry's keys outside the allow-list): " + at(j));
    }
    // SHORTCUTS inside scDispatch: only SHORTCUTS.<method>(callback literal). A find/filter result (an entry selected by the
    // key) may only be truth-tested or assigned at statement level to a plain name, whose uses are held to the same rule
    // plus reads of properties other than keys.
    const selected = new Set();
    for (let j = disp.body[0] + 1; j < disp.body[1]; j++) {
      if (toks[j].v !== 'SHORTCUTS' || !isId(j) || isP(j - 1, '.')) continue;
      if (!(isP(j + 1, '.') && toks[j + 2] && REG_METHOD.test(toks[j + 2].v) && isP(j + 3, '(') && fnStartAt.has(j + 4))) { errs.push('dispatcher tests a key itself (SHORTCUTS used other than through a callback literal): ' + at(j)); continue; }
      if (!/^(?:find|findLast|filter)$/.test(toks[j + 2].v)) continue; // some/every/findIndex/forEach give no entry
      let e = closer(toks, j + 3);
      if (isP(e + 1, '[') && toks[e + 2] && toks[e + 2].t === 'num' && isP(e + 3, ']')) e += 3;
      if (truthy(j, e)) continue;
      if (isP(j - 1, '=') && isId(j - 2) && stmtStart(j - 2) && (!toks[e + 1] || [';', ','].includes(toks[e + 1].v))) { selected.add(scopeKey(j - 2)); continue; }
      errs.push('dispatcher tests a key itself (a selected registry entry used outside the allow-list): ' + at(j));
    }
    for (let j = 0; j < toks.length; j++) {
      if (!isId(j) || isP(j - 1, '.') || isP(j - 1, '?.') || inParams.has(j) || declTok.has(j) || isP(j + 1, '=') || !selected.has(scopeKey(j))) continue;
      if (isP(j + 1, '.') && isId(j + 2) && toks[j + 2].v !== 'keys' && !isP(j + 3, '(')) continue;
      if (truthy(j, j)) continue;
      errs.push('dispatcher tests a key itself (a selected registry entry used outside the allow-list): ' + at(j));
    }
  }

  // ---- the registry is frozen at load (scFreeze) and may not be rebound (#36) ----
  // With SHORTCUTS and SC_ACTIONS deep-frozen, a later script can only change them by rebinding a name: assigning to it
  // (directly or as a window property), redeclaring it, shadowing it with a parameter, naming it in a string (bracket or
  // reflective access), declaring a second scFreeze or reassigning it, or replacing Object.freeze. Each is reported.
  const REG_NAMES = new Set(['SHORTCUTS', 'SC_ACTIONS', 'scFreeze']);
  const ASSIGN_OP = t => t && t.t === 'p' && /^(?:=|[-+*/%&|^]=|\*\*=|<<=|>>>?=|&&=|\|\|=|\?\?=)$/.test(t.v);
  const regDecl = { SHORTCUTS: 0, SC_ACTIONS: 0, scFreeze: 0 };
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === 'str' && (REG_NAMES.has(t.v) || t.v === 'freeze')) { errs.push('registry rebinding (a registry name, or freeze, in a string): ' + at(k)); continue; }
    if (t.t !== 'id' || !REG_NAMES.has(t.v)) continue;
    const prev = toks[k - 1];
    if (prev && prev.t === 'id' && ['var', 'let', 'const', 'function', 'class'].includes(prev.v)) {
      const ok = prev.v === 'function' ? t.v === 'scFreeze' : (t.v !== 'scFreeze' && prev.v === 'var' && isP(k + 1, '=') && toks[k + 2] && toks[k + 2].v === 'scFreeze' && isP(k + 3, '('));
      if (!ok || ++regDecl[t.v] > 1) errs.push('registry rebinding (declared twice, or without scFreeze): ' + at(k));
      continue;
    }
    // Anything but a read-only use is reported (a parameter is never in a read-only position): an assignment, an alias, an argument (Object.assign,
    // Reflect.set, Array.prototype.push.call), a property of window, a write through it (x.push, x[i].keys=, delete x.a).
    // Read-only: !SHORTCUTS, SHORTCUTS.<some|filter|find|map|...>(...), SC_ACTIONS[action](...), scFreeze(...).
    const readOnly = !isP(k - 1, '.') && !isP(k - 1, '?.') && (t.v === 'scFreeze' ? isP(k + 1, '(')
      : (isP(k - 1, '!') && !isP(k + 1, '.') && !isP(k + 1, '['))
        || (isP(k + 1, '.') && isId(k + 2) && /^(?:some|every|filter|find|findIndex|findLast|findLastIndex|forEach|map|reduce|reduceRight|indexOf|includes|slice|join)$/.test(toks[k + 2].v) && isP(k + 3, '('))
        || (t.v === 'SC_ACTIONS' && isP(k + 1, '[') && closer(toks, k + 1) > 0 && isP(closer(toks, k + 1) + 1, '(')));
    if (!readOnly) errs.push('registry rebinding (used other than read-only: assigned, shadowed, aliased, passed on or written through): ' + at(k));
  }

  // ---- builtins are not rewritten: that would undo the freeze (Object.freeze, Object.isFrozen) or fake a registry method
  // (Array.prototype.filter). An assignment, ++/--, or delete through a builtin, and Object.defineProperty / assign /
  // setPrototypeOf or Reflect.set / defineProperty / setPrototypeOf / deleteProperty aimed at one, are reported. ----
  const BUILTINS = new Set(['Object', 'Array', 'Function', 'String', 'Number', 'Boolean', 'Symbol', 'Reflect', 'JSON', 'Math', 'Proxy', 'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'RegExp', 'Date', 'Error', 'EventTarget', 'Event', 'KeyboardEvent', 'UIEvent', 'Node', 'Element', 'HTMLElement', 'Document', 'Window']);
  const builtinAt = j => isId(j) && !isP(j - 1, '.') && !isP(j - 1, '?.') && (BUILTINS.has(toks[j].v) || (['window', 'globalThis', 'self'].includes(toks[j].v) && isP(j + 1, '.') && isId(j + 2) && BUILTINS.has(toks[j + 2].v)));
  for (let k = 0; k < toks.length; k++) {
    if (!builtinAt(k)) continue;
    let e = k;
    for (;;) { if ((isP(e + 1, '.') || isP(e + 1, '?.')) && isId(e + 2)) e += 2; else if (isP(e + 1, '[')) { const c = closer(toks, e + 1); if (c < 0) break; e = c; } else break; }
    const write = e > k && (ASSIGN_OP(toks[e + 1]) || isP(e + 1, '++') || isP(e + 1, '--') || (isId(k - 1) && toks[k - 1].v === 'delete'));
    const reflect = e === k + 2 && isP(e + 1, '(') && ((toks[k].v === 'Object' && /^(?:defineProperty|defineProperties|assign|setPrototypeOf)$/.test(toks[e].v)) || (toks[k].v === 'Reflect' && /^(?:set|defineProperty|setPrototypeOf|deleteProperty)$/.test(toks[e].v))) && builtinAt(e + 2);
    if (write || reflect) errs.push('registry rebinding (a builtin rewritten): ' + at(k));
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
  return { errs: [...new Set(errs)], reads: reads.length, aliases: [...taint].map(x => x.replace(/^[^:]*:/, '')), events: [...events], roots: roots.length, tokens: toks.length };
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
// C = computed property read, P = pattern layer (page cases only), R = registry rebinding, '' = no report. Each case pins one rule: disabling that rule changes the kind or
// removes the report, so the case fails.
const DISP = "var scPrefix=null;function scDispatch(ev,inField){var k=ev.key||'';var mod=ev.ctrlKey;var name=mod?(k.length===1?'mod+'+k.toLowerCase():null):(k==='Escape'?'escape':(k.length===1?k.toLowerCase():null));if(!name||ev.altKey)return false;if(scPrefix&&!mod){var seq=scPrefix+' '+name;scPrefix=null;var hit=SHORTCUTS.filter(function(s){return s.keys===seq})[0];return !!hit}if(!mod&&SHORTCUTS.some(function(s){return s.keys.indexOf(name+' ')===0})){scPrefix=name;return true}var s=SHORTCUTS.filter(function(x){return x.keys===name&&x.action})[0];if(!s||(inField&&!s.field))return false;if(k!=='Escape')ev.preventDefault();return true}";
const LISTEN = body => "document.addEventListener('keydown',function(ev){if(ev.isComposing||ev.keyCode===229)return;scDispatch(ev,false);" + body + "});";
const H = (body, disp) => (disp || DISP) + LISTEN(body);
const D = edit => DISP.replace('var mod', edit + 'var mod');
const T = edit => DISP.replace('ev.preventDefault();return true}', 'ev.preventDefault();' + edit + 'return true}');
const KIND = { D: /^dispatcher tests a key itself/, S: /^stray key read outside/, E: /^keyboard event escapes/, X: /^key property destructured/, U: /^keyboard listener the gate cannot follow/, I: /^inline keyboard handler attribute/, A: /^keyboard event read through arguments/, C: /^computed property read on a keyboard event/, P: /^pattern layer:/, R: /^registry rebinding/ };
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
  ['#36 dispatcher derived name compared with one character', H('', T("if(name==='q'){}")), 'D'],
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
  ['dispatcher switch on a derived name', H('', T("switch(name){case 'q':break}")), 'D'],
  ['dispatcher regex test on a derived name', H('', T("if(/^q$/.test(name)){}")), 'D'],
  ['dispatcher regex exec on a derived name', H('', T("if(/^q$/.exec(name)){}")), 'D'],
  ['dispatcher literal lookup on a derived name', H('', T("({q:1})[name];")), 'D'],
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
  ['#36 IVV-3 dispatcher indexOf on a literal with a derived name', H('', T("if('qw'.indexOf(name)>=0){}")), 'D'],
  ['#36 IVV-3 member-reference onkeydown handler', H('') + "var HQ2={h:function(e){if(/^q$/.test(e.key)){}}};document.onkeydown=HQ2.h;", 'U'],
  ['#36 IVV-3 optional-chain key read', H("if(/^q$/.test(ev?.key)){}"), 'S'],
  ['addEventListener called by bracket name', H('') + "document['addEventListener']('keydown',function(e){if(e.key==='q'){}});", 'U'],
  ['addEventListener through .call', H('') + "EventTarget.prototype.addEventListener.call(document,'keydown',function(e){if(e.key==='q'){}});", 'U'],
  ['addEventListener with spread arguments', H('') + "var A=['keydown',function(e){if(e.key==='q'){}}];document.addEventListener(...A);", 'U'],
  ['named key on the left passes', H('', T("if('Escape'===k){}")), ''],
  ['dispatcher one character on the left', H('', T("if('q'===k){}")), 'D'],
  ['dispatcher startsWith', H('', T("if(name.startsWith('q')){}")), 'D'],
  ['dispatcher first character', H('', T("if(name[0]==='q'){}")), 'D'],
  ['dispatcher literal array includes', H('', T("if(['q'].includes(name)){}")), 'D'],
  ['dispatcher in operator', H('', T("if(name in {q:1}){}")), 'D'],
  ['dispatcher hasOwnProperty', H('', T("if(({q:1}).hasOwnProperty(name)){}")), 'D'],
  ['dispatcher range comparison', H('', T("if(k>='a'&&k<='z'){}")), 'D'],
  ['dispatcher String() conversion', H('', T("if(String(k)==='q'){}")), 'D'],
  ['dispatcher template conversion', H('', T("if(`${k}`==='q'){}")), 'D'],
  ['dispatcher helper call', "function isQ(x){return x==='q'}" + H('', T("if(isQ(name)){}")), 'D'],
  ['dispatcher returns the name', H('', T("if(mod)return name;")), 'D'],
  ['dispatcher stores the key on an object property', H('', T("window.LASTK=k;")), 'D'],
  ['dispatcher stores the key in an object literal', H('', T("var o={v:k};")), 'D'],
  ['dispatcher hard-coded combination', H('', T("if(name==='mod+q'){}")), 'D'],
  ['dispatcher compares with a variable', "var Q='q';" + H('', T("if(name===Q){}")), 'D'],
  ['dispatcher compares with an entry outside the registry', H('', T("[{keys:'q'}].some(function(s){return s.keys===name});")), 'D'],
  ['dispatcher indexOf on keys outside the registry', H('', T("if(({keys:'q'}).keys.indexOf(name)===0){}")), 'D'],
  ['key carried out through a global', "var LASTK=null;" + H('', T("LASTK=k;")) + "function later(){if(LASTK==='q'){}}", 'D'],
  ['key carried out through a global and an alias', "var LASTK=null;" + H('', T("LASTK=k;")) + "function later(){var z=LASTK;if(z==='q'){}}", 'D'],
  ['dispatcher read run through a regex', H('', D("if(/^q$/.test(ev.key)){}")), 'D'],
  ['dispatcher reads code', H('', D("if(ev.code){}")), 'D'],
  ['dispatcher assignment expression compared', H('', T("var z;if((z=k)==='q'){}")), 'D'],
  ['dispatcher ternary compared', H('', T("if((mod?k:'')==='q'){}")), 'D'],
  ['dispatcher fallback compared', H('', T("if((k||'x')==='q'){}")), 'D'],
  ['dispatcher concatenation compared with a named literal', H('', T("if('Escap'+k==='Escape'){}")), 'D'],
  ['dispatcher built name compared with a named literal', H('', T("var z='Escap'+k;if(z==='Escape'){}")), 'D'],
  ['dispatcher ternary with a literal branch compared', H('', T("if((mod?'Escape':k)==='Escape'){}")), 'D'],
  ['dispatcher concatenation with a non-derived value (left)', "var Q='x';" + H('', T("if((Q+k)==='xq'){}")), 'D'],
  ['dispatcher concatenation with a non-derived value (right)', "var Q='x';" + H('', T("if((k+Q)==='qx'){}")), 'D'],
  ['dispatcher named literal reduced to one character', H('', T("if(k==='Qq'.charAt(0)){}")), 'D'],
  ['dispatcher concatenated literal on the left', H('', T("if('x'+'Qq'===k){}")), 'D'],
  ['dispatcher built name compared with a named literal on the left', H('', T("var z='Escap'+k;if('Escape'===z){}")), 'D'],
  ['dispatcher concatenation compared on the right of a named literal', H('', T("if('Escape'==='Escap'+k){}")), 'D'],
  ['dispatcher helper result compared with a named literal', "function isQ(x){return x==='q'?'Yes':'No'}" + H('', T("if(isQ(k)==='Yes'){}")), 'D'],
  ['dispatcher returns an assignment of the key', H('', T("var z;if(mod)return z=k;")), 'D'],
  ['dispatcher assignment of a test on the key', H('', T("var z=k.startsWith('q');if(z){}")), 'D'],
  ['dispatcher stores the key in an array element', H('', T("var o=[];o[0]=k;")), 'D'],
  ['#36 IVV-4 registry method outside the list (reduce with a fake entry)', H('', T("if(SHORTCUTS.reduce(function(e){return e.keys===name?1:0},{keys:'q'})===1){}")), 'D'],
  ['registry entry keys also compared with a literal', H('', T("SHORTCUTS.find(function(s){return s.keys===name&&s.keys==='p'});")), 'D'],
  ['registry entry keys run through charAt', H('', T("SHORTCUTS.find(function(s){return s.keys===name&&s.keys.charAt(0)==='p'});")), 'D'],
  ['registry entry keys aliased', H('', T("SHORTCUTS.some(function(s){var kk=s.keys;return kk==='p'});")), 'D'],
  ['registry entry handed to a helper', H('', T("SHORTCUTS.some(function(s){return chk(s)});")), 'D'],
  ['registry callback array parameter is not an entry', H('', T("SHORTCUTS.some(function(s,i,a){return a.keys===name});")), 'D'],
  ['#36 IVV-5 entry method call (valueOf().keys)', H('', T("SHORTCUTS.some(function(s){return s.keys===name&&s.valueOf().keys==='p'});")), 'D'],
  ['#36 IVV-5 entry method call with a computed property', H('', T("SHORTCUTS.some(function(s){return s.keys===name&&s.valueOf()['ke'+'ys']==='p'});")), 'D'],
  ['#36 IVV-5 entry keys in a nested callback', H('', T("SHORTCUTS.some(function(s){return s.keys===name&&[1].some(function(){return s.keys==='p'})});")), 'D'],
  ['#36 IVV-5 entry handed to a helper in a nested callback', H('', T("SHORTCUTS.some(function(s){return s.keys===name&&[1].some(function(){return chk(s)})});")), 'D'],
  ['registry entry keys by bracket', H('', T("SHORTCUTS.some(function(s){return s.keys===name&&s['keys']==='p'});")), 'D'],
  ['#36 IVV-5 selected entry keys compared with a literal', H('', T("var hf=SHORTCUTS.find(function(s){return s.keys===name});if(hf&&hf.keys==='p'){}")), 'D'],
  ['filter result keys compared with a literal', H('', T("if(SHORTCUTS.filter(function(s){return s.keys===name})[0].keys==='p'){}")), 'D'],
  ['selected entry handed to a helper', H('', T("var hf=SHORTCUTS.find(function(s){return s.keys===name});chk(hf);")), 'D'],
  ['find result handed to a helper', H('', T("chk(SHORTCUTS.find(function(s){return s.keys===name}));")), 'D'],
  ['SHORTCUTS with a callback reference', "function cbq(s){return s.keys==='p'}" + H('', T("SHORTCUTS.some(cbq);")), 'D'],
  ['registry method outside the list, outside scDispatch (through scPrefix)', "var Q={};" + H('') + "function later(){return SHORTCUTS.reduce(function(e){return e.keys===scPrefix?1:0},Q)===1}", 'D'],
  ['entry outside the registry, outside scDispatch (through scPrefix)', "var Q=[{}];" + H('') + "function later(){return Q.some(function(s){return s.keys===scPrefix})}", 'D'],
  ['keys read through arguments in a registry callback', H('', T("SHORTCUTS.some(function(s){return s.keys===name&&arguments[0].keys==='p'});")), 'D'],
  ['selected entry in a global, keys read in another function', "var HF=null;" + H('', T("HF=SHORTCUTS.find(function(s){return s.keys===name});")) + "function later(){if(HF&&HF.keys==='p'){}}", 'D'],
  ['#36 IVV-6 selected entry aliased then handed to a helper', H('', T("var hf=SHORTCUTS.find(function(s){return s.keys===name});var h2=hf;if(chk(h2)){}")), 'D'],
  ['#36 IVV-6 selected entry aliased then stored in a global', "var Q2=null;" + H('', T("var hf=SHORTCUTS.find(function(s){return s.keys===name});var h2=hf;Q2=h2;")), 'D'],
  ['#36 IVV-6 selected entry compared with a registry index', "var HF=null;" + H('', T("HF=SHORTCUTS.find(function(s){return s.keys===name});")) + "function later(){if(HF===SHORTCUTS[3]){}}", 'DR'],
  ['frozen registry declarations pass', "function scFreeze(o){return Object.freeze(o)}var SHORTCUTS=scFreeze([]);var SC_ACTIONS=scFreeze({});" + H(''), ''],
  ['registry rebound', H('') + "SHORTCUTS=[{keys:'q',action:'help'}];", 'R'],
  ['registry rebound as a window property', H('') + "window.SHORTCUTS=[];", 'R'],
  ['registry named in a string', H('') + "window['SHORTCUTS']=[];", 'R'],
  ['actions table rebound', H('') + "SC_ACTIONS={help:function(){}};", 'R'],
  ['registry declared without the freezer', H('') + "var SHORTCUTS=[];", 'R'],
  ['registry declared twice', "function scFreeze(o){return Object.freeze(o)}var SHORTCUTS=scFreeze([]);" + H('') + "var SHORTCUTS=scFreeze([]);", 'R'],
  ['freezer declared twice', "function scFreeze(o){return Object.freeze(o)}" + H('') + "function scFreeze(o){return o}", 'R'],
  ['freezer reassigned', "function scFreeze(o){return Object.freeze(o)}" + H('') + "scFreeze=function(o){return o};", 'R'],
  ['Object.freeze replaced', H('') + "Object.freeze=function(o){return o};", 'R'],
  ['Object.freeze replaced by name', H('') + "Object['freeze']=function(o){return o};", 'R'],
  ['registry redeclared as a function', H('') + "function SHORTCUTS(){}", 'R'],
  ['actions table rebound by compound assignment', H('') + "SC_ACTIONS&&=null;", 'R'],
  ['registry entry pushed', H('') + "SHORTCUTS.push({keys:'q',action:'help'});", 'R'],
  ['registry entry key rewritten', H('') + "SHORTCUTS[3].keys='q';", 'R'],
  ['action rewritten', H('') + "SC_ACTIONS.help=function(){return true};", 'R'],
  ['action deleted', H('') + "delete SC_ACTIONS.help;", 'R'],
  ['Object.isFrozen replaced', H('') + "Object.isFrozen=function(){return true};", 'R'],
  ['Object.freeze redefined through defineProperty with a built name', H('') + "Object.defineProperty(Object,'fr'+'eeze',{value:function(o){return o}});", 'R'],
  ['Array.prototype.filter replaced', H('') + "Array.prototype.filter=function(){return []};", 'R'],
  ['builtin rewritten through window', H('') + "window.Array.prototype.some=function(){return true};", 'R'],
  ['builtin method deleted', H('') + "delete Array.prototype.some;", 'R'],
  ['Reflect.set on a builtin', H('') + "Reflect.set(Object,'isFrozen',function(){return true});", 'R'],
  ['Object.assign on a registry entry', H('') + "Object.assign(SHORTCUTS[2],{keys:'q'});", 'R'],
  ['Reflect.set on a registry entry', H('') + "Reflect.set(SHORTCUTS[2],'keys','q');", 'R'],
  ['push.call on the registry', H('') + "Array.prototype.push.call(SHORTCUTS,{keys:'q'});", 'R'],
  ['registry aliased', H('') + "var A=SHORTCUTS;", 'R'],
  ['registry read as a window property', H('') + "var A=window.SHORTCUTS;", 'R'],
  ['freezer aliased', H('') + "var f=scFreeze;", 'R'],
  ['read-only registry uses and ordinary builtin calls pass', "function scFreeze(o){return Object.freeze(o)}var SHORTCUTS=scFreeze([]);var SC_ACTIONS=scFreeze({});" + H('') + "function hint(){if(!SHORTCUTS)return;var a='help';SHORTCUTS.filter(function(s){return s.action}).map(function(s){return s.label});SC_ACTIONS[a]();Object.assign({},{a:1});Object.freeze(o2);}", ''],
  ['builtin rewritten by compound assignment', H('') + "Array.prototype.filter&&=function(){return []};", 'R'],
  ['builtin rewritten through a built name', H('') + "Object['fr'+'eeze']=function(o){return o};", 'R'],
  ['action rewritten through an index', H('') + "var a='help';SC_ACTIONS[a]=function(){return true};", 'R'],
  ['registry read through window', H('') + "if(window.SHORTCUTS.some(function(s){return s.keys==='q'})){}", 'R'],
  ['registry element called', H('') + "SHORTCUTS[0]();", 'R'],
  ['registry shadowed by a parameter', H('') + "function f(SHORTCUTS){return SHORTCUTS.length}", 'R'],
  ['registry entry on the right of the comparison passes', H('', T("if(SHORTCUTS.some(function(s){return name===s.keys})){}")), ''],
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
