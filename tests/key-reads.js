// Key-read gate for the shortcut registry (#18 INT-1, #35). Dependency-free: the repo has no package manifest, so instead of
// a parser this tokenizes the inline script (strings, template literals, comments and regex literals are recognised, so
// their contents are never mistaken for code) and checks every read of a keyboard-event key property.
//
// A "key read" is `<ev>.key`, `.code`, `.keyCode` or `.which`, written with a dot or as `<ev>['key']`, where <ev> holds a
// keyboard event. Event names are found by data flow, not by convention: the first parameter of every keydown/keyup/keypress
// listener and the global `event`, then any name assigned from one of those (`var e = ev`, `x = ev`), then the matching
// parameter of any page function called with one as an argument (`scDispatch(ev, ...)`), repeated until nothing changes.
// Reads of other objects (seat data with a `key` field) are not key reads.
//   - Inside the registry dispatcher (function scDispatch) reads are allowed, but neither a read nor a name that holds one
//     (an alias such as `var k = ev.key`) may be compared with a one-character literal, compared with a key number, run
//     through a regex, or turned into a char code: the dispatcher must map keys to registry names, never test them itself.
//   - Inside listeners for non-keyboard events (e.g. `storage`, whose StorageEvent also has a `key`) reads are not checked.
//   - Everywhere else a read is allowed only when it is directly compared (==, ===, !=, !==, either operand order,
//     optionally after .toLowerCase()/.toUpperCase()) with a named key of two or more characters ('Escape', 'ArrowDown',
//     'Enter', 'Tab'), or, for keyCode/which, with the IME composition code 229. A `.code` literal must not name a
//     printable key (KeyQ, Digit1, Slash...). Any other use (alias, switch, indexOf, map lookup, regex, charCodeAt, passing
//     it on) is a stray shortcut check. Destructuring a key property out of an object is reported wherever it appears.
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

function analyze(src) {
  const toks = tokenize(src);
  const errs = [];
  const at = k => src.slice(toks[k].p, toks[k].p + 60).replace(/\s+/g, ' ');
  // dispatcher body
  let disp = null;
  for (let k = 0; k < toks.length - 1; k++) if (toks[k].v === 'function' && toks[k + 1].v === 'scDispatch') { disp = fnBody(toks, k); break; }
  if (!disp) errs.push('registry dispatcher function scDispatch not found');
  const inDisp = k => disp && k > disp[0] && k < disp[1];
  // bodies of listeners for non-keyboard events: addEventListener('<type>', function(...){...}) with a type not key*
  const exempt = [];
  for (let k = 0; k < toks.length - 4; k++) {
    if (toks[k].v === 'addEventListener' && toks[k + 1].v === '(' && toks[k + 2].t === 'str' && !/^key/.test(toks[k + 2].v) && toks[k + 3].v === ',' && toks[k + 4].v === 'function') {
      const b = fnBody(toks, k + 4); if (b) exempt.push(b);
    }
  }
  const inExempt = k => exempt.some(([a, b]) => k > a && k < b);

  // names that hold a keyboard event, each valid only inside the function body that binds it (see the header)
  const params = f => { let k = f + 1; while (k < toks.length && toks[k].v !== '(') k++; const c = closer(toks, k); const out = []; let cur = null; for (let j = k + 1; j < c; j++) { if (toks[j].v === ',' && toks[j].t === 'p') { out.push(cur); cur = null; } else if (cur === null && toks[j].t === 'id') cur = toks[j].v; } out.push(cur); return out; };
  const fnDecl = new Map();
  for (let k = 0; k < toks.length - 1; k++) if (toks[k].v === 'function' && toks[k + 1].t === 'id') fnDecl.set(toks[k + 1].v, k);
  const scopes = [];   // { a, b, names: Set }
  const seen = new Set();
  const addScope = (f, name, tag) => { if (!name || seen.has(tag + ':' + name)) return; const body = fnBody(toks, f); if (!body) return; seen.add(tag + ':' + name); scopes.push({ a: body[0], b: body[1], names: new Set([name]) }); };
  for (let k = 0; k < toks.length - 4; k++) if (toks[k].v === 'addEventListener' && toks[k + 1].v === '(' && toks[k + 2].t === 'str' && /^key/.test(toks[k + 2].v) && toks[k + 3].v === ',' && toks[k + 4].v === 'function') addScope(k + 4, params(k + 4)[0], 'L' + k);
  const notProp = k => !(toks[k - 1] && toks[k - 1].v === '.' && !(toks[k - 2] && toks[k - 2].v === 'window'));
  // the global event (`event`, `window.event`) assigned to a name binds that name within the innermost enclosing function
  const bodies = [];
  for (let k = 0; k < toks.length; k++) if (toks[k].v === 'function') { const b = fnBody(toks, k); if (b) bodies.push(b); }
  for (let k = 1; k < toks.length - 2; k++) {
    if (toks[k].v !== '=' || toks[k - 1].t !== 'id') continue;
    const r0 = toks[k + 1] && toks[k + 1].v === 'window' && toks[k + 2] && toks[k + 2].v === '.' ? k + 3 : k + 1;
    if (!(toks[r0] && toks[r0].v === 'event' && toks[r0 + 1] && [';', ',', ')', '}', '||', '&&'].includes(toks[r0 + 1].v))) continue;
    const inner = bodies.filter(([a, b]) => k > a && k < b).sort((x, y) => (x[1] - x[0]) - (y[1] - y[0]))[0] || [-1, toks.length];
    const tag = 'G' + k; if (!seen.has(tag)) { seen.add(tag); scopes.push({ a: inner[0], b: inner[1], names: new Set([toks[k - 1].v]) }); }
  }
  const isEvTok = k => toks[k] && toks[k].t === 'id' && notProp(k) && (toks[k].v === 'event' || scopes.some(sc => k > sc.a && k < sc.b && sc.names.has(toks[k].v)));
  for (let changed = true; changed;) {
    changed = false;
    const before = scopes.length + scopes.reduce((n, sc) => n + sc.names.size, 0);
    for (const sc of scopes.slice()) {
      for (let k = sc.a + 1; k < sc.b - 1; k++) {
        // x = ev  /  var x = ev   (exactly an event name on the right): x holds the event in this scope too
        if (toks[k].v === '=' && toks[k - 1].t === 'id' && isEvTok(k + 1) && [';', ',', ')', '}'].includes(toks[k + 2].v)) sc.names.add(toks[k - 1].v);
        // fn(..., ev, ...) -> inside fn, the matching parameter holds the event
        if (toks[k].t === 'id' && fnDecl.has(toks[k].v) && toks[k + 1].v === '(' && !(toks[k - 1] && toks[k - 1].v === 'function')) {
          const c = closer(toks, k + 1); let idx = 0, start = k + 2;
          for (let j = k + 2; j <= c; j++) {
            if ((toks[j].v === ',' && toks[j].t === 'p') || j === c) { if (j === start + 1 && isEvTok(start)) addScope(fnDecl.get(toks[k].v), params(fnDecl.get(toks[k].v))[idx], 'F' + toks[k].v); idx++; start = j + 1; }
            else if (['(', '[', '{'].includes(toks[j].v) && toks[j].t === 'p') { j = closer(toks, j); }
          }
        }
      }
    }
    if (scopes.length + scopes.reduce((n, sc) => n + sc.names.size, 0) !== before) changed = true;
  }
  const ev = new Set(['event']); for (const sc of scopes) for (const n of sc.names) ev.add(n);
  // every key read: start token (event name), property, end token
  const reads = [];
  for (let k = 1; k < toks.length - 1; k++) {
    const t = toks[k];
    if (t.v === '.' && toks[k + 1].t === 'id' && PROPS.has(toks[k + 1].v) && isEvTok(k - 1)) {
      let s = k - 1; while (s >= 2 && toks[s - 1].v === '.' && toks[s - 2].t === 'id') s -= 2;
      reads.push({ s, prop: toks[k + 1].v, e: k + 1 });
    } else if (t.v === '[' && toks[k + 1].t === 'str' && PROPS.has(toks[k + 1].v) && toks[k + 2] && toks[k + 2].v === ']' && isEvTok(k - 1)) {
      let s = k - 1; while (s >= 2 && toks[s - 1].v === '.' && toks[s - 2].t === 'id') s -= 2;
      reads.push({ s, prop: toks[k + 1].v, e: k + 2 });
    }
  }
  // the token after a read, skipping one .toLowerCase()/.toUpperCase() call
  const after = e => (toks[e + 1] && toks[e + 1].v === '.' && toks[e + 2] && /^to(?:Lower|Upper)Case$/.test(toks[e + 2].v) && toks[e + 3] && toks[e + 3].v === '(' && toks[e + 4] && toks[e + 4].v === ')') ? e + 5 : e + 1;
  // literal the read is compared with, or null
  const comparedWith = (s, e) => {
    const a = after(e);
    if (toks[a] && toks[a].t === 'p' && CMP.has(toks[a].v) && toks[a + 1] && (toks[a + 1].t === 'str' || toks[a + 1].t === 'num')) return toks[a + 1];
    if (toks[s - 1] && toks[s - 1].t === 'p' && CMP.has(toks[s - 1].v) && toks[s - 2] && (toks[s - 2].t === 'str' || toks[s - 2].t === 'num') && !(toks[s - 3] && toks[s - 3].v === '.')) return toks[s - 2];
    return null;
  };
  const named = (prop, lit) => {
    if (!lit) return false;
    if (prop === 'keyCode' || prop === 'which') return lit.t === 'num' && lit.v === '229';
    if (lit.t !== 'str' || [...lit.v].length < 2) return false;
    return !(prop === 'code' && PRINTABLE_CODE.test(lit.v));
  };
  const singleCharOrNumber = lit => lit && ((lit.t === 'str' && [...lit.v].length === 1) || (lit.t === 'num' && lit.v !== '229'));

  // dispatcher aliases: names assigned (=, not ==) from an expression that starts with a key read
  const aliases = new Set();
  for (const r of reads) if (inDisp(r.s) && toks[r.s - 1] && toks[r.s - 1].v === '=' && toks[r.s - 2] && toks[r.s - 2].t === 'id') aliases.add(toks[r.s - 2].v);

  for (const r of reads) {
    if (inExempt(r.s)) continue;
    const lit = comparedWith(r.s, r.e);
    if (inDisp(r.s)) {
      if (singleCharOrNumber(lit) || (r.prop === 'code' && lit && lit.t === 'str' && PRINTABLE_CODE.test(lit.v))) errs.push('dispatcher tests a key itself: ' + at(r.s));
      continue;
    }
    if (!named(r.prop, lit)) errs.push('stray key read outside the registry dispatcher: ' + at(r.s));
  }
  // inside the dispatcher: an alias compared with a one-character literal or a number, run through a regex, or char-coded
  if (disp) {
    for (let k = disp[0] + 1; k < disp[1]; k++) {
      const t = toks[k];
      if (t.t !== 'id' || !aliases.has(t.v) || (toks[k - 1] && toks[k - 1].v === '.')) continue;
      if (toks[k + 1] && toks[k + 1].v === '=' ) continue; // the assignment itself
      const lit = comparedWith(k, k);
      if (singleCharOrNumber(lit)) errs.push('dispatcher tests a key itself: ' + at(k));
      const a = after(k);
      if (toks[a] && toks[a].v === '.' && toks[a + 1] && /^(?:charCodeAt|codePointAt|match|search)$/.test(toks[a + 1].v)) errs.push('dispatcher tests a key itself: ' + at(k));
      if (toks[k - 1] && toks[k - 1].v === '(' && toks[k - 2] && toks[k - 2].v === 'test' && toks[k - 3] && toks[k - 3].v === '.') errs.push('dispatcher tests a key itself: ' + at(k));
    }
  }
  // destructuring a key property: { ..key.. } followed by `=`, or as a parameter pattern
  for (let k = 0; k < toks.length; k++) {
    if (toks[k].v !== '{' || toks[k].t !== 'p') continue;
    const c = closer(toks, k);
    if (c < 0) continue;
    const next = toks[c + 1], prev = toks[k - 1];
    const isPattern = (next && next.v === '=' && isEvTok(c + 2)) || (prev && (prev.v === '(' || prev.v === ',') && next && (next.v === ')' || next.v === ',') && (() => { let o = k - 1; let d = 0; for (; o >= 0; o--) { if (toks[o].v === ')') d++; else if (toks[o].v === '(') { if (d === 0) break; d--; } } return o > 0 && (toks[o - 1].v === 'function' || (toks[o - 2] && toks[o - 2].v === 'function')); })());
    if (!isPattern || inExempt(k)) continue;
    let d = 0;
    for (let j = k + 1; j < c; j++) {
      const v = toks[j].v;
      if (['{', '[', '('].includes(v) && toks[j].t === 'p') d++; else if (['}', ']', ')'].includes(v) && toks[j].t === 'p') d--;
      if (d === 0 && (toks[j].t === 'id' || toks[j].t === 'str') && PROPS.has(toks[j].v) && [',', '{'].includes(toks[j - 1].v) && toks[j + 1] && [',', '}', ':', '='].includes(toks[j + 1].v)) errs.push('key property destructured: ' + at(k));
    }
  }
  return { errs, reads: reads.length, aliases: [...aliases], events: [...ev], tokens: toks.length };
}

// Self-test: each known evasion must be reported and each legitimate form must not be. Run by tests/node-check.js.
const DISP = "function scDispatch(ev,inField){var k=ev.key||'';var mod=ev.ctrlKey;var name=mod?(k.length===1?'mod+'+k.toLowerCase():null):(k==='Escape'?'escape':(k.length===1?k.toLowerCase():null));return name}";
const H = body => DISP + "document.addEventListener('keydown',function(ev){if(ev.isComposing||ev.keyCode===229)return;" + body + "});";
const CASES = [
  // [name, source, expect a report?]
  ['named keys, 229 guard and dispatcher normalisation pass', H("if(ev.key==='Escape'){}if('Enter'===ev.key){}var n=ev.key==='ArrowDown'?1:0;scDispatch(ev,false);"), false],
  ['storage listener comparing StorageEvent.key passes', DISP + "window.addEventListener('storage',function(ev){if(ev.key!==SOME_KEY)return;});", false],
  ['seat data with a key field passes', DISP + "var SEATS=[{key:'dev'}];function seatName(key){for(var i=0;i<SEATS.length;i++){if(SEATS[i].key===key)return i}}", false],
  ['direct single-key comparison', H("if(ev.key==='q'){}"), true],
  ['reversed operands', H("if('q'===ev.key){}"), true],
  ['case folding', H("if(ev.key.toLowerCase()==='q'){}"), true],
  ['#35-1 alias by plain assignment', H("var kk;kk=ev.key;if(kk==='q'){}"), true],
  ['alias by declaration', H("var kk=ev.key;if(kk==='q'){}"), true],
  ['#35-2 destructuring', H("var {key}=ev;if(key==='q'){}"), true],
  ['#35-2 destructuring with rename', H("const {key:kk}=ev;if(kk==='q'){}"), true],
  ['#35-3 regex test', H("if(/^q$/.test(ev.key)){}"), true],
  ['#35-4 bracket access', H("if(ev['key']==='q'){}"), true],
  ['#35-5 object map', H("({q:function(){}})[ev.key];"), true],
  ['#35-6 charCodeAt', H("if(ev.key.charCodeAt(0)===113){}"), true],
  ['#35-7 dispatcher alias compared with one character', DISP.replace("var mod", "if(k==='q'){}var mod") + H("scDispatch(ev,false);"), true],
  ['keyCode other than 229', H("if(ev.keyCode===81){}"), true],
  ['code naming a printable key', H("if(ev.code==='KeyQ'){}"), true],
  ['switch on the key', H("switch(ev.key){case 'q':break}"), true],
  ['indexOf on the key', H("if('qw'.indexOf(ev.key)>=0){}"), true],
  ['helper function handed the event', "function sneak(x){return x.key==='q'}" + H("sneak(ev);"), true],
  ['destructured parameter of a helper', "function sneak({key}){return key==='q'}" + H("sneak(ev);"), true],
  ['global event assigned to a name', DISP + "function f(){var e2=window.event;if(e2.key==='q'){}}", true],
  ['key read inside a template substitution', H("var s=`${ev.key}`;"), true],
  ['regex and comments are not code', H("var r=/ev.key==='q'/;/* ev.key==='q' */// ev.key==='q'\n"), false],
];
function selfTest() {
  const fails = [];
  for (const [name, src, expect] of CASES) {
    let got;
    try { got = analyze(src).errs.filter(e => !/scDispatch not found/.test(e)).length > 0; } catch (e) { fails.push(name + ': threw ' + e.message); continue; }
    if (got !== expect) fails.push(name + ': expected ' + (expect ? 'a report' : 'no report') + ', got ' + (got ? 'a report' : 'none'));
  }
  return { cases: CASES.length, fails };
}

module.exports = { tokenize, analyze, selfTest };
