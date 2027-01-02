import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_PERMISSIONS } from '../src/config/permissions.js';
import { COMPUTED, FAIL_SAFE, FAIL_SAFE_HR, RULES, audiencesOf, linkKind, partnerPageNeeds, pathOf, ruleFor, staffPageNeeds } from '../src/services/notification-rules.js';
import { GATED_ENTITIES, GATED_PERMISSIONS, OPEN_ENTITIES, gateOf, isClassified } from '../src/realtime/entities.js';
import { NOTICE_TYPES } from '../src/modules/olddata/catalog.js';
import { permissionsOf } from '../src/modules/partners/staff.js';
import { jsFiles, scanNotices } from './notice-scan.js';

const SRC = path.resolve(import.meta.dirname, '../src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

/** The single-word types the code sends; every other type is written `area.what`. */
const SINGLE_WORD = ['team', 'plan', 'platform', 'partner'];
const isType = (t) => /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(t) || SINGLE_WORD.includes(t);

/** Places that have `type:` and `title:` in an object without it being a notification (a guide step, a document or task type). */
const NOT_NOTICES = [
  ['modules/hrms/documents.js', 'doc.type'],
  ['modules/hrms/documents.js', 'd.type'],
  ['services/task.service.js', 't.type'],
  ['modules/hrms/directory.js', 'd.type'],
];
/** Notices whose type is a value read from a table the tests read below. */
const TABLES = ['def.type', 'NOTICE_TYPES.received', 'NOTICE_TYPES.handled'];

const notifiers = (rel) => !/^(modules\/guide|scripts|models|validators|config)\//.test(rel);
const found = scanNotices(SRC, { only: notifiers });

describe('notification registry (services/notification-rules.js)', () => {
  it('describes every entry with a known kind of login and real permissions', () => {
    const portalPerms = new Set([...permissionsOf('vendor'), ...permissionsOf('dealer'), ...permissionsOf('distributor')]);
    for (const [type, rule] of Object.entries(RULES)) {
      const kinds = audiencesOf(rule);
      expect(kinds.length, type).toBeGreaterThan(0);
      for (const k of kinds) expect(['staff', 'partner', 'customer'], `${type}: ${k}`).toContain(k);
      for (const p of [].concat(rule.needs ?? [])) expect(ALL_PERMISSIONS, `${type} needs ${p}`).toContain(p);
      for (const p of [].concat(rule.partnerNeeds ?? [])) expect([...portalPerms], `${type} partnerNeeds ${p}`).toContain(p);
      if (rule.needs) expect(kinds, `${type}: a staff permission is for staff`).toContain('staff');
    }
  });

  it('keeps the portal types apart from the company types', () => {
    // What the partner network sends to both kinds of login: a dealer's order, return, shortage or claim goes to its distributor's portal
    // logins, or to the company's staff when it buys from the company.
    const SHARED = ['partner', 'partner.order', 'partner.return', 'partner.shortage', 'partner.claim'];
    for (const [type, rule] of Object.entries(RULES)) {
      const kinds = audiencesOf(rule);
      if (type.startsWith('portal.')) expect(kinds, type).toEqual(['partner']);
      else if (SHARED.includes(type)) {
        // One notice text for the company's staff (a link into the CRM) and a partner's logins (a link into the portal): strict, so a login that
        // may not open its page is sent nothing.
        expect(kinds.slice().sort(), type).toEqual(['partner', 'staff']);
        expect(rule.strict, type).toBe(true);
      }
      else expect(kinds, `${type} is for the company's own people`).toEqual(['staff']);
    }
  });

  it('gives the HR module its rule: HR and the Super Admin get the administrative notices, an employee only news, invitations and their own tickets', () => {
    const employee = Object.entries(RULES).filter(([, r]) => r.hr === 'employee').map(([t]) => t).sort();
    expect(employee).toEqual([
      'hrms.announcement', 'hrms.announcement.reminder', 'hrms.document.ready',
      'hrms.event.cancel', 'hrms.event.invite', 'hrms.event.reminder', 'hrms.event.update',
      'hrms.grievance.closed', 'hrms.grievance.reopen', 'hrms.grievance.reply', 'hrms.grievance.resolved', 'hrms.grievance.status',
    ]);
    for (const [type, rule] of Object.entries(RULES)) {
      if (!type.startsWith('hrms.')) continue;
      expect(audiencesOf(rule), `${type}: never a partner's login`).toEqual(['staff']);
      expect(rule.strict, type).toBe(true);
      expect(rule.needs, type).toEqual(rule.hr === 'employee' ? ['hrms.self'] : ['hrms.manage']);
    }
    // A type the HR module adds later and nobody registered is for HR alone.
    expect(ruleFor('hrms.something.new')).toEqual({ rule: FAIL_SAFE_HR, known: false });
    expect(FAIL_SAFE_HR.needs).toEqual(['hrms.manage']);
  });

  it('fails safe for a type it does not know: the named staff login only', () => {
    const r = ruleFor('brand.new_type');
    expect(r.known).toBe(false);
    expect(r.rule).toEqual(FAIL_SAFE);
    expect(audiencesOf(r.rule)).toEqual(['staff']);
    expect(ruleFor('portal.order').known).toBe(true);
    expect(ruleFor('constructor').known).toBe(false); // names on Object.prototype are not entries
  });

  it('knows every type the source sends (a new type without an entry fails here)', () => {
    const typesInSource = new Set();
    for (const n of found) {
      for (const t of n.types) if (isType(t)) typesInSource.add(t);
    }
    const missing = [...typesInSource].filter((t) => !Object.hasOwn(RULES, t)).sort();
    expect(missing, `add these types to services/notification-rules.js: ${missing.join(', ')}`).toEqual([]);
    // It found the bulk of them (a scanner that finds nothing would pass the check above).
    expect(typesInSource.size).toBeGreaterThan(90);
    for (const known of ['lead.assigned', 'hrms.exit.new', 'portal.payment', 'leave.request', 'olddata.received', 'team', 'partner']) expect(typesInSource.has(known) || Object.hasOwn(RULES, known), known).toBe(true);
  });

  it('knows the types that are built from a fixed start and an ending', () => {
    const starts = new Set();
    for (const n of found) for (const c of n.computed) starts.add(c);
    const unregistered = [...starts].filter((c) => !COMPUTED.some((k) => k.prefix === c));
    expect(unregistered, 'a type built as `prefix${...}` must be listed in COMPUTED with its endings').toEqual([]);
    for (const { prefix, endings } of COMPUTED) for (const e of endings) expect(Object.hasOwn(RULES, `${prefix}${e}`), `${prefix}${e}`).toBe(true);
  });

  it('knows the types read from tables', () => {
    // A type written as a variable must be a table the tests below read, never an unregistered literal.
    const SCHEMA_TYPE = /^(String|Number|ObjectId|Date|Boolean|Mixed|Buffer|Map|\[.*\]|Schema\.Types\.\w+|mongoose\.Schema\.Types\.\w+)$/;
    const SENDS = /\b(notify|notifyMany|notifyPerm|tellMany|tellPartner|tellStaff|tellSuperAdmins|tellHr|tellManagers|tellOfficers|tellEmployee|tellNew|tellAssignee)\(/;
    const dynamic = found.filter((n) => n.dynamic && !SCHEMA_TYPE.test(n.typeExpr) && SENDS.test(read(n.file))).filter((n) => !NOT_NOTICES.some(([f, e]) => f === n.file && e === n.typeExpr));
    for (const n of dynamic) {
      if (n.file === 'modules/notifications/seed.js') continue; // the demo history: rows copied from the list above
      expect(TABLES, `${n.file}:${n.line} sends a type held in a variable (${n.typeExpr}): register its values and list the expression here`).toContain(n.typeExpr);
    }
    for (const t of Object.values(NOTICE_TYPES)) expect(Object.hasOwn(RULES, t), t).toBe(true);
    // The hand-over of a leaver's work names its types in a table.
    const handover = [...read('modules/hrms/exit-handover.js').matchAll(/^\s+type: '([a-z_.]+)'/gm)].map((m) => m[1]);
    expect(handover.sort()).toEqual(['customer.assigned', 'lead.assigned', 'task.assigned']);
    for (const t of handover) expect(Object.hasOwn(RULES, t), t).toBe(true);
  });

  it('sends each type a link that belongs to the kind of login it is for', () => {
    const wrong = [];
    for (const n of found) {
      const lit = /^['`](\/[^'`$]*)/.exec(n.linkExpr)?.[1];
      if (!lit) continue;
      for (const t of n.types.filter((x) => Object.hasOwn(RULES, x))) {
        const kinds = audiencesOf(RULES[t]);
        if (kinds.length > 1) continue;
        const kind = linkKind(lit);
        if ((kinds[0] === 'partner') !== (kind === 'portal')) wrong.push(`${n.file}:${n.line} ${t} -> ${lit}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  /**
   * The type a call passes, as the list of types it may be: a `type:` in its own notice (which wins), else the one of the
   * `const notice = {...}` it spreads. A condition (`a ? 'x' : 'y'`) gives several.
   */
  const typesOfCall = (text, at) => {
    let depth = 0;
    let end = at;
    for (let i = text.indexOf('(', at); i < text.length; i += 1) {
      if (text[i] === '(') depth += 1;
      else if (text[i] === ')' && (depth -= 1) === 0) { end = i; break; }
    }
    const call = text.slice(at, end);
    const lit = (expr) => [...expr.matchAll(/'([a-z][a-z0-9_.]*)'/g)].map((m) => m[1]);
    const own = /\btype:\s*([^,}]+)/.exec(call);
    if (own) return lit(own[1]);
    const spread = /\.\.\.(\w+)/.exec(call);
    if (!spread) return [];
    const def = new RegExp(`(?:const|let)\\s+${spread[1]}\\s*=\\s*\\{[^]*?\\btype:\\s*([^,}]+)`).exec(text.slice(Math.max(0, at - 4000), at));
    return def ? lit(def[1]) : [];
  };

  it('registers for partner logins every type the code tells a partner, and for staff every type it tells the company\'s staff', () => {
    const missing = [];
    let calls = 0;
    for (const file of jsFiles(SRC)) {
      const text = fs.readFileSync(file, 'utf8');
      const rel = path.relative(SRC, file).replaceAll('\\', '/');
      for (const [fn, kind] of [['tellPartner', 'partner'], ['tellStaff', 'staff'], ['tellSuperAdmins', 'staff']]) {
        for (const m of text.matchAll(new RegExp(`\\b${fn}\\(`, 'g'))) {
          if (/function\s+$/.test(text.slice(Math.max(0, m.index - 20), m.index))) continue;
          calls += 1;
          const types = typesOfCall(text, m.index).filter((t) => Object.hasOwn(RULES, t));
          if (types.length && !types.some((t) => audiencesOf(RULES[t]).includes(kind))) missing.push(`${rel}: ${fn} sends ${types.join(' or ')}, which is not registered for ${kind} logins`);
        }
      }
    }
    expect(calls).toBeGreaterThan(40);
    expect(missing).toEqual([]);
  });
});

describe('the source scan', () => {
  it('finds a new type, however it is written, and ignores braces inside strings', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notice-scan-'));
    try {
      fs.writeFileSync(path.join(dir, 'a.js'), [
        "await notify(t, u, { type: 'zzz.plain', title: 'Hello {not a brace', link: '/x' });",
        "await notify(t, u, { type: ok ? 'zzz.first' : 'zzz.second', title: `a ${n} } b`, body });",
        "await notify(t, u, { type: `zzz.${kind}`, title });",
        "await notify(t, u, { type: variable, title: 'x' });",
        "const fine = { type: 'zzz.not_a_notice', name: 'no title here' };",
        '// { type: "zzz.in_a_comment", title: "x" }',
      ].join('\n'));
      const got = scanNotices(dir);
      expect(got.flatMap((n) => n.types).sort()).toEqual(['zzz.first', 'zzz.plain', 'zzz.second']);
      expect(got.flatMap((n) => n.computed)).toEqual(['zzz.']);
      expect(got.filter((n) => n.dynamic).map((n) => n.typeExpr)).toEqual(['variable']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('links', () => {
  it('only an in-app path is a link', () => {
    expect(pathOf('/leads/1?x=2#y')).toBe('/leads/1');
    expect(pathOf('https://evil.example/x')).toBeNull();
    expect(pathOf('//evil.example/x')).toBeNull();
    expect(pathOf('javascript:alert(1)')).toBeNull();
    expect(pathOf('\\\\server\\share')).toBeNull();
    expect(pathOf('')).toBeNull();
    expect(linkKind('/portal/money?tab=checks')).toBe('portal');
    expect(linkKind('/portalx')).toBe('staff');
    expect(linkKind('/hrms/exits?exit=1')).toBe('staff');
    expect(linkKind('https://x.example')).toBe('none');
  });

  it('knows the permission that opens a page', () => {
    expect(staffPageNeeds('/hrms/exits?exit=1')).toEqual(['hrms.manage']);
    expect(staffPageNeeds('/hrms/updates?post=1')).toEqual(['hrms.self']);
    expect(staffPageNeeds('/billing?tab=checks')).toEqual(['billing.view']);
    expect(staffPageNeeds('/services/crew')).toEqual(['services.assign']);
    expect(staffPageNeeds('/services/5')).toEqual(['services.view']);
    expect(staffPageNeeds('/profile')).toBeNull();
    expect(staffPageNeeds('/old-data')).toEqual(['olddata.upload']);
    expect(partnerPageNeeds('/portal/money?tab=checks')).toEqual(['money.view']);
    expect(partnerPageNeeds('/portal/buying/abc')).toEqual(['buying.view', 'selling.view', 'stock.view']);
    expect(partnerPageNeeds('/portal/buying?tab=orders')).toEqual(['buying.view']);
    expect(partnerPageNeeds('/portal')).toBeNull();
    expect(partnerPageNeeds('/portal/account')).toBeNull();
  });

  it('names real permissions for every page', () => {
    const portalPerms = new Set([...permissionsOf('vendor'), ...permissionsOf('dealer')]);
    // Probed through the lookups: every listed start answers with permissions that exist.
    for (const start of ['/dashboard', '/todo', '/leads', '/customers', '/services', '/billing', '/payments', '/team', '/reports', '/settings', '/audit', '/actions', '/ai-calls', '/attendance', '/calls', '/chat', '/field-visits', '/holidays', '/issues', '/mail', '/messages', '/old-data', '/outreach', '/partners', '/payroll', '/projects', '/rewards', '/vacancies', '/warehouses', '/warranty', '/whatsapp', '/hrms']) {
      const needs = staffPageNeeds(start);
      expect(needs, start).toBeTruthy();
      for (const p of needs) expect(ALL_PERMISSIONS, `${start}: ${p}`).toContain(p);
    }
    for (const start of ['/portal/requests', '/portal/orders', '/portal/claims', '/portal/bills', '/portal/money', '/portal/messages', '/portal/team', '/portal/buying', '/portal/selling', '/portal/stock', '/portal/warranty', '/portal/rewards', '/portal/reports']) {
      const needs = partnerPageNeeds(start);
      expect(needs, start).toBeTruthy();
      for (const p of needs) expect([...portalPerms], `${start}: ${p}`).toContain(p);
    }
  });
});

describe('what each kind of change is heard by (realtime/entities.js)', () => {
  /** Every entity name the code gives a `changed` event, read from the source. */
  function entitiesInSource() {
    const names = new Set();
    for (const file of jsFiles(SRC)) {
      const src = fs.readFileSync(file, 'utf8');
      if (!src.includes("'changed'")) continue;
      for (const m of src.matchAll(/emitToTenant\([^;\n]*?'changed'\s*,\s*\{\s*entity\s*:/g)) {
        // The expression, from the original text: up to the closing brace of the payload.
        const from = m.index + m[0].length;
        let depth = 0;
        let to = from;
        while (to < src.length && !((src[to] === '}' || src[to] === ',') && depth === 0)) { if (src[to] === '{') depth++; else if (src[to] === '}') depth--; to++; }
        const expr = src.slice(from, to);
        for (const lit of expr.matchAll(/(?<!===\s*)'([a-z][a-z0-9-]*)'/g)) names.add(lit[1]);
      }
    }
    return names;
  }

  it('classifies every entity the code emits', () => {
    const names = entitiesInSource();
    expect(names.size).toBeGreaterThan(25);
    const unclassified = [...names].filter((e) => !isClassified(e)).sort();
    expect(unclassified, `add these to realtime/entities.js: ${unclassified.join(', ')}`).toEqual([]);
  });

  it('gates a module by permissions that exist, and keeps open lists out of the gated set', () => {
    for (const [entity, perms] of Object.entries(GATED_ENTITIES)) {
      expect(perms.length, entity).toBeGreaterThan(0);
      for (const p of perms) expect(ALL_PERMISSIONS, `${entity}: ${p}`).toContain(p);
    }
    for (const e of OPEN_ENTITIES) expect(gateOf(e), e).toBeNull();
    expect(new Set(GATED_PERMISSIONS).size).toBe(GATED_PERMISSIONS.length);
    // The modules the owner named are gated: money, pay, HR, Old Data is not a live list (it goes to people directly), audit and settings are never sent company-wide.
    for (const e of ['billing', 'payroll', 'hrms', 'payment-checks', 'vendors', 'whatsapp', 'aicalls']) expect(gateOf(e), e).toBeTruthy();
    expect(gateOf('hrms')).not.toContain('payroll.self');
  });
});
