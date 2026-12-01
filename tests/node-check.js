// Parse gate + CSP gate.
//   node tests/node-check.js            parse every inline <script> of index.html and sw.js with `node --check`;
//                                       verify the CSP meta tag's script-src hash matches the inline script exactly
//   node tests/node-check.js --fix-csp  rewrite the script-src hash after an intended edit to the inline script
// Exit code 0 = all pass.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const REPO = path.resolve(__dirname, '..');
const INDEX = path.join(REPO, 'index.html');
let html = fs.readFileSync(INDEX, 'utf8');
const blocks = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-check-'));
let failed = 0;
const check = (file, label) => {
  try { execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }); console.log('node --check PASS ' + label); }
  catch (e) { failed++; console.log('node --check FAIL ' + label + '\n' + String(e.stderr || e.message)); }
};
console.log('inline script blocks: ' + blocks.length);
blocks.forEach((b, i) => { const f = path.join(dir, 'inline-' + i + '.js'); fs.writeFileSync(f, b); check(f, 'inline-' + i + ' (' + Buffer.byteLength(b) + ' bytes)'); });
check(path.join(REPO, 'sw.js'), 'sw.js');
fs.rmSync(dir, { recursive: true, force: true });

// CSP gate: the page allows scripts only by hash, so every edit to the inline script must update the hash.
const want = blocks.map(b => "'sha256-" + crypto.createHash('sha256').update(b, 'utf8').digest('base64') + "'");
const meta = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/);
if (!meta) { failed++; console.log('CSP FAIL: no Content-Security-Policy meta tag in index.html'); }
else {
  const scriptSrc = (meta[1].match(/script-src ([^;]*)/) || [])[1] || '';
  const have = scriptSrc.trim().split(/\s+/).filter(x => x.startsWith("'sha256-"));
  const ok = have.length === want.length && want.every(h => have.includes(h));
  if (ok) console.log('CSP PASS script-src hash matches the inline script');
  else if (process.argv.includes('--fix-csp')) {
    const fixed = meta[0].replace(/script-src [^;]*/, 'script-src ' + want.join(' '));
    html = html.replace(meta[0], fixed);
    fs.writeFileSync(INDEX, html);
    console.log('CSP FIXED script-src -> ' + want.join(' '));
  } else { failed++; console.log('CSP FAIL script-src hash does not match the inline script; run: node tests/node-check.js --fix-csp\n  have: ' + have.join(' ') + '\n  want: ' + want.join(' ')); }
}
// Shortcut registry gate (#18 INT-1): one table, no duplicate binding, every action implemented, every label translated.
{
  const m = html.match(/\/\*shortcuts-begin\*\/([\s\S]*?)\/\*shortcuts-end\*\//);
  if (!m) { failed++; console.log('SHORTCUTS FAIL: registry markers not found'); }
  else {
    let reg = null, errs = [];
    try { reg = JSON.parse(m[1]); } catch (e) { errs.push('registry is not strict JSON: ' + e.message); }
    if (reg) {
      const seen = new Set();
      // Effective string tables, as t() sees them: STR plus every table merged into STR[lc] at load. Each literal is cut out
      // by its own braces (string-aware) and evaluated, so a label is looked up in exactly one locale's table.
      const literal = name => {
        const at = html.search(new RegExp('\\b' + name + '\\s*=\\s*\\{'));
        if (at < 0) return null;
        let i = html.indexOf('{', at), d = 0, q = null;
        for (let j = i; j < html.length; j++) {
          const c = html[j];
          if (q) { if (c === '\\') j++; else if (c === q) q = null; continue; }
          if (c === "'" || c === '"' || c === '`') q = c;
          else if (c === '{') d++;
          else if (c === '}' && --d === 0) return html.slice(i, j + 1);
        }
        return null;
      };
      const eff = {};
      const merged = ['STR'].concat([...html.matchAll(/for\(var k in (\w+)\[lc\]\)\{STR\[lc\]\[k\]=/g)].map(x => x[1]));
      for (const name of merged) {
        const lit = literal(name);
        let tab = null;
        try { tab = lit && new Function('return (' + lit + ')')(); } catch (e) { errs.push('string table ' + name + ' does not evaluate: ' + e.message); }
        if (!tab) { errs.push('string table ' + name + ' not found'); continue; }
        for (const lc of Object.keys(tab)) eff[lc] = Object.assign(eff[lc] || {}, tab[lc]);
      }
      const acts = ((html.match(/var SC_ACTIONS=\{([\s\S]*?)\n\};/) || [])[1] || '').match(/^\s*(\w+):function/gm) || [];
      const actNames = new Set(acts.map(x => x.trim().split(':')[0]));
      for (const r of reg) {
        if (seen.has(r.keys)) errs.push('duplicate binding: ' + r.keys); seen.add(r.keys);
        if (r.action !== null && !actNames.has(r.action)) errs.push('action not implemented: ' + r.action + ' (' + r.keys + ')');
        if (typeof r.label !== 'string' || !r.label.trim()) { errs.push('empty label for binding: ' + r.keys); continue; }
        for (const lc of ['zh-CN', 'en']) {
          if (!eff[lc] || !Object.prototype.hasOwnProperty.call(eff[lc], r.label)) errs.push('label ' + r.label + ' missing in ' + lc);
          else if (typeof eff[lc][r.label] !== 'string' || !eff[lc][r.label].trim()) errs.push('label ' + r.label + ' is empty in ' + lc);
        }
      }
      // every hard-coded key comparison in handlers must go through the registry: no stray single-key shortcut checks.
      // The whole page is scanned, scDispatch included. Only when collecting key aliases is the dispatcher's own body left
      // out: its `var k = ev.key` and the registry lookups on k are the one sanctioned place keys are read.
      const scan = html;
      let aliasScan = html;
      const di = html.indexOf('function scDispatch(');
      if (di >= 0) { const body = (() => { let d = 0, q = null, i = html.indexOf('{', di); for (let j = i; j < html.length; j++) { const c = html[j]; if (q) { if (c === '\\') j++; else if (c === q) q = null; continue; } if (c === "'" || c === '"' || c === '`') q = c; else if (c === '{') d++; else if (c === '}' && --d === 0) return html.slice(di, j + 1); } return ''; })(); aliasScan = html.replace(body, ''); }
      const ONE = `(['"\`])[^'"\`\\\\]\\1`;
      // names that hold a key value: `var k = ev.key` (followed by ; , || or ) so `ev.key==='x'?…` is not an alias)
      const aliases = [...aliasScan.matchAll(/(?:\b(?:var|let|const)\s+|,\s*)(\w+)\s*=\s*\w+\.key\b(?!\s*[!=]=)/g)].map(m => m[1]);
      const keyExpr = '(?:\\b(?:\\w+\\.)+key\\b' + (aliases.length ? '|\\b(?:' + aliases.join('|') + ')\\b' : '') + ')(?:\\.to(?:Lower|Upper)Case\\(\\))?';
      const strayPats = [
        new RegExp(keyExpr + '\\s*[!=]==?\\s*' + ONE, 'g'),                                   // ev.key / alias === 'q' (any quote, case folding)
        new RegExp(ONE + '\\s*[!=]==?\\s*' + keyExpr, 'g'),                                // 'q' === ev.key
        /\b\w+\.(?:keyCode|which)\s*[!=]==?\s*(?!229\b)\d+/g,                                // keyCode / which, except the IME 229 guard
        /\b\d+\s*[!=]==?\s*\w+\.(?:keyCode|which)\b/g,
        /\b\w+\.code\s*[!=]==?\s*(['"`])(?:Key[A-Z]|Digit\d|Slash|Period|Comma|Semicolon|Quote|Backquote|Backslash|Minus|Equal|Bracket(?:Left|Right))\1/g,
        new RegExp('switch\\s*\\(\\s*(?:' + keyExpr + '|\\b\\w+\\.(?:code|keyCode|which))\\s*\\)', 'g'),  // switch on a key value
        new RegExp('\\.(?:indexOf|includes)\\(\\s*' + keyExpr + '\\s*\\)', 'g'),                 // 'qwe'.indexOf(ev.key)
      ];
      const stray = strayPats.flatMap(re => scan.match(re) || []);
      if (stray.length) errs.push('stray hard-coded shortcut checks outside the registry: ' + stray.join(', '));
    }
    if (errs.length) { failed++; console.log('SHORTCUTS FAIL\n  ' + errs.join('\n  ')); }
    else console.log('SHORTCUTS PASS ' + reg.length + ' bindings, unique, all actions implemented, all labels in zh-CN and en');
  }
}
process.exit(failed ? 1 : 0);
