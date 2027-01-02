import fs from 'node:fs';
import path from 'node:path';

/**
 * Finds, in the source, every object literal that is a notification: it has a `type` and a `title` property at its own level
 * (a string, a ternary of strings, a template or an expression). Used by notification-rules.test.js to make a type that is
 * not in services/notification-rules.js fail the tests, and by the scripts that list what the code sends.
 *
 * It reads the source the way the language does for this purpose: strings, template literals (and the ${...} inside them),
 * comments and regular-expression literals are skipped so a brace inside them cannot confuse the nesting.
 */

/** Every .js file under `dir` (recursive). */
export function jsFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...jsFiles(p));
    else if (p.endsWith('.js')) out.push(p);
  }
  return out;
}

/** The code with strings, templates, comments and regular expressions blanked (same length), so braces can be matched. */
export function blank(src) {
  const out = src.split('');
  const n = src.length;
  let i = 0;
  const wipe = (from, to) => { for (let k = from; k < to; k++) if (src[k] !== '\n') out[k] = ' '; };
  // A template literal, with its ${ ... } parts kept as code (they may hold braces of their own).
  const template = (start) => {
    let k = start + 1;
    while (k < n && src[k] !== '`') {
      if (src[k] === '\\') { k += 2; continue; }
      if (src[k] === '$' && src[k + 1] === '{') {
        let depth = 1;
        let j = k + 2;
        while (j < n && depth) {
          const c = src[j];
          if (c === '`') { j = template(j); continue; }
          if (c === "'" || c === '"') { j = quoted(j); continue; }
          if (c === '{') depth++;
          else if (c === '}') depth--;
          j++;
        }
        wipe(k, j);
        k = j;
        continue;
      }
      k++;
    }
    wipe(start + 1, k);
    return k + 1;
  };
  const quoted = (start) => {
    const q = src[start];
    let k = start + 1;
    while (k < n && src[k] !== q && src[k] !== '\n') k += src[k] === '\\' ? 2 : 1;
    wipe(start + 1, k);
    return k + 1;
  };
  let prev = '';
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); const to = e < 0 ? n : e; wipe(i, to); i = to; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); const to = e < 0 ? n : e + 2; wipe(i, to); i = to; continue; }
    if (c === "'" || c === '"') { i = quoted(i); prev = 'q'; continue; }
    if (c === '`') { i = template(i); prev = 'q'; continue; }
    if (c === '/' && /[(,=:[!&|?{};]/.test(prev || ';')) {
      // a regular-expression literal
      let k = i + 1;
      let cls = false;
      while (k < n && src[k] !== '\n' && (cls || src[k] !== '/')) {
        if (src[k] === '\\') k++;
        else if (src[k] === '[') cls = true;
        else if (src[k] === ']') cls = false;
        k++;
      }
      wipe(i + 1, k);
      i = k + 1;
      prev = 'q';
      continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out.join('');
}

const lineOf = (src, index) => src.slice(0, index).split('\n').length;

/**
 * [{ file, line, typeExpr, types: [literal strings], computed: [template prefixes], dynamic: bool, linkExpr }] for each
 * object literal with both `type:` and `title:` at its own level. `types` are the plain string literals of the type's
 * expression; `computed` the fixed start of a template such as `hrms.grievance.${x}`; `dynamic` is true when the type is
 * neither (a variable, a lookup): the test then wants the value to come from a registered constant.
 */
export function scanNotices(srcDir, { only } = {}) {
  const found = [];
  for (const file of jsFiles(srcDir)) {
    const rel = path.relative(srcDir, file).replace(/\\/g, '/');
    if (only && !only(rel)) continue;
    const src = fs.readFileSync(file, 'utf8');
    if (!/\btype\s*:/.test(src) || !/\btitle\b/.test(src)) continue;
    const code = blank(src);
    const stack = [];
    for (let i = 0; i < code.length; i++) {
      const c = code[i];
      if (c === '{') stack.push({ start: i, level: [] });
      else if (c === '}') {
        const o = stack.pop();
        if (!o) continue;
        // The properties at this object's own level: text between `{` and `}` with the nested braces cut out.
        let own = '';
        let depth = 0;
        for (let k = o.start + 1; k < i; k++) {
          const ch = code[k];
          if (ch === '{' || ch === '[' || ch === '(') depth++;
          else if (ch === '}' || ch === ']' || ch === ')') depth--;
          else if (depth === 0) own += ch;
          if (depth === 0 && (ch === '}' || ch === ']' || ch === ')')) own += ' ';
        }
        if (!/(^|[\s,])type\s*:/.test(own) || !/(^|[\s,])title\s*(:|,|$)/.test(own.trimEnd())) continue;
        // The type's expression in the original source.
        const body = src.slice(o.start + 1, i);
        const bodyBlank = code.slice(o.start + 1, i);
        const m = /(^|[\s,{])type\s*:\s*/.exec(bodyBlank);
        if (!m) continue;
        const from = m.index + m[0].length;
        let nest = 0;
        let to = from;
        while (to < bodyBlank.length) {
          const ch = bodyBlank[to];
          if ('([{'.includes(ch)) nest++;
          else if (')]}'.includes(ch)) nest--;
          else if (ch === ',' && nest === 0) break;
          to++;
        }
        const typeExpr = body.slice(from, to).trim();
        const types = [...typeExpr.matchAll(/'([^'\\]*)'|"([^"\\]*)"/g)].map((x) => x[1] ?? x[2]);
        const computed = [...typeExpr.matchAll(/`([^`$]*)\$\{/g)].map((x) => x[1]);
        const plainTemplate = [...typeExpr.matchAll(/`([^`$]*)`/g)].map((x) => x[1]);
        const lm = /(^|[\s,{])link\s*:\s*/.exec(bodyBlank);
        let linkExpr = '';
        if (lm) {
          let d = 0;
          let e = lm.index + lm[0].length;
          while (e < bodyBlank.length) {
            const ch = bodyBlank[e];
            if ('([{'.includes(ch)) d++;
            else if (')]}'.includes(ch)) d--;
            else if (ch === ',' && d === 0) break;
            e++;
          }
          linkExpr = body.slice(lm.index + lm[0].length, e).trim();
        }
        const all = [...types, ...plainTemplate];
        found.push({ file: rel, line: lineOf(src, o.start), typeExpr, types: all, computed, dynamic: !all.length && !computed.length, linkExpr });
      }
    }
  }
  return found;
}
