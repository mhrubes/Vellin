const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, Notification, dialog } = require('electron');
const { execFile } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const scheduler = require('./lib/scheduler');
const pc = require('./lib/pc');
const createAudit = require('./lib/audit');

if (!app.requestSingleInstanceLock()) app.quit();
app.setAppUserModelId('cz.vellin.app'); // vlastní identita aplikace na hlavním panelu Windows

const WARN_SECONDS = 30;          // odpočet Windows před vypnutím/restartem (jde zrušit)
const MISSED_GRACE_MS = 2 * 60e3; // plán starší než 2 min se při startu zahodí, nespustí se
const AUTOSTART = process.argv.includes('--autostart');
const ICON = path.join(__dirname, 'assets', 'icon.ico');
// Výchozí katalog práv a výchozí role jsou v permissions.json (ne v kódu)
const PERM = require('./permissions.json');
const GROUPS = PERM.groups;
const ALL = GROUPS.flatMap(g => g.perms.map(p => p.key));
const REQUIRES = Object.fromEntries(GROUPS.flatMap(g => g.perms.filter(p => p.requires).map(p => [p.key, p.requires])));
const READONLY_DEFAULT = PERM.defaults.readonly.grant;
const ACTION_LABEL = { s: 'Vypnutí', r: 'Restart', h: 'Hibernace' };
const REPEATS = ['none', 'daily', 'weekdays', 'weekly'];

let win = null, tray = null, quitting = false;
let plans = [];
let auditLog = null;

// ---------- Čas ----------
const { localIso, isWeekend, nextOccurrence } = require('./lib/time');

// ---------- Úložiště: JSON soubory v %APPDATA%\vellin ----------
//   user.json   – preference uživatele (téma, pořadí a sbalení karet, velikost okna, odhlášení, upozornění, úlohy)
//   system.json – systémové věci (autostart + prodleva, skrytý start, plány vypnutí, role, uživatelé, heslo ADMIN)
//   audit.json  – protokol akcí
const dataPath = n => path.join(app.getPath('userData'), n);
function readJson(n) { try { return JSON.parse(fs.readFileSync(dataPath(n), 'utf8')); } catch { return null; } }
function writeJson(n, obj) {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  const p = dataPath(n);
  fs.writeFileSync(p + '.tmp', JSON.stringify(obj, null, 2));
  fs.renameSync(p + '.tmp', p); // atomický zápis, ať soubor nezůstane poloviční
}
const clamp = (v, lo, hi, d) => Math.max(lo, Math.min(hi, Math.floor(Number(v)) || d));
const clamp0 = (v, lo, hi, d) => Number.isFinite(Number(v)) && v !== '' && v !== null ? Math.max(lo, Math.min(hi, Math.floor(Number(v)))) : d; // povolí i 0
const strs = a => Array.isArray(a) ? a.filter(x => typeof x === 'string') : [];

function sanitizeUser(u = {}) {
  return {
    theme: u.theme === 'light' ? 'light' : 'dark',
    dashOrder: strs(u.dashOrder),
    collapsed: strs(u.collapsed),
    tasks: Array.isArray(u.tasks)
      ? u.tasks.filter(t => t && typeof t.id === 'string' && typeof t.title === 'string' && typeof t.when === 'string')
          .map(t => ({
            id: t.id, title: t.title.slice(0, 200), when: t.when,
            done: !!t.done, repeat: ['none', 'daily', 'weekly'].includes(t.repeat) ? t.repeat : 'none', reminded: !!t.reminded,
            at: /^d{2}:d{2}$/.test(t.at || '') ? t.at : t.when.slice(11, 16)
          }))
      : [],
    winWidth: clamp(u.winWidth, 820, 7680, 1100),
    winHeight: clamp(u.winHeight, 600, 4320, 760),
    idleMinutes: Number.isFinite(+u.idleMinutes) && +u.idleMinutes > 0 ? Math.round(Math.max(5 / 60, Math.min(60, +u.idleMinutes)) * 6000) / 6000 : 5, // minuty (i zlomky), min. 5 s
    notifyMinutes: clamp0(u.notifyMinutes, 0, 120, 5), // upozornění před naplánovanou akcí, 0 = vypnuto
    taskNotify: u.taskNotify === undefined ? true : !!u.taskNotify, // připomínky úloh
    _migrated: !!u._migrated
  };
}
// Role: „admin“ má vždy všechna práva (nejde změnit ani smazat), „readonly“ nejde smazat
// Práva role se ukládají jako mapa { "klíč": true/false } pro všechna práva z katalogu
function permMap(p) {
  const on = Array.isArray(p) ? k => p.includes(k) : k => !!(p && p[k]); // přijme i pole klíčů
  const m = Object.fromEntries(ALL.map(k => [k, on(k)]));
  for (const k of ALL) if (m[k] && REQUIRES[k] && !m[REQUIRES[k]]) m[k] = false; // „měnit“ bez „zobrazit“ nejde
  return m;
}
const allTrue = () => Object.fromEntries(ALL.map(k => [k, true]));
// Hierarchie: každá role (kromě admina) je odvozená z rodičovské role ("parent") a nikdy nemá víc práv než rodič
function sanitizeRoles(list) {
  const out = [], seen = new Set(['admin']);
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || typeof r.id !== 'string' || typeof r.name !== 'string' || seen.has(r.id)) continue;
    seen.add(r.id);
    // Nová práva v katalogu (klíč v uloženém souboru zatím chybí) dostane výchozí role „readonly“ podle permissions.json
    let rawPerms = r.perms;
    if (r.id === 'readonly' && rawPerms && !Array.isArray(rawPerms)) {
      rawPerms = { ...rawPerms };
      for (const k of READONLY_DEFAULT) if (!(k in rawPerms)) rawPerms[k] = true;
    }
    out.push({ id: r.id, name: r.name.trim().slice(0, 40) || 'Role', parent: typeof r.parent === 'string' ? r.parent : 'admin', perms: permMap(rawPerms) });
  }
  if (!out.some(r => r.id === 'readonly'))
    out.unshift({ id: 'readonly', name: PERM.defaults.readonly.name, parent: PERM.defaults.readonly.parent || 'admin', perms: permMap(READONLY_DEFAULT) });
  // ADMIN má vždy všechno true, ať je v souboru cokoli
  const roles = [{ id: 'admin', name: PERM.defaults.admin.name, parent: null, perms: allTrue() }, ...out];
  roles.forEach(r => { r.system = r.id === 'admin' || r.id === 'readonly'; }); // systémové role nejdou nikdy smazat
  const byId = Object.fromEntries(roles.map(r => [r.id, r]));
  const done = new Set(['admin']);
  const fix = (r, stack = []) => {
    if (done.has(r.id)) return;
    if (!byId[r.parent] || r.parent === r.id || stack.includes(r.parent)) r.parent = 'admin'; // neplatný/cyklický rodič
    const p = byId[r.parent];
    fix(p, [...stack, r.id]);
    for (const k of ALL) if (r.perms[k] && !p.perms[k]) r.perms[k] = false; // nikdy víc než rodič
    r.perms = permMap(r.perms);
    done.add(r.id);
  };
  roles.forEach(r => fix(r));
  return roles;
}

// Všichni potomci role (děti, jejich děti, ...)
const descendantsOf = (roles, id) => {
  const out = [], q = [id];
  while (q.length) { const p = q.shift(); for (const c of roles) if (c.parent === p && !out.includes(c.id)) { out.push(c.id); q.push(c.id); } }
  return out;
};
// Vypočítá dopad změny role (bez uložení): odebraná práva v samotné roli i ve všech odvozených rolích
function planChange(roles, r) {
  const next = roles.map(x => ({ ...x, perms: { ...x.perms } }));
  const forbidden = r.id ? [r.id, ...descendantsOf(next, r.id)] : [];
  let par = next.find(x => x.id === r.parent) || next[0];
  if (forbidden.includes(par.id)) par = next[0]; // role nemůže být odvozená sama ze sebe ani ze svého potomka
  const wanted = permMap(r.perms);
  for (const k of ALL) if (wanted[k] && !par.perms[k]) wanted[k] = false;
  const cur = r.id && next.find(x => x.id === r.id);
  let target, selfRemoved = [];
  if (cur) {
    selfRemoved = ALL.filter(k => cur.perms[k] && !permMap(wanted)[k]);
    Object.assign(cur, { name: r.name, parent: par.id, perms: permMap(wanted) });
    target = cur;
  } else {
    target = { id: 'r' + Math.random().toString(36).slice(2, 8), name: r.name, parent: par.id, system: false, perms: permMap(wanted) };
    next.push(target);
  }
  const impact = [], q = [target.id];
  while (q.length) {
    const pid = q.shift(), p = next.find(x => x.id === pid);
    for (const c of next.filter(x => x.parent === pid)) {
      const before = c.perms, trimmed = { ...before };
      for (const k of ALL) if (trimmed[k] && !p.perms[k]) trimmed[k] = false;
      c.perms = permMap(trimmed);
      const removed = ALL.filter(k => before[k] && !c.perms[k]);
      if (removed.length) impact.push({ id: c.id, name: c.name, removed });
      q.push(c.id);
    }
  }
  const hit = new Set([...impact.map(i => i.id), ...(selfRemoved.length ? [target.id] : [])]);
  const users = sys.users.filter(u => hit.has(u.role)).map(u => u.name); // uživatelé mají práva své role → ztratí je automaticky
  return { roles: next, target, selfRemoved, impact, users };
}
const isHex = v => typeof v === 'string' && /^[0-9a-f]{32,256}$/.test(v);
const sanitizeAuth = a => (a && isHex(a.salt) && isHex(a.hash)) ? { salt: a.salt, hash: a.hash } : null;
// Uživatel: { name, role, salt, hash, perms, mustChange }. perms = co z práv své role smí (nikdy víc než role)
const USER_NAME_RE = /^[A-Z0-9_.-]{2,32}$/;
function sanitizeUsers(list, roles) {
  const byId = Object.fromEntries(roles.map(r => [r.id, r])), seen = new Set(['ADMIN']), out = [];
  for (const u of Array.isArray(list) ? list : []) {
    if (!u || typeof u.name !== 'string' || !isHex(u.salt) || !isHex(u.hash)) continue;
    const name = u.name.trim().toUpperCase();
    if (!USER_NAME_RE.test(name) || seen.has(name)) continue;
    seen.add(name);
    const role = byId[u.role] ? u.role : 'readonly';
    const p = permMap(u.perms);
    for (const k of ALL) if (p[k] && !byId[role].perms[k]) p[k] = false;
    out.push({ name, role, salt: u.salt, hash: u.hash, perms: permMap(p), mustChange: !!u.mustChange });
  }
  return out;
}
function sanitizePlans(list) {
  return (Array.isArray(list) ? list : [])
    .filter(p => p && typeof p.id === 'string' && ['s', 'r', 'h'].includes(p.action) && typeof p.when === 'string')
    .map(p => ({ id: p.id, action: p.action, when: p.when, repeat: REPEATS.includes(p.repeat) ? p.repeat : 'none', os: !!p.os, at: /^d{2}:d{2}$/.test(p.at || '') ? p.at : p.when.slice(11, 16) }));
}
function sanitizeSys(s = {}) {
  const roles = sanitizeRoles(s.roles);
  return {
    auth: sanitizeAuth(s.auth),
    roles,
    users: sanitizeUsers(s.users, roles),
    autostart: !!s.autostart,
    delay: Math.max(0, Math.min(600, Math.floor(Number(s.delay) || 0))),
    startHidden: !!s.startHidden,
    plans: sanitizePlans(s.plans)
  };
}
let user = sanitizeUser(), sys = sanitizeSys();
const saveUser = () => writeJson('user.json', user);
const saveSys = () => writeJson('system.json', sys);

function loadStores() {
  const u = readJson('user.json'), s = readJson('system.json');
  // Jednorázová migrace ze starých souborů settings.json a plans.json
  const old = readJson('settings.json') || {}, oldPlans = readJson('plans.json');
  user = sanitizeUser(u || { winWidth: old.winWidth, winHeight: old.winHeight, idleMinutes: old.idleMinutes });
  sys = sanitizeSys(s || { autostart: old.autostart, delay: old.delay, startHidden: old.startHidden, plans: oldPlans });
  if (!u) saveUser();
  saveSys(); // vždy: doplní role/výchozí práva a vynutí ADMIN = všechno true
  plans = sys.plans;
  auditLog = createAudit(dataPath('audit.json'));
}

// ---------- Přihlášení a práva ----------
// Heslo se nikdy neukládá v kódu: při prvním spuštění se nastaví a uloží jako solený scrypt hash do system.json.
const ADMIN_NAME = 'ADMIN';
let session = null; // přihlášený uživatel (drží hlavní proces)
let failures = 0, lockedUntil = 0;
const hashPw = (pw, salt) => crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 32).toString('hex');
const makeSecret = pw => { const salt = crypto.randomBytes(16).toString('hex'); return { salt, hash: hashPw(pw, salt) }; };
const verifyPw = (pw, rec) => {
  const a = Buffer.from(hashPw(pw, rec.salt), 'hex'), b = Buffer.from(rec.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
// Efektivní práva = práva role ∩ práva uživatele; ADMIN má vždy všechno; dokud uživatel nezmění vynucené heslo, nemá žádná
function effectivePerms(name) {
  if (name === ADMIN_NAME) return ALL;
  const u = sys.users.find(x => x.name === name);
  const role = u && sys.roles.find(r => r.id === u.role);
  return u && role && !u.mustChange ? ALL.filter(k => role.perms[k] && u.perms[k]) : [];
}
const can = k => effectivePerms(session).includes(k);
const DENY = { ok: false, error: 'Nemáš oprávnění k této akci.' };
const log = (action, detail) => auditLog?.add(session, action, detail);
const delay = ms => new Promise(r => setTimeout(r, ms));

// Uživatelská data pro renderer (synchronní snapshot při startu + patch)
ipcMain.on('user:getSync', e => { e.returnValue = { ...user, tasks: [] }; }); // úlohy se načítají až po přihlášení (tasks:list)
ipcMain.handle('user:patch', (_e, patch) => {
  if (!session || !patch || typeof patch !== 'object') return false;
  // nastavení chráněná právy (velikost okna, odhlášení, upozornění) jdou jen přes settings:set
  const { winWidth, winHeight, idleMinutes, notifyMinutes, taskNotify, tasks, ...safe } = patch; // úlohy: tasks:save (právo dash.tasks.edit)
  user = sanitizeUser({ ...user, ...safe });
  saveUser();
  return true;
});

// Úlohy na dashboardu: čtení vyžaduje dash.tasks, změny dash.tasks.edit
const visibleTasks = () => can('dash.tasks') ? user.tasks : [];
ipcMain.handle('tasks:list', () => visibleTasks());
ipcMain.handle('tasks:save', (_e, list) => {
  if (!can('dash.tasks.edit')) return DENY;
  const before = user.tasks.length;
  user = sanitizeUser({ ...user, tasks: list });
  saveUser();
  if (user.tasks.length !== before) log(user.tasks.length > before ? 'tasks.add' : 'tasks.delete', `Úlohy: ${before} → ${user.tasks.length}`);
  return { ok: true, tasks: user.tasks };
});

// ---------- Role a práva (system.json) ----------
ipcMain.handle('roles:catalog', () => GROUPS);
ipcMain.handle('roles:list', () => can('roles.view') || can('users.view') ? sys.roles : []);
function validateRole(r) {
  const name = String(r?.name || '').trim().slice(0, 40);
  if (!name) return { error: 'Zadej název role.' };
  if (r?.id === 'admin') return { error: 'Roli Administrátor nelze měnit.' };
  if (sys.roles.some(x => x.id !== r?.id && x.name.toLowerCase() === name.toLowerCase()))
    return { error: 'Role s tímto názvem už existuje.' };
  return { name };
}
// Náhled dopadu změny (nic se neukládá): které role a uživatelé o jaká práva přijdou
ipcMain.handle('roles:preview', (_e, r) => {
  if (!can('roles.manage')) return DENY;
  const v = validateRole(r);
  if (v.error) return { ok: false, error: v.error };
  const plan = planChange(sys.roles, { ...r, name: v.name });
  return { ok: true, parent: plan.target.parent, selfRemoved: plan.selfRemoved, impact: plan.impact, users: plan.users };
});
ipcMain.handle('roles:save', (_e, r) => {
  if (!can('roles.manage')) return DENY;
  const v = validateRole(r);
  if (v.error) return { ok: false, error: v.error };
  const plan = planChange(sys.roles, { ...r, name: v.name });
  sys.roles = plan.roles; // změna se promítne i do odvozených rolí
  saveSys();
  log(r.id ? 'roles.edit' : 'roles.add', `${v.name}${plan.impact.length ? ` (dopad na: ${plan.impact.map(i => i.name).join(', ')})` : ''}`);
  return { ok: true, roles: sys.roles };
});
// Počet uživatelů v každé roli (účet ADMIN se počítá do role Administrátor)
const roleUserCounts = () => {
  const c = Object.fromEntries(sys.roles.map(r => [r.id, 0]));
  c.admin += 1;
  sys.users.forEach(u => { if (u.role in c) c[u.role]++; });
  return c;
};
ipcMain.handle('roles:counts', () => can('roles.view') || can('users.view') ? roleUserCounts() : {});
// Smazat jde jen nesystémová role bez uživatelů; odvozené role se přesunou pod rodiče
function deleteBlock(id) {
  const role = sys.roles.find(r => r.id === id);
  if (!role) return 'Role neexistuje.';
  if (role.system) return 'Systémovou roli nelze smazat.';
  const n = roleUserCounts()[id] || 0;
  if (n > 0) return `Roli nelze smazat, má ${n} uživatel${n === 1 ? 'e' : 'ů'}.`;
  return null;
}
ipcMain.handle('roles:previewDelete', (_e, id) => {
  if (!can('roles.delete')) return DENY;
  const err = deleteBlock(id);
  if (err) return { ok: false, error: err };
  const role = sys.roles.find(r => r.id === id);
  const parent = sys.roles.find(r => r.id === role.parent) || sys.roles[0];
  return { ok: true, parentName: parent.name, children: sys.roles.filter(r => r.parent === id).map(r => r.name) };
});
ipcMain.handle('roles:remove', (_e, id) => {
  if (!can('roles.delete')) return DENY;
  const err = deleteBlock(id);
  if (err) return { ok: false, error: err };
  const role = sys.roles.find(r => r.id === id), up = role.parent || 'admin';
  sys.roles.forEach(r => { if (r.parent === id) r.parent = up; });
  sys.roles = sys.roles.filter(r => r.id !== id);
  saveSys();
  log('roles.delete', role.name);
  return { ok: true, roles: sys.roles };
});

// ---------- Přihlášení (IPC) ----------
ipcMain.handle('auth:status', () => ({ configured: !!sys.auth }));
ipcMain.handle('auth:setup', (_e, pw) => {
  if (sys.auth) return { ok: false, error: 'Heslo už je nastavené.' };
  if (typeof pw !== 'string' || pw.length < 1) return { ok: false, error: 'Zadej heslo.' };
  sys.auth = makeSecret(pw);
  saveSys();
  auditLog?.add(ADMIN_NAME, 'auth.setup', 'První nastavení hesla ADMIN');
  return { ok: true };
});
ipcMain.handle('auth:login', async (_e, userName, pw) => {
  const name = String(userName || '').trim().toUpperCase();
  if (Date.now() < lockedUntil)
    return { ok: false, error: `Příliš mnoho pokusů, zkus to za ${Math.ceil((lockedUntil - Date.now()) / 1000)} s.` };
  const rec = name === ADMIN_NAME ? sys.auth : sys.users.find(u => u.name === name);
  let ok = false;
  if (rec && typeof pw === 'string') ok = verifyPw(pw, rec);
  if (ok) {
    failures = 0; session = name;
    log('auth.login', rec.mustChange ? 'vyžadována změna hesla' : '');
    return { ok: true, user: name, mustChange: !!rec.mustChange };
  }
  auditLog?.add('–', 'auth.fail', `Neúspěšné přihlášení: ${name.slice(0, 32) || '(prázdné)'}`);
  if (++failures >= 5) { lockedUntil = Date.now() + 30e3; failures = 0; auditLog?.add('–', 'auth.lock', 'Přihlášení zablokováno na 30 s'); }
  await delay(700); // zpomalení hádání hesla
  return { ok: false, error: 'Neplatné přihlašovací údaje.' };
});
ipcMain.handle('auth:logout', (_e, reason) => { if (session) log('auth.logout', reason ? String(reason).slice(0, 60) : ''); session = null; return true; });
// Práva přihlášeného uživatele podle relace v hlavním procesu
ipcMain.handle('auth:perms', () => effectivePerms(session));
ipcMain.handle('auth:changePassword', async (_e, oldPw, newPw) => {
  if (!session) return DENY;
  const rec = session === ADMIN_NAME ? sys.auth : sys.users.find(u => u.name === session);
  if (!rec || typeof oldPw !== 'string' || !verifyPw(oldPw, rec)) {
    log('auth.pwfail', 'Špatné současné heslo při změně');
    await delay(700);
    return { ok: false, error: 'Současné heslo není správné.' };
  }
  if (typeof newPw !== 'string' || newPw.length < 1) return { ok: false, error: 'Zadej nové heslo.' };
  if (newPw === oldPw) return { ok: false, error: 'Nové heslo musí být jiné než současné.' };
  Object.assign(rec, makeSecret(newPw));
  if (rec !== sys.auth) rec.mustChange = false;
  saveSys();
  log('auth.password', 'Změna vlastního hesla');
  return { ok: true };
});

// ---------- Uživatelé ----------
const userView = u => ({ name: u.name, role: u.role, perms: u.perms, mustChange: !!u.mustChange }); // hash a sůl se ven nepředávají
ipcMain.handle('users:list', () => can('users.view') ? sys.users.map(userView) : []);
ipcMain.handle('users:save', (_e, p) => {
  if (!can('users.manage')) return DENY;
  const name = String(p?.name || '').trim().toUpperCase();
  if (name === ADMIN_NAME) return { ok: false, error: 'Účet ADMIN nelze tímto způsobem měnit.' };
  if (!USER_NAME_RE.test(name)) return { ok: false, error: 'Jméno: 2–32 znaků (písmena, číslice, _ . -).' };
  const role = sys.roles.find(r => r.id === p?.role);
  if (!role) return { ok: false, error: 'Vyber roli.' };
  const existing = sys.users.find(u => u.name === name);
  if (p?.isNew && existing) return { ok: false, error: 'Uživatel s tímto jménem už existuje.' };
  if (!p?.isNew && !existing) return { ok: false, error: 'Uživatel neexistuje.' };
  const hasPw = typeof p?.password === 'string' && p.password.length > 0;
  if ((p?.isNew || hasPw) && !(typeof p.password === 'string' && p.password.length >= 1))
    return { ok: false, error: 'Zadej heslo.' };
  const perms = permMap(p?.perms);
  for (const k of ALL) if (perms[k] && !role.perms[k]) perms[k] = false; // nikdy víc než role
  const mustChange = p?.isNew ? p?.mustChange !== false : hasPw ? !!p?.mustChange : !!existing.mustChange;
  const rec = { name, role: role.id, perms: permMap(perms), mustChange, ...(existing && !hasPw ? { salt: existing.salt, hash: existing.hash } : makeSecret(p.password)) };
  if (existing) Object.assign(existing, rec); else sys.users.push(rec);
  saveSys();
  log(p.isNew ? 'users.add' : 'users.edit', `${name} (role: ${role.name}${hasPw && !p.isNew ? ', nové heslo' : ''})`);
  return { ok: true, users: sys.users.map(userView) };
});
ipcMain.handle('users:remove', (_e, name) => {
  if (!can('users.delete')) return DENY;
  const n = String(name || '').toUpperCase();
  if (n === ADMIN_NAME) return { ok: false, error: 'Účet ADMIN nelze smazat.' };
  if (n === session) return { ok: false, error: 'Nelze smazat právě přihlášeného uživatele.' };
  if (!sys.users.some(u => u.name === n)) return { ok: false, error: 'Uživatel neexistuje.' };
  sys.users = sys.users.filter(u => u.name !== n);
  saveSys();
  log('users.delete', n);
  return { ok: true, users: sys.users.map(userView) };
});

// ---------- Nastavení (sloučený pohled pro stránku Nastavení) ----------
// Dev (electron.exe + složka projektu) vs. zabalená aplikace
const loginOpts = () => app.isPackaged
  ? { args: ['--autostart'] }
  : { path: process.execPath, args: [app.getAppPath(), '--autostart'] };
const applyLogin = () => app.setLoginItemSettings({ openAtLogin: sys.autostart, ...loginOpts() });
const settingsView = () => ({
  autostart: sys.autostart, delay: sys.delay, startHidden: sys.startHidden,
  winWidth: user.winWidth, winHeight: user.winHeight, idleMinutes: user.idleMinutes,
  notifyMinutes: user.notifyMinutes, taskNotify: user.taskNotify,
  registered: app.getLoginItemSettings(loginOpts()).openAtLogin
});
ipcMain.handle('settings:get', settingsView);
ipcMain.handle('settings:set', (_e, s) => {
  if (!session) return settingsView();
  const nextSys = sanitizeSys({ ...sys, autostart: s?.autostart, delay: s?.delay, startHidden: s?.startHidden });
  const nextUser = sanitizeUser({
    ...user, winWidth: s?.winWidth, winHeight: s?.winHeight, idleMinutes: s?.idleMinutes,
    notifyMinutes: s?.notifyMinutes, taskNotify: s?.taskNotify
  });
  // Každá skupina nastavení vyžaduje své právo „měnit“
  const changed = {
    'set.startup.edit': ['autostart', 'delay', 'startHidden'].some(k => nextSys[k] !== sys[k]),
    'set.security.edit': nextUser.idleMinutes !== user.idleMinutes,
    'set.window.edit': nextUser.winWidth !== user.winWidth || nextUser.winHeight !== user.winHeight,
    'set.notify.edit': nextUser.notifyMinutes !== user.notifyMinutes || nextUser.taskNotify !== user.taskNotify
  };
  for (const [perm, on] of Object.entries(changed)) if (on && !can(perm)) return { ...settingsView(), denied: true };
  const what = Object.entries(changed).filter(([, on]) => on).map(([k]) => k.split('.')[1]);
  sys = nextSys; user = nextUser;
  plans = sys.plans;
  saveSys(); saveUser();
  applyLogin();
  if (what.length) log('settings.edit', what.join(', '));
  return settingsView();
});

// Restart z aplikace: přihlášení a stránka se obnoví (jednorázově, platnost 30 s)
const RESUME_HASHES = ['', '#dashboard', '#shutdown', '#pc', '#settings', '#roles', '#users', '#audit'];
let resume = null;
function consumeResume() {
  const r = readJson('resume.json');
  try { fs.unlinkSync(dataPath('resume.json')); } catch {}
  if (r && typeof r.user === 'string' && RESUME_HASHES.includes(r.hash) && Date.now() < r.exp && (r.user === ADMIN_NAME || sys.users.some(u => u.name === r.user))) {
    resume = { user: r.user, hash: r.hash };
    session = r.user; // restart z přihlášené aplikace → relace pokračuje
  }
}
ipcMain.on('launch:getSync', e => { e.returnValue = resume; });
ipcMain.handle('app:restart', (_e, opts) => {
  if (!can('set.window.edit')) return false; // restart nabízí jen nastavení velikosti okna
  if (opts && typeof opts.user === 'string' && opts.user === session && RESUME_HASHES.includes(opts.hash)) {
    writeJson('resume.json', { user: opts.user.slice(0, 32), hash: opts.hash, exp: Date.now() + 30e3 });
  }
  log('app.restart', '');
  // Spustí novou instanci až po ukončení této (single-instance lock)
  quitting = true;
  app.relaunch({ args: process.argv.slice(1).filter(a => a !== '--autostart') });
  app.exit(0);
});
ipcMain.handle('screen:size', () => {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  return { width, height };
});

// ---------- Upozornění ----------
function notify(title, body) {
  try {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, icon: nativeImage.createFromPath(ICON) });
    n.on('click', () => { win?.show(); win?.focus(); });
    n.show();
  } catch {}
}

// ---------- Plány ----------
const visiblePlans = () => can('shutdown.view') || can('dash.tasks') ? plans : [];
function savePlans() {
  sys.plans = plans;
  saveSys();
  win?.webContents.send('plans:changed', visiblePlans());
  updateTray();
}
function runAction(action) {
  if (process.env.VELLIN_DRY_RUN) return auditLog?.add('–', 'plans.dryrun', `Zkušební režim: ${ACTION_LABEL[action]} se neprovedlo`);
  if (action === 'h') return execFile('shutdown.exe', ['/h'], { windowsHide: true }, () => {});
  const flag = action === 'r' ? '/r' : '/s';
  execFile('shutdown.exe', [flag, '/t', String(WARN_SECONDS), '/c', 'Planovane z aplikace Vellin'], { windowsHide: true }, () => {});
}
const notified = new Set(); // plány, o kterých už upozornění před akcí proběhlo
function tickPlans(now) {
  let changed = false;
  for (const p of [...plans]) {
    const t = new Date(p.when).getTime();
    if (!Number.isFinite(t)) { plans = plans.filter(x => x.id !== p.id); changed = true; continue; }
    const mins = user.notifyMinutes;
    if (mins > 0 && t > now && t - now <= mins * 60e3 && !notified.has(p.id + p.when)) {
      notified.add(p.id + p.when);
      const left = Math.max(1, Math.ceil((t - now) / 60e3));
      notify('Vellin – blíží se naplánovaná akce', `${ACTION_LABEL[p.action]} PC za ${left} min (v ${p.when.slice(11)})`);
      if (visiblePlans().length) win?.webContents.send('plans:warn', { id: p.id, action: p.action, when: p.when, minutes: left });
    }
    if (t > now) continue;
    if (now - t <= MISSED_GRACE_MS) {
      if (!p.os) runAction(p.action); // plán ve Windows provádí Plánovač úloh sám
      auditLog?.add('–', 'plans.run', `${ACTION_LABEL[p.action]} (${p.when.replace('T', ' ')})${p.os ? ' – provedl Plánovač úloh Windows' : ''}`);
    } else {
      auditLog?.add('–', 'plans.missed', `${ACTION_LABEL[p.action]} (${p.when.replace('T', ' ')}) – zmeškáno, neprovedeno`);
    }
    const next = nextOccurrence(p.when, p.repeat, now, p.at);
    if (next) p.when = next;
    else { plans = plans.filter(x => x.id !== p.id); if (p.os) scheduler.unregister(p.id); }
    changed = true;
  }
  if (changed) savePlans();
}
// Připomínky úloh (user.tasks): při uplynutí termínu upozornění; opakované úlohy se posunou na další termín
function tickTasks(now) {
  if (!user.taskNotify) return;
  const due = [];
  for (const t of user.tasks) {
    if (t.done || t.reminded) continue;
    const when = new Date(t.when).getTime();
    if (!Number.isFinite(when) || when > now) continue;
    due.push(t.title);
    if (t.repeat !== 'none') { t.when = nextOccurrence(t.when, t.repeat, now, t.at) || t.when; t.reminded = false; }
    else t.reminded = true;
  }
  if (!due.length) return;
  notify(due.length === 1 ? 'Vellin – připomenutí úlohy' : `Vellin – ${due.length} úloh k vyřízení`, due.slice(0, 3).join('\n'));
  saveUser();
  win?.webContents.send('tasks:changed', visibleTasks());
}
function tick() { const now = Date.now(); tickPlans(now); tickTasks(now); }

ipcMain.handle('plans:list', () => visiblePlans());
ipcMain.handle('plans:add', async (_e, p) => {
  if (!can('shutdown.plan')) return DENY;
  const action = ['s', 'r', 'h'].includes(p?.action) ? p.action : null;
  const repeat = REPEATS.includes(p?.repeat) ? p.repeat : 'none';
  let when = String(p?.when || '');
  const d = new Date(when);
  if (!action || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(when) || isNaN(d) || d.getTime() <= Date.now())
    return { ok: false, error: 'Čas musí být v budoucnosti.' };
  if (repeat === 'weekdays' && isWeekend(d)) when = nextOccurrence(when, 'weekdays', 0, when.slice(11, 16)) || when; // víkend → pondělí
  const plan = { id: Math.random().toString(36).slice(2, 10), action, when, repeat, os: false, at: when.slice(11, 16) };
  let osError = null;
  if (p?.os !== false) {
    const r = await scheduler.register(plan, WARN_SECONDS);
    plan.os = r.ok;
    if (!r.ok) osError = r.error;
  }
  plans.push(plan);
  savePlans();
  log('plans.add', `${ACTION_LABEL[action]} ${when.replace('T', ' ')}${repeat !== 'none' ? `, opakování: ${repeat}` : ''}${plan.os ? ', Plánovač Windows' : ''}`);
  return { ok: true, plan, osError };
});
ipcMain.handle('plans:remove', async (_e, id) => {
  if (!can('shutdown.cancel')) return DENY;
  const p = plans.find(x => x.id === id);
  if (!p) return { ok: false, error: 'Plán neexistuje.' };
  if (p.os) await scheduler.unregister(p.id);
  plans = plans.filter(x => x.id !== id);
  savePlans();
  log('plans.cancel', `${ACTION_LABEL[p.action]} ${p.when.replace('T', ' ')}`);
  return { ok: true };
});
ipcMain.handle('shutdown:abort', () => new Promise(res => {
  if (!can('shutdown.abort')) return res(DENY);
  execFile('shutdown.exe', ['/a'], { windowsHide: true }, err => {
    if (!err) log('plans.abort', 'Zastaven běžící odpočet');
    res(err ? { ok: false, error: 'Žádný odpočet neběží.' } : { ok: true });
  });
}));

// ---------- Info o systému ----------
let lastCpu = os.cpus();
function cpuUsage() {
  const cur = os.cpus();
  let idle = 0, total = 0;
  cur.forEach((c, i) => {
    const p = lastCpu[i] || c;
    for (const k of Object.keys(c.times)) total += c.times[k] - p.times[k];
    idle += c.times.idle - p.times.idle;
  });
  lastCpu = cur;
  return total > 0 ? Math.round((1 - idle / total) * 100) : 0;
}
ipcMain.handle('sys:stats', () => {
  if (!can('dash.system')) return null;
  const net = [];
  for (const [name, list] of Object.entries(os.networkInterfaces()))
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) net.push({ name, addr: a.address });
  return {
    host: os.hostname(), release: os.release(), uptime: os.uptime(),
    cpuModel: os.cpus()[0]?.model.trim(), cores: os.cpus().length, cpu: cpuUsage(),
    memTotal: os.totalmem(), memFree: os.freemem(), net
  };
});
const { json: psJson } = require('./lib/ps');
ipcMain.handle('sys:disks', () => can('dash.disks')
  ? psJson("Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress") : []);
ipcMain.handle('sys:procs', () => can('dash.procs')
  ? psJson("Get-Process | Sort-Object WS -Descending | Select-Object -First 8 Name,Id,@{n='MB';e={[math]::Round($_.WS/1MB)}} | ConvertTo-Json -Compress") : []);

// ---------- Správa PC ----------
ipcMain.handle('pc:procs', () => can('pc.view') ? pc.procs() : []);
ipcMain.handle('pc:kill', async (_e, pid) => {
  if (!can('pc.kill')) return DENY;
  const r = await pc.killProcess(pid);
  log(r.ok ? 'pc.kill' : 'pc.killfail', r.ok ? `${r.name} (PID ${pid})` : `PID ${pid}: ${r.error}`);
  return r;
});
ipcMain.handle('pc:services', () => can('pc.view') ? pc.services() : []);
ipcMain.handle('pc:serviceAction', async (_e, name, action) => {
  if (!can('pc.services')) return DENY;
  const r = await pc.serviceAction(name, action);
  log(r.ok ? 'pc.service' : 'pc.servicefail', `${action} ${name}${r.ok ? '' : ': ' + r.error}`);
  return r;
});
ipcMain.handle('pc:startup', () => can('pc.view') ? pc.startup() : []);
ipcMain.handle('pc:disks', () => can('pc.view') ? pc.disks() : []);
ipcMain.handle('pc:updates', () => can('pc.view') ? pc.updates() : { hotfixes: [], rebootPending: false });
ipcMain.handle('pc:checkUpdates', async () => {
  if (!can('pc.updates')) return DENY;
  const r = await pc.checkUpdates();
  log('pc.updates', r.ok ? `Nalezeno čekajících aktualizací: ${r.items.length}` : `Chyba: ${r.error}`);
  return r;
});

// ---------- Protokol akcí ----------
ipcMain.handle('audit:list', (_e, opts) => can('audit.view') ? auditLog.list(opts || {}) : []);

// ---------- Záloha nastavení ----------
// Export/import přes dialog. Proměnná VELLIN_TEST_DIALOG_PATH (jen pro automatické testy) dialog přeskočí.
const testPath = () => process.env.VELLIN_TEST_DIALOG_PATH || null;
let pendingImport = null;
ipcMain.handle('backup:export', async (_e, opts) => {
  if (!can('backup.manage')) return DENY;
  const includeUsers = !!opts?.includeUsers;
  const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]));
  const data = {
    app: 'vellin', version: 1, exportedAt: new Date().toISOString(),
    user: pick(user, ['theme', 'dashOrder', 'collapsed', 'tasks', 'winWidth', 'winHeight', 'idleMinutes', 'notifyMinutes', 'taskNotify']),
    system: { delay: sys.delay, startHidden: sys.startHidden, roles: sys.roles.filter(r => r.id !== 'admin'), ...(includeUsers ? { users: sys.users } : {}) }
  };
  let file = testPath();
  if (!file) {
    const r = await dialog.showSaveDialog(win, { defaultPath: `vellin-zaloha-${localIso(new Date()).slice(0, 10)}.json`, filters: [{ name: 'Záloha Vellin (JSON)', extensions: ['json'] }] });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    file = r.filePath;
  }
  try { fs.writeFileSync(file, JSON.stringify(data, null, 2)); } catch (e) { return { ok: false, error: 'Soubor se nepodařilo zapsat: ' + e.message }; }
  log('backup.export', `${path.basename(file)}${includeUsers ? ' (včetně uživatelů a hesel)' : ''}`);
  return { ok: true, file: path.basename(file), includeUsers };
});
ipcMain.handle('backup:pick', async () => {
  if (!can('backup.manage')) return DENY;
  let file = testPath();
  if (!file) {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Záloha Vellin (JSON)', extensions: ['json'] }] });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    file = r.filePaths[0];
  }
  let data;
  try {
    if (fs.statSync(file).size > 5 * 1024 * 1024) return { ok: false, error: 'Soubor je příliš velký.' };
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return { ok: false, error: 'Soubor se nepodařilo přečíst jako JSON.' }; }
  if (!data || data.app !== 'vellin' || data.version !== 1 || typeof data.system !== 'object' || typeof data.user !== 'object')
    return { ok: false, error: 'Soubor není záloha aplikace Vellin.' };
  const roles = sanitizeRoles(data.system.roles);
  const hasUsers = Array.isArray(data.system.users);
  const summary = {
    roles: roles.filter(r => r.id !== 'admin').length,
    users: hasUsers ? sanitizeUsers(data.system.users, roles).length : null,
    tasks: sanitizeUser({ tasks: data.user.tasks }).tasks.length,
    exportedAt: String(data.exportedAt || '').slice(0, 19)
  };
  const token = crypto.randomBytes(8).toString('hex');
  pendingImport = { token, data, file: path.basename(file) };
  return { ok: true, token, summary, hasUsers, file: path.basename(file) };
});
ipcMain.handle('backup:apply', (_e, token) => {
  if (!can('backup.manage')) return DENY;
  if (!pendingImport || pendingImport.token !== token) return { ok: false, error: 'Import vypršel, vyber soubor znovu.' };
  const { data, file } = pendingImport;
  pendingImport = null;
  const prefs = Object.fromEntries(['theme', 'dashOrder', 'collapsed', 'tasks', 'winWidth', 'winHeight', 'idleMinutes', 'notifyMinutes', 'taskNotify']
    .filter(k => data.user[k] !== undefined).map(k => [k, data.user[k]]));
  user = sanitizeUser({ ...user, ...prefs, _migrated: true });
  const roles = sanitizeRoles(data.system.roles);
  sys.roles = roles;
  sys.users = sanitizeUsers(Array.isArray(data.system.users) ? data.system.users : sys.users, roles);
  if (data.system.delay !== undefined) sys.delay = sanitizeSys({ ...sys, delay: data.system.delay }).delay;
  if (data.system.startHidden !== undefined) sys.startHidden = !!data.system.startHidden;
  saveUser(); saveSys(); // heslo ADMIN (auth) a plány se importem nikdy nemění
  win?.webContents.send('tasks:changed', visibleTasks());
  log('backup.import', file);
  return { ok: true };
});

// ---------- Okno a tray ----------
function createWindow() {
  const wa = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(user.winWidth, wa.width),
    height: Math.min(user.winHeight, wa.height),
    minWidth: 820, minHeight: 600,
    autoHideMenuBar: true, backgroundColor: '#0b1120', title: 'Vellin',
    icon: ICON,
    show: !(AUTOSTART && sys.startHidden),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.setMenu(null);
  // Ikona na hlavním panelu: bez ní Windows u spuštění přes electron.exe ukáže výchozí ikonu Electronu
  win.setIcon(nativeImage.createFromPath(ICON));
  win.setAppDetails({ appId: 'cz.vellin.app', appIconPath: ICON, appIconIndex: 0, relaunchDisplayName: 'Vellin',
    relaunchCommand: `"${process.execPath}"${app.isPackaged ? '' : ` "${__dirname}"`}` });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); } }); // běží dál v tray
}
const trayIcon = () => nativeImage.createFromPath(ICON);
function updateTray() {
  if (!tray) return;
  const inApp = plans.filter(p => !p.os).length;
  tray.setToolTip(`Vellin – plánů: ${plans.length}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Otevřít', click: () => { win.show(); win.focus(); } },
    { label: `Aktivních plánů: ${plans.length}`, enabled: false },
    { type: 'separator' },
    { label: inApp ? `Ukončit (${inApp} plánů bez Plánovače Windows se nespustí)` : 'Ukončit', click: () => { quitting = true; app.quit(); } }
  ]));
}

app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });
app.whenReady().then(async () => {
  loadStores();
  consumeResume();
  // Prodleva po přihlášení do Windows (jen při startu z autostartu)
  if (AUTOSTART && sys.delay > 0) await delay(sys.delay * 1000);
  tick(); // zahodí/spustí zmeškané, posune opakované
  createWindow();
  tray = new Tray(trayIcon());
  tray.on('click', () => { win.show(); win.focus(); });
  updateTray();
  setInterval(tick, 1000);
  // Sladění úloh v Plánovači Windows s plány v aplikaci (doplní chybějící, odstraní osiřelé)
  scheduler.reconcile(plans.filter(p => p.os), WARN_SECONDS).then(({ failed }) => {
    if (failed.length) { plans.forEach(p => { if (failed.includes(p.id)) p.os = false; }); savePlans(); }
  });
});
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => {}); // zůstat v tray
