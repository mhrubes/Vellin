// ===== Pomocné =====
const $ = s => document.querySelector(s);
let perms = new Set(); // práva přihlášeného uživatele (plní loadPerms); deklarace nahoře, aby ji spouštěcí kód vždy našel
// Uživatelská data žijí v user.json (spravuje main proces). U = kopie načtená při startu.
const U = JSON.parse(JSON.stringify(api.user.data)); // objekt z preloadu je jen pro čtení → vlastní kopie
const store = {
  get: (k, d) => U[k] ?? d,
  set: (k, v) => { U[k] = v; api.user.patch({ [k]: v }); }
};
// Jednorázový převod ze starého ukládání v localStorage do user.json
if (!U._migrated) {
  const patch = { _migrated: true };
  for (const k of ['tasks', 'collapsed', 'dashOrder']) {
    try { const v = localStorage.getItem(k); if (v !== null) patch[k] = JSON.parse(v); } catch {}
  }
  const th = localStorage.getItem('theme');
  if (th === 'light' || th === 'dark') patch.theme = th;
  Object.assign(U, patch);
  api.user.patch(patch);
}
const fmt = iso => new Date(iso).toLocaleString('cs-CZ', { dateStyle: 'short', timeStyle: 'short' });
const uid = () => Math.random().toString(36).slice(2, 9);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const localIso = d => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
const gb = b => (b / 1024 ** 3).toFixed(1) + ' GB';
const ACTIONS = { s: 'Vypnout', r: 'Restart', h: 'Hibernovat' };

// ===== Téma =====
function setTheme(t) {
  document.documentElement.setAttribute('data-bs-theme', t);
  store.set('theme', t);
  document.querySelectorAll('#themeLogin i, #themeApp i').forEach(i => i.className = t === 'dark' ? 'bi bi-sun' : 'bi bi-moon-stars');
}
function toggleTheme() {
  const next = document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark';
  if (document.startViewTransition) {
    document.startViewTransition(() => setTheme(next)); // plynulý crossfade celé stránky vč. pozadí
  } else {
    document.documentElement.classList.add('theme-anim');
    setTheme(next);
    setTimeout(() => document.documentElement.classList.remove('theme-anim'), 500);
  }
}
$('#themeLogin').addEventListener('click', toggleTheme);
$('#themeApp').addEventListener('click', toggleTheme);
setTheme(store.get('theme', 'dark'));

// ===== Modal a toasty =====
const cmEl = $('#confirmModal');
const cmModal = new bootstrap.Modal(cmEl);
// body = HTML (hodnoty z uživatele vždy přes esc())
function confirmBox({ title, body, ok = 'Potvrdit', danger = false }) {
  return new Promise(resolve => {
    $('#cmTitle').textContent = title;
    $('#cmBody').innerHTML = body;
    const b = $('#cmOk');
    b.textContent = ok;
    b.className = 'btn ' + (danger ? 'btn-danger' : 'btn-primary');
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    b.onclick = () => { finish(true); cmModal.hide(); };
    cmEl.addEventListener('hidden.bs.modal', () => finish(false), { once: true });
    cmModal.show();
  });
}
function toast(msg, type = 'success') {
  const el = document.createElement('div');
  el.className = `toast align-items-center text-bg-${type} border-0`;
  el.innerHTML = '<div class="d-flex"><div class="toast-body"></div><button class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast"></button></div>';
  el.querySelector('.toast-body').textContent = msg;
  $('#toasts').appendChild(el);
  el.addEventListener('hidden.bs.toast', () => el.remove());
  new bootstrap.Toast(el, { delay: 3500 }).show();
}

// ===== Data =====
let tasks = [];            // úlohy a plány žijí v hlavním procesu (user.json / system.json); načítají se po přihlášení
let shuts = [];
let selected = null;
async function saveTasks() {
  const r = await api.tasks.save(tasks);
  if (r.ok) tasks = r.tasks; else toast(r.error, 'danger');
  render();
}
async function loadData() { [tasks, shuts] = await Promise.all([api.tasks.list(), api.plans.list()]); }

// ===== Login =====
$('#user').addEventListener('input', e => {
  const p = e.target.selectionStart;
  e.target.value = e.target.value.toUpperCase();
  e.target.setSelectionRange(p, p);
});
// Ověření hesla probíhá v hlavním procesu. Když ještě žádné heslo není, první spuštění ho vyžádá.
let setupMode = false;
function applyLoginMode() {
  $('#loginTitle').textContent = setupMode ? 'První spuštění – nastav heslo' : 'Přihlášení';
  $('#pass2Wrap').classList.toggle('d-none', !setupMode);
  $('#pass2').required = setupMode;
  $('#loginBtn').textContent = setupMode ? 'Nastavit heslo a přihlásit' : 'Přihlásit';
  $('#loginHint').classList.toggle('d-none', !setupMode);
}
async function initLogin() { setupMode = !(await api.auth.status()).configured; applyLoginMode(); }
const loginError = msg => { const el = $('#loginErr'); el.textContent = msg; el.classList.remove('d-none'); };
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const u = $('#user').value.trim().toUpperCase(), p = $('#pass').value;
  if (setupMode) {
    if (p !== $('#pass2').value) return loginError('Hesla se neshodují.');
    const s = await api.auth.setup(p);
    if (!s.ok) return loginError(s.error);
    setupMode = false; applyLoginMode();
  }
  const r = await api.auth.login(u, p);
  if (!r.ok) return loginError(r.error);
  sessionStorage.setItem('auth', r.user);
  lastActivity = Date.now();
  $('#loginErr').classList.add('d-none');
  $('#pass2').value = '';
  if (r.mustChange && !await askPasswordChange(true, p)) { $('#pass').value = ''; return doLogout('Odhlášeno.'); } // vynucená změna hesla
  $('#pass').value = '';
  await loadPerms(); await loadData();
  route();
});
// Po odhlášení se z nezobrazených stránek odstraní data předchozího uživatele (aby je další uživatel neviděl)
function clearViews() {
  ['#pcProcRows', '#procInfo', '#svcRows', '#startRows', '#diskHealthRows', '#hotRows', '#updFound', '#auditRows', '#roleRows', '#userRows', '#taskRows', '#shutList', '#permGroups', '#userPermGroups', '#procRows', '#diskList']
    .forEach(s => { const e = $(s); if (e) e.innerHTML = ''; });
  svcAll = []; hist.cpu = []; hist.ram = [];
  showRoleList(); showUserList();
  $('#sbTitle').textContent = ''; $('#sNext').textContent = '–';
}
function doLogout(msg, type = 'secondary', reason = '') {
  api.auth.logout(reason);
  tasks = []; shuts = []; perms = new Set(); clearViews();
  idleShown = false;
  sessionStorage.removeItem('auth');
  cmModal.hide(); idleModal.hide(); location.hash = ''; route();
  toast(msg, type);
}
$('#logout').addEventListener('click', async () => {
  if (!await confirmBox({ title: 'Odhlásit', body: 'Opravdu se chceš odhlásit?', ok: 'Odhlásit' })) return;
  doLogout('Odhlášeno.');
});

// ===== Automatické odhlášení při nečinnosti (jako v bankovnictví) =====
let IDLE_MS = 5 * 60e3, WARN_MS = 60e3;
function setIdleMinutes(min) {
  IDLE_MS = Math.max(5e3, Math.round((+min || 5) * 60e3));
  WARN_MS = Math.min(60e3, IDLE_MS / 2); // varování poslední minutu (u kratších limitů poslední polovinu)
  lastActivity = Date.now();
}
api.settings.get().then(s => setIdleMinutes(s.idleMinutes));
const idleEl = $('#idleModal'), idleModal = new bootstrap.Modal(idleEl);
let lastActivity = Date.now(), idleShown = false;
const RING_LEN = 2 * Math.PI * 15;
function bump() { if (!idleShown) lastActivity = Date.now(); }
['mousedown', 'keydown', 'wheel', 'touchstart'].forEach(ev => document.addEventListener(ev, bump, { passive: true }));
// Chromium vyvolává „falešné“ mousemove po překreslení – počítá se jen skutečný pohyb kurzoru
let lastX = -1, lastY = -1;
document.addEventListener('mousemove', e => {
  if (e.screenX !== lastX || e.screenY !== lastY) { lastX = e.screenX; lastY = e.screenY; bump(); }
}, { passive: true });
$('#sessionRing').addEventListener('click', () => { lastActivity = Date.now(); toast('Relace prodloužena.', 'info'); });
// Bootstrap ignoruje hide() během animace zobrazení – po jejím dokončení se okno schová, pokud už nemá být vidět
idleEl.addEventListener('shown.bs.modal', () => { if (!idleShown || !sessionStorage.getItem('auth')) { idleShown = false; idleModal.hide(); } });
$('#idleStay').addEventListener('click', () => { idleShown = false; lastActivity = Date.now(); idleModal.hide(); });
$('#idleOut').addEventListener('click', () => doLogout('Odhlášeno.'));
setInterval(() => {
  if (!sessionStorage.getItem('auth')) return;
  const left = IDLE_MS - (Date.now() - lastActivity);
  if (left <= 0) return doLogout('Byl jsi odhlášen z důvodu nečinnosti.', 'warning', 'nečinnost');
  const ring = $('#sessionRing');
  $('#ringFg').style.strokeDashoffset = RING_LEN * (1 - left / IDLE_MS);
  const s = Math.ceil(left / 1000);
  $('#ringTxt').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  ring.classList.toggle('warn', left <= WARN_MS);
  if (left <= WARN_MS) {
    if (!idleShown) { idleShown = true; cmModal.hide(); idleModal.show(); }
    $('#idleSec').textContent = s;
  }
}, 250);

// ===== Router =====
function route() {
  const auth = sessionStorage.getItem('auth');
  $('#view-login').classList.toggle('d-none', !!auth);
  $('#view-app').classList.toggle('d-none', !auth);
  $('#themeLogin').classList.toggle('d-none', !!auth);
  if (!auth) return;
  $('#who').textContent = auth;
  let page = { '#shutdown': 'shutdown', '#pc': 'pc', '#settings': 'settings', '#roles': 'roles', '#users': 'users', '#audit': 'audit' }[location.hash] || 'dashboard';
  if (PAGE_PERMS[page] && !anyCan(PAGE_PERMS[page])) { // stránka, na kterou role nemá právo
    toast('Na tuto stránku nemáš oprávnění.', 'warning');
    location.hash = ''; page = 'dashboard';
  }
  document.querySelectorAll('section[id^=page-]').forEach(s => s.classList.add('d-none'));
  const sec = $('#page-' + page);
  sec.classList.remove('d-none', 'page-enter'); void sec.offsetWidth; sec.classList.add('page-enter');
  if (page === 'settings') loadSettings();
  if (page === 'roles') { showRoleList(); loadRoles(); }
  if (page === 'users') { showUserList(); loadUsers(); }
  if (page === 'pc') setPcTab(pcTab);
  if (page === 'audit') loadAudit();
  document.querySelectorAll('[data-page]').forEach(a => a.classList.toggle('active', a.dataset.page === page));
  document.querySelectorAll('.dropdown-toggle').forEach(t => t.classList.toggle('active', !!t.parentElement.querySelector('[data-page].active')));
  render();
  pollFast(); pollSlow();
}
window.addEventListener('hashchange', route);

// ===== Render =====
const REPEAT_LABEL = { none: '', daily: 'denně', weekdays: 'po–pá', weekly: 'týdně' };
function allItems() {
  const t = tasks.map(x => ({ ...x, type: 'Úloha', kind: 'task' }));
  const s = shuts.map(x => ({ id: x.id, title: ACTIONS[x.action] + ' PC', when: x.when, type: 'PC', kind: 'shut', repeat: x.repeat, os: x.os, done: false }));
  return [...t, ...s].sort((a, b) => (a.done ? 1 : 0) - (b.done ? 1 : 0) || a.when.localeCompare(b.when));
}
const nextShutPlan = () => shuts.map(s => ({ ...s, t: new Date(s.when).getTime() })).filter(s => s.t > Date.now()).sort((a, b) => a.t - b.t)[0];
function fmtLeft(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), d = Math.floor(s / 86400);
  const p = n => String(n).padStart(2, '0');
  const hms = `${p(Math.floor(s % 86400 / 3600))}:${p(Math.floor(s % 3600 / 60))}:${p(s % 60)}`;
  return d ? `${d} d ${hms}` : hms;
}
// Odpočet do nejbližší plánované akce (banner nahoře + dlaždice „Následující“), obnovuje se každou sekundu
function updateCountdown() {
  const n = nextShutPlan(), banner = $('#shutBanner');
  const show = !!n && anyCan('shutdown.view,dash.tasks');
  banner.classList.toggle('d-none', !show);
  if (show) {
    $('#sbTitle').textContent = `${ACTIONS[n.action]} PC (${fmt(n.when)}${n.repeat && n.repeat !== 'none' ? ', ' + REPEAT_LABEL[n.repeat] : ''})`;
    $('#sbLeft').textContent = fmtLeft(n.t - Date.now());
    const cb = $('#sbCancel');
    cb.classList.toggle('d-none', !can('shutdown.cancel'));
    cb.dataset.del = 'shut:' + n.id;
  }
  const next = allItems().filter(i => !i.done && new Date(i.when) > new Date())[0];
  $('#sNext').innerHTML = next ? `${esc(next.title)}<div class="small text-secondary">${fmt(next.when)} · za <span class="tabular">${fmtLeft(new Date(next.when) - Date.now())}</span></div>` : '–';
}
setInterval(updateCountdown, 1000);
function render() {
  const items = allItems(), active = items.filter(i => !i.done), now = new Date();
  const todayLocal = localIso(now).slice(0, 10);
  $('#sTotal').textContent = active.length;
  $('#sToday').textContent = active.filter(i => i.when.startsWith(todayLocal)).length;
  $('#sShut').textContent = shuts.length;
  updateCountdown();

  $('#taskRows').innerHTML = items.length ? items.map(i => {
    const overdue = i.kind === 'task' && !i.done && new Date(i.when) < now;
    const editable = i.kind === 'task' ? can('dash.tasks.edit') : can('shutdown.cancel');
    const rep = i.repeat && i.repeat !== 'none' ? `<i class="bi bi-arrow-repeat ms-1" title="Opakuje se ${REPEAT_LABEL[i.repeat]}"></i>` : '';
    const win = i.kind === 'shut' && i.os ? '<i class="bi bi-windows ms-1" title="Provede Plánovač úloh Windows i při zavřené aplikaci"></i>' : '';
    return `<tr class="${i.done ? 'task-done' : ''}">
      <td>${i.kind === 'task' ? `<input class="form-check-input" type="checkbox" data-done="${esc(i.id)}" ${i.done ? 'checked' : ''} ${can('dash.tasks.edit') ? '' : 'disabled'} title="Hotovo">` : ''}</td>
      <td class="${overdue ? 'text-danger' : ''}">${fmt(i.when)}${overdue ? ' <small>(po termínu)</small>' : ''}</td>
      <td class="task-title">${esc(i.title)}</td>
      <td><span class="badge text-bg-${i.kind === 'shut' ? 'danger' : 'primary'}">${i.type}</span>${rep}${win}</td>
      <td class="text-end text-nowrap">${i.kind === 'task' && can('dash.tasks.edit') ? `<button class="btn btn-sm btn-outline-secondary me-1" data-task-edit="${esc(i.id)}" title="Upravit"><i class="bi bi-pencil"></i></button>` : ''}${editable ? `<button class="btn btn-sm btn-outline-danger" data-del="${i.kind}:${esc(i.id)}" title="${i.kind === 'shut' ? 'Zrušit plán' : 'Smazat'}"><i class="bi bi-trash"></i></button>` : ''}</td>
    </tr>`;
  }).join('') : '<tr><td colspan="5" class="text-secondary text-center">Nic naplánováno</td></tr>';

  $('#shutList').innerHTML = shuts.length ? shuts.map(s => `
    <div class="list-group-item bg-transparent d-flex justify-content-between align-items-center">
      <span><i class="bi bi-power me-2"></i>${ACTIONS[s.action]} – ${fmt(s.when)}
        ${s.repeat && s.repeat !== 'none' ? `<span class="badge text-bg-secondary ms-1"><i class="bi bi-arrow-repeat"></i> ${REPEAT_LABEL[s.repeat]}</span>` : ''}
        ${s.os ? '<span class="badge text-bg-info ms-1" title="Provede Plánovač úloh Windows i při zavřené aplikaci"><i class="bi bi-windows"></i> Windows</span>' : ''}</span>
      ${can('shutdown.cancel') ? `<button class="btn btn-sm btn-outline-danger" data-del="shut:${esc(s.id)}"><i class="bi bi-x-circle me-1"></i>Zrušit</button>` : ''}
    </div>`).join('') : '<div class="text-secondary">Žádný plán.</div>';
}

// ===== Akce =====
document.addEventListener('click', async e => {
  const ed = e.target.closest('[data-task-edit]');
  if (ed) return openTaskEdit(ed.dataset.taskEdit);
  const del = e.target.closest('[data-del]');
  if (!del) return;
  const [k, id] = del.dataset.del.split(':');
  const item = allItems().find(i => i.kind === k && i.id === id);
  if (!item) return;
  const ok = await confirmBox({
    title: k === 'shut' ? 'Zrušit plán vypnutí' : 'Smazat úlohu',
    body: `<b>${esc(item.title)}</b><br><span class="text-secondary">${fmt(item.when)}</span>${k === 'shut' && item.repeat !== 'none' ? `<br><span class="small text-secondary">Opakování (${REPEAT_LABEL[item.repeat]}) se zruší úplně.</span>` : ''}`,
    ok: k === 'shut' ? 'Zrušit plán' : 'Smazat', danger: true
  });
  if (!ok) return;
  if (k === 'task') { tasks = tasks.filter(x => x.id !== id); await saveTasks(); }
  else { const r = await api.plans.remove(id); if (!r.ok) return toast(r.error, 'danger'); } // main pošle plans:changed
  toast(k === 'shut' ? 'Plán zrušen.' : 'Úloha smazána.', 'secondary');
});
document.addEventListener('change', async e => {
  const cb = e.target.closest('[data-done]');
  if (!cb) return;
  const t = tasks.find(x => x.id === cb.dataset.done);
  if (!t) return;
  t.done = cb.checked;
  if (!t.done && new Date(t.when) < new Date()) t.reminded = true; // po odškrtnutí už nepřipomínat starý termín
  await saveTasks();
});
$('#taskForm').addEventListener('submit', async e => {
  e.preventDefault();
  const title = $('#tTitle').value.trim(), when = $('#tWhen').value, repeat = $('#tRepeat').value;
  if (!await confirmBox({ title: 'Přidat úlohu', body: `<b>${esc(title)}</b><br><span class="text-secondary">${fmt(when)}${repeat !== 'none' ? ', opakování: ' + REPEAT_LABEL[repeat] : ''}</span>`, ok: 'Přidat' })) return;
  tasks.push({ id: uid(), title, when, repeat, done: false, reminded: new Date(when) < new Date(), at: when.slice(11, 16) });
  e.target.reset(); await saveTasks();
  toast('Úloha přidána.');
});
// Úprava úlohy (samotné dialogové okno je potvrzením)
const teModal = new bootstrap.Modal($('#taskModal'));
let editingTaskId = null;
function openTaskEdit(id) {
  const t = tasks.find(x => x.id === id);
  if (!t || !can('dash.tasks.edit')) return;
  editingTaskId = id;
  $('#teTitle').value = t.title; $('#teWhen').value = t.when; $('#teRepeat').value = t.repeat || 'none';
  teModal.show();
}
$('#taskEditForm').addEventListener('submit', async e => {
  e.preventDefault();
  const t = tasks.find(x => x.id === editingTaskId);
  if (!t) return;
  t.title = $('#teTitle').value.trim(); t.when = $('#teWhen').value; t.repeat = $('#teRepeat').value;
  t.at = t.when.slice(11, 16); t.reminded = new Date(t.when) < new Date();
  teModal.hide();
  await saveTasks();
  toast('Úloha upravena.');
});
api.tasks.onChange(v => { // hlavní proces upravil úlohy (připomínka / posun opakování)
  const old = tasks;
  tasks = v;
  render();
  v.forEach(t => {
    const o = old.find(x => x.id === t.id);
    if (o && ((!o.reminded && t.reminded) || (t.repeat !== 'none' && t.when !== o.when && !t.reminded && new Date(o.when) <= new Date())))
      toast(`Připomínka: ${t.title}`, 'warning');
  });
});

// ===== Plánování vypnutí =====
const mode = () => document.querySelector('[name=sMode]:checked').value;
document.querySelectorAll('[name=sMode]').forEach(r => r.addEventListener('change', () =>
  document.querySelectorAll('[data-mode]').forEach(d => d.classList.toggle('d-none', d.dataset.mode !== mode()))));
document.querySelectorAll('[data-preset]').forEach(b => b.addEventListener('click', () => $('#sMin').value = b.dataset.preset));
function pickWhen() {
  const m = mode();
  if (m === 'cal') return $('#sWhen').value;
  if (m === 'time') {
    if (!$('#sTime').value) return '';
    const [h, mi] = $('#sTime').value.split(':').map(Number);
    const d = new Date(); d.setHours(h, mi, 0, 0);
    if (d <= new Date()) d.setDate(d.getDate() + 1);
    return localIso(d);
  }
  const n = +$('#sMin').value;
  return n > 0 ? localIso(new Date(Date.now() + n * 6e4)) : '';
}
$('#shutForm').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#shutErr');
  const when = pickWhen();
  if (!when) { err.textContent = 'Zadej čas.'; err.classList.remove('d-none'); return; }
  const action = $('#sAction').value, repeat = $('#sRepeat').value, os = $('#sOs').checked;
  const ok = await confirmBox({
    title: 'Naplánovat ' + ACTIONS[action].toLowerCase(),
    body: `PC provede akci <b>${ACTIONS[action]}</b> ${repeat === 'none' ? 'v' : 'poprvé v'} <b>${fmt(when)}</b>${repeat !== 'none' ? `, opakování: <b>${REPEAT_LABEL[repeat]}</b>` : ''}.<br><span class="text-secondary small">${os ? 'Akce se zapíše do Plánovače úloh Windows a provede se i při zavřené aplikaci (uživatel musí být přihlášen). ' : 'Aplikace musí do té doby běžet. '}${action === 'h' ? '' : 'Před akcí poběží 30s odpočet.'}</span>`,
    ok: 'Naplánovat', danger: true
  });
  if (!ok) return;
  // zápis do Plánovače Windows trvá 1–3 s: tlačítko se zablokuje, ať se plán nepřidá dvakrát
  const btn = $('#shutForm button:not([type=button])'), label = btn.textContent;
  btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm me-2"></span>Plánuji…';
  const r = await api.plans.add({ when, action, repeat, os });
  btn.disabled = false; btn.textContent = label;
  if (!r.ok) { err.textContent = r.error; err.classList.remove('d-none'); toast(r.error, 'danger'); return; }
  err.classList.add('d-none');
  toast(`Naplánováno: ${ACTIONS[action]} – ${fmt(r.plan.when)}`);
  if (r.osError) toast('Plánovač Windows se nepodařilo nastavit – plán poběží jen při spuštěné aplikaci.', 'warning');
});
$('#abortBtn').addEventListener('click', async () => {
  if (!await confirmBox({ title: 'Zastavit odpočet', body: 'Zastavit právě běžící odpočet vypnutí nebo restartu?', ok: 'Zastavit', danger: true })) return;
  const r = await api.abort();
  toast(r.ok ? 'Odpočet zastaven.' : r.error, r.ok ? 'success' : 'warning');
});
api.plans.onChange(v => {
  const executed = shuts.filter(o => !v.some(n => n.id === o.id) && new Date(o.when) <= new Date());
  shuts = v; render();
  if (executed.length) toast('Plán spuštěn – odpočet 30 s. Zastavíš ho v sekci Plánované vypnutí.', 'warning');
});
api.plans.onWarn(w => toast(`Za ${w.minutes} min: ${ACTIONS[w.action]} PC (${w.when.slice(11)})`, 'warning'));

// ===== Nastavení =====
const syncAuto = () => document.querySelectorAll('#autoOpts input, #autoOpts button').forEach(el => el.disabled = !$('#setAuto').checked);
$('#setAuto').addEventListener('change', syncAuto);
document.querySelectorAll('[data-delay]').forEach(b => b.addEventListener('click', () => { $('#setDelay').value = b.dataset.delay; markPresets(); }));
// zvýrazní preset, který odpovídá aktuální hodnotě v polích
const fmtSec = s => s >= 60 && s % 60 === 0 ? `${s / 60} min` : `${s} s`;
function markPresets() {
  document.querySelectorAll('[data-delay]').forEach(b => b.classList.toggle('active', b.dataset.delay === String(+$('#setDelay').value)));
  document.querySelectorAll('[data-size]').forEach(b => b.classList.toggle('active', b.dataset.size === `${+$('#setW').value}x${+$('#setH').value}`));
  document.querySelectorAll('[data-idle]').forEach(b => b.classList.toggle('active', b.dataset.idle === String(+$('#setIdle').value)));
  document.querySelectorAll('[data-notify]').forEach(b => b.classList.toggle('active', b.dataset.notify === String(+$('#setNotify').value)));
}
document.querySelectorAll('[data-idle]').forEach(b => b.addEventListener('click', () => { $('#setIdle').value = b.dataset.idle; markPresets(); }));
$('#idleForm').addEventListener('submit', async e => {
  e.preventDefault();
  const sec = Math.max(5, Math.min(3600, Math.floor(+$('#setIdle').value) || 300)), min = sec / 60;
  if (!await confirmBox({ title: 'Automatické odhlášení', body: `Při nečinnosti tě aplikace odhlásí po <b>${fmtSec(sec)}</b>. Platí hned.`, ok: 'Uložit' })) return;
  const s = await api.settings.set({ ...await api.settings.get(), idleMinutes: min });
  setIdleMinutes(s.idleMinutes);
  await loadSettings();
  toast(`Automatické odhlášení nastaveno na ${fmtSec(Math.round(s.idleMinutes * 60))}.`);
});
['#setDelay', '#setW', '#setH', '#setIdle', '#setNotify'].forEach(sel => $(sel).addEventListener('input', markPresets));
async function loadSettings() {
  const s = await api.settings.get();
  $('#setAuto').checked = s.autostart; $('#setDelay').value = s.delay; $('#setHidden').checked = s.startHidden;
  $('#setW').value = s.winWidth; $('#setH').value = s.winHeight; $('#setIdle').value = Math.round(s.idleMinutes * 60);
  $('#setNotify').value = s.notifyMinutes; $('#setTaskNotify').checked = s.taskNotify;
  api.screenSize().then(z => $('#screenInfo').textContent = `Dostupná plocha monitoru: ${z.width}×${z.height} px (větší hodnota se zmenší).`);
  $('#setState').textContent = 'Stav ve Windows: ' + (s.registered ? 'autostart zapnutý' : 'autostart vypnutý');
  syncAuto(); markPresets(); applyPerms();
}
// Karta Spouštění po přihlášení
$('#settingsForm').addEventListener('submit', async e => {
  e.preventDefault();
  const s = { ...await api.settings.get(), autostart: $('#setAuto').checked, delay: +$('#setDelay').value || 0, startHidden: $('#setHidden').checked };
  const body = s.autostart
    ? `Aplikace se bude spouštět po přihlášení do Windows${s.delay ? ` s prodlevou <b>${s.delay} s</b>` : ' hned'}${s.startHidden ? ', skrytě v liště' : ''}.`
    : 'Autostart se vypne a položka ve spouštění Windows se odebere.';
  if (!await confirmBox({ title: 'Uložit spouštění', body, ok: 'Uložit' })) return;
  await api.settings.set(s);
  await loadSettings();
  toast('Nastavení spouštění uloženo.');
});
// Karta Velikost okna
$('#windowForm').addEventListener('submit', async e => {
  e.preventDefault();
  const restart = e.submitter?.id === 'saveRestart';
  const s = { ...await api.settings.get(), winWidth: +$('#setW').value || 1100, winHeight: +$('#setH').value || 760 };
  let body = `Velikost okna: <b>${s.winWidth}×${s.winHeight}</b> px (${restart ? 'použije se po restartu' : 'od dalšího spuštění'}).`;
  if (restart) body += '<br><span class="text-warning small">Aplikace se hned restartuje. Aktivní plány vypnutí zůstanou uložené, ale po dobu restartu se nespouštějí.</span>';
  if (!await confirmBox({ title: restart ? 'Uložit a restartovat' : 'Uložit velikost okna', body, ok: restart ? 'Uložit a restartovat' : 'Uložit', danger: restart })) return;
  await api.settings.set(s);
  await loadSettings();
  toast('Velikost okna uložena.');
  if (restart) setTimeout(() => api.restart({ user: sessionStorage.getItem('auth') || '', hash: '#settings' }), 800);
});
$('#resetWin').addEventListener('click', async () => {
  const cur = await api.settings.get();
  if (!await confirmBox({
    title: 'Vrátit výchozí velikost',
    body: `Velikost okna se vrátí z <b>${cur.winWidth}×${cur.winHeight}</b> na výchozí <b>1100×760</b> px. Projeví se od dalšího spuštění.`,
    ok: 'Vrátit výchozí'
  })) return;
  await api.settings.set({ ...cur, winWidth: 1100, winHeight: 760 });
  await loadSettings();
  toast('Velikost okna vrácena na výchozí (1100×760).');
});
document.querySelectorAll('[data-size]').forEach(b => b.addEventListener('click', () => {
  const [w, h] = b.dataset.size.split('x'); $('#setW').value = w; $('#setH').value = h; markPresets();
}));

// ===== Sbalitelné karty (pamatuje si stav) =====
const collapsed = new Set(store.get('collapsed', []));
document.querySelectorAll('[data-collapse]').forEach(btn => {
  const key = btn.dataset.collapse, body = $('#c-' + key), icon = btn.querySelector('i');
  const sync = () => icon.className = body.classList.contains('show') ? 'bi bi-dash-lg' : 'bi bi-plus-lg';
  if (collapsed.has(key)) body.classList.remove('show');
  sync();
  const inst = new bootstrap.Collapse(body, { toggle: false });
  const head = btn.closest('.card-header') || btn; // klik kamkoliv na řádek záhlaví (ne na úchyt pro přetažení)
  head.classList.add('collapsible');
  head.addEventListener('click', e => { if (!e.target.closest('.drag-handle, a, input, select')) inst.toggle(); });
  body.addEventListener('hidden.bs.collapse', () => { collapsed.add(key); store.set('collapsed', [...collapsed]); sync(); });
  body.addEventListener('shown.bs.collapse', () => { collapsed.delete(key); store.set('collapsed', [...collapsed]); sync(); });
});

// ===== Info o systému =====
const bar = (el, pct) => {
  el.style.width = pct + '%';
  el.classList.toggle('bg-danger', pct >= 90);
};
async function pollFast() {
  if (!sessionStorage.getItem('auth') || $('#page-dashboard').classList.contains('d-none')) return;
  const s = await api.sys.stats();
  if (!s) return; // bez práva „Tento počítač“ hlavní proces nic nevrací
  const used = s.memTotal - s.memFree, pct = Math.round(used / s.memTotal * 100);
  histPush('cpu', s.cpu); histPush('ram', pct);
  $('#hostInfo').textContent = `${s.host} · Windows ${s.release}`;
  $('#cpuTxt').textContent = s.cpu + ' %'; bar($('#cpuBar'), s.cpu);
  $('#cpuModel').textContent = `${s.cpuModel} (${s.cores} jader)`;
  $('#ramTxt').textContent = `${gb(used)} / ${gb(s.memTotal)} (${pct} %)`; bar($('#ramBar'), pct);
  const d = Math.floor(s.uptime / 86400), h = Math.floor(s.uptime % 86400 / 3600), m = Math.floor(s.uptime % 3600 / 60);
  $('#upTxt').textContent = `${d} d ${h} h ${m} min`;
  $('#netList').innerHTML = s.net.length ? s.net.map(n => `${esc(n.name)}: <b>${esc(n.addr)}</b>`).join('<br>') : 'Bez připojení';
  drawGraph($('#gCpu'), hist.cpu, '#6366f1'); drawGraph($('#gRam'), hist.ram, '#22d3ee');
}
// Historie zátěže (60 vzorků po 3 s = 3 minuty)
const hist = { cpu: [], ram: [] };
const histPush = (k, v) => { hist[k].push(v); if (hist[k].length > 60) hist[k].shift(); };
function drawGraph(cv, data, color) {
  if (!cv || cv.offsetParent === null || !data.length) return;
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  c.strokeStyle = 'rgba(127,127,127,.22)'; c.lineWidth = 1;
  [0.25, 0.5, 0.75].forEach(f => { c.beginPath(); c.moveTo(0, h * f); c.lineTo(w, h * f); c.stroke(); });
  const step = w / 59;
  const pts = data.map((v, i) => [(60 - data.length + i) * step, h - 1 - (Math.min(100, v) / 100) * (h - 2)]);
  c.beginPath(); pts.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y));
  c.strokeStyle = color; c.lineWidth = 2; c.lineJoin = 'round'; c.stroke();
  c.lineTo(pts[pts.length - 1][0], h); c.lineTo(pts[0][0], h); c.closePath();
  const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, color + '66'); g.addColorStop(1, color + '00');
  c.fillStyle = g; c.fill();
}
async function pollSlow() {
  if (!sessionStorage.getItem('auth') || $('#page-dashboard').classList.contains('d-none')) return;
  const [disks, procs] = await Promise.all([api.sys.disks(), api.sys.procs()]);
  $('#diskList').innerHTML = disks.length ? disks.map(d => {
    const used = d.Size - d.FreeSpace, pct = Math.round(used / d.Size * 100);
    return `<div class="small d-flex justify-content-between"><span>${esc(d.DeviceID)}</span><span>${gb(used)} / ${gb(d.Size)}</span></div>
            <div class="progress mb-2"><div class="progress-bar ${pct >= 90 ? 'bg-danger' : 'bg-success'}" style="width:${pct}%"></div></div>`;
  }).join('') : '–';
  const max = Math.max(1, ...procs.map(p => p.MB));
  $('#procRows').innerHTML = procs.map((p, i) => `
    <div class="proc">
      <span class="proc-rank">${i + 1}</span>
      <div class="proc-main">
        <div class="d-flex justify-content-between align-items-baseline">
          <span class="proc-name">${esc(p.Name)}</span>
          <span class="proc-mb">${p.MB >= 1024 ? (p.MB / 1024).toFixed(1) + ' GB' : p.MB + ' MB'}</span>
        </div>
        <div class="proc-bar"><span style="width:${Math.round(p.MB / max * 100)}%"></span></div>
      </div>
      <span class="proc-pid">PID ${p.Id}</span>
    </div>`).join('');
}
setInterval(pollFast, 3000);
setInterval(pollSlow, 10000);

// ===== Start =====
(async () => {
  await new Promise(r => setTimeout(r, 0)); // nechá dokončit načtení celého skriptu (všechny const/funkce níže musí existovat)
  if (api.launch) { // restart z aplikace → rovnou přihlášen a na stejné stránce
    sessionStorage.setItem('auth', api.launch.user);
    location.hash = api.launch.hash;
    lastActivity = Date.now();
  }
  await loadPerms(); await loadData();
  await initLogin();
  route();
})();

// ===== Navbar dropdown: po kliknutí na položku se menu hned zavře =====
document.querySelectorAll('.nav-hover').forEach(nav => {
  nav.querySelectorAll('.dropdown-item').forEach(item => item.addEventListener('click', () => {
    nav.classList.add('suppress');   // potlač hover, dokud kurzor menu neopustí
    item.blur();
    bootstrap.Dropdown.getInstance(nav.querySelector('.dropdown-toggle'))?.hide();
  }));
  nav.addEventListener('mouseleave', () => nav.classList.remove('suppress'));
});

// ===== Dashboard: přetahování sekcí (pořadí se ukládá) =====
(() => {
  const box = $('#dashSections');
  const secs = () => [...box.querySelectorAll(':scope > .dash-sec')];
  const save = () => store.set('dashOrder', secs().map(s => s.dataset.sec));
  store.get('dashOrder', []).forEach(k => {
    const el = box.querySelector(`:scope > [data-sec="${k}"]`);
    if (el) box.appendChild(el);
  });
  secs().forEach(sec => {
    const h = document.createElement('i');
    h.className = 'bi bi-grip-vertical drag-handle';
    h.title = 'Přetáhni pro změnu pořadí';
    sec.querySelector('.card-header span').prepend(h);
    h.addEventListener('mousedown', () => { sec.draggable = true; }); // tažení jen za úchyt
    sec.addEventListener('dragstart', e => {
      sec.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', sec.dataset.sec);
    });
    sec.addEventListener('dragend', () => { sec.draggable = false; sec.classList.remove('dragging'); save(); });
  });
  document.addEventListener('mouseup', () => secs().forEach(s => { if (!s.classList.contains('dragging')) s.draggable = false; }));
  box.addEventListener('dragover', e => {
    const drag = box.querySelector('.dragging');
    if (!drag) return;
    e.preventDefault();
    const next = secs().filter(s => s !== drag).find(s => {
      const r = s.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    if (next) { if (drag.nextElementSibling !== next) box.insertBefore(drag, next); }
    else if (box.lastElementChild !== drag) box.appendChild(drag);
  });
  box.addEventListener('drop', e => e.preventDefault());
})();

// ===== Práva přihlášeného uživatele =====
const can = k => perms.has(k);
const anyCan = list => String(list).split(',').some(k => can(k.trim()));
const PAGE_PERMS = {
  shutdown: 'shutdown.view',
  pc: 'pc.view',
  audit: 'audit.view',
  settings: 'set.startup.view,set.security.view,set.window.view',
  roles: 'roles.view',
  users: 'users.view'
};
async function loadPerms() {
  const u = sessionStorage.getItem('auth');
  perms = new Set(u ? await api.me.perms(u) : []);
  applyPerms();
}
// Skryje prvky, na které role nemá právo; formuláře bez práva „měnit“ zamkne
function applyPerms() {
  document.querySelectorAll('[data-perm]').forEach(el => el.classList.toggle('perm-hidden', !anyCan(el.dataset.perm)));
  document.querySelectorAll('.nav-hover').forEach(n =>
    n.classList.toggle('perm-hidden', ![...n.querySelectorAll('.dropdown-item')].some(i => !i.classList.contains('perm-hidden'))));
  document.querySelectorAll('[data-perm-edit]').forEach(form => {
    const ok = can(form.dataset.permEdit);
    form.querySelectorAll('input, select, button').forEach(el => {
      if (!ok) { el.dataset.permLocked = '1'; el.disabled = true; }
      else if (el.dataset.permLocked) { delete el.dataset.permLocked; el.disabled = false; }
    });
  });
}

// ===== Role: seznam, detail, hierarchie =====
let catalog = [], roles = [], editing = null;
const permLabel = k => { for (const g of catalog) for (const p of g.perms) if (p.key === k) return p.label; return k; };
const allKeys = () => catalog.flatMap(g => g.perms.map(p => p.key));
const roleById = id => roles.find(r => r.id === id);
const descendantIds = id => {
  const out = [], q = [id];
  while (q.length) { const p = q.shift(); roles.filter(r => r.parent === p).forEach(c => { if (!out.includes(c.id)) { out.push(c.id); q.push(c.id); } }); }
  return out;
};
const roleType = r => (r.id === 'admin' ? '<span class="badge text-bg-danger">Systémová</span>'
  : r.id === 'readonly' ? '<span class="badge text-bg-info">Výchozí</span>' : '<span class="badge text-bg-secondary">Vlastní</span>')
  + (r.system ? ' <i class="bi bi-lock-fill text-secondary small" title="Systémová role – nelze smazat"></i>' : '');

let userCounts = {}; // počet uživatelů v každé roli
async function loadRoles() {
  [catalog, roles, userCounts] = await Promise.all([api.roles.catalog(), api.roles.list(), api.roles.counts()]);
  renderRoles();
}
function showRoleList() {
  $('#rolesListView').classList.remove('d-none');
  $('#roleDetailView').classList.add('d-none');
  editing = null;
}
function renderRoles() {
  const total = allKeys().length, rows = [];
  const walk = (parent, depth) => roles.filter(r => r.parent === parent).forEach(r => { rows.push({ r, depth }); walk(r.id, depth + 1); });
  walk(null, 0);
  $('#roleRows').innerHTML = rows.map(({ r, depth }) => {
    const count = Object.values(r.perms).filter(Boolean).length;
    return `<tr>
      <td style="padding-left:${0.75 + depth * 1.4}rem">${depth ? '<i class="bi bi-arrow-return-right text-secondary me-1"></i>' : ''}<i class="bi bi-shield-check me-2"></i><b>${esc(r.name)}</b></td>
      <td class="text-secondary">${r.parent ? esc(roleById(r.parent)?.name || '–') : '–'}</td>
      <td>${roleType(r)}</td>
      <td><span class="badge ${userCounts[r.id] ? 'text-bg-primary' : 'text-bg-secondary'}">${userCounts[r.id] || 0}</span></td>
      <td>${count} / ${total}</td>
      <td class="text-end text-nowrap">
        <button class="btn btn-sm btn-outline-primary" data-role="${esc(r.id)}"><i class="bi bi-sliders me-1"></i>Detail</button>
        ${r.system || !can('roles.delete') ? '' : `<button class="btn btn-sm btn-outline-danger ms-1" data-role-del="${esc(r.id)}" ${userCounts[r.id] > 0 ? `disabled title="Roli nelze smazat, má ${userCounts[r.id]} uživatel${userCounts[r.id] === 1 ? 'e' : 'ů'}."` : 'title="Smazat roli"'}><i class="bi bi-trash"></i></button>`}
      </td>
    </tr>`;
  }).join('');
}
const roleLocked = () => !editing || editing.id === 'admin' || !can('roles.manage');

function openRole(id) {
  const r = id ? roleById(id) : { id: null, name: '', parent: 'admin', perms: {} };
  editing = {
    id: r.id, name: r.name, parent: r.parent || 'admin',
    perms: new Set(r.id === 'admin' ? allKeys() : allKeys().filter(k => r.perms[k]))
  };
  $('#rolesListView').classList.add('d-none');
  $('#roleDetailView').classList.remove('d-none');
  $('#roleTitle').textContent = id ? `Detail role: ${r.name}` : 'Nová role';
  $('#roleBadge').innerHTML = id ? roleType(r) : '<span class="badge text-bg-secondary">Vlastní</span>';
  $('#roleName').value = r.name;
  $('#roleAdminNote').classList.toggle('d-none', r.id !== 'admin');
  const locked = roleLocked();
  $('#roleName').disabled = locked;
  $('#roleSave').classList.toggle('d-none', locked);
  // Systémové role (Administrátor, Pouze pro čtení) nejdou smazat nikdy; ostatní jen když v nich není žádný uživatel
  const users = userCounts[r.id] || 0;
  $('#roleDelete').classList.toggle('d-none', locked || !r.id || !!r.system || !can('roles.delete'));
  $('#roleDelete').disabled = users > 0;
  $('#roleDelete').title = users > 0 ? `Roli nelze smazat, má ${users} uživatel${users === 1 ? 'e' : 'ů'}.` : '';
  renderParentSelect();
  renderPerms();
}
function renderParentSelect() {
  // Rodičem nemůže být role sama ani její potomek (vznikl by cyklus)
  const banned = editing.id ? [editing.id, ...descendantIds(editing.id)] : [];
  const sel = $('#roleParent');
  sel.innerHTML = roles.filter(r => !banned.includes(r.id)).map(r => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
  sel.value = editing.parent;
  sel.disabled = roleLocked();
  $('#roleParentWrap').classList.toggle('d-none', editing.id === 'admin');
}
function parentHas(k) {
  if (editing.id === 'admin') return true;
  const p = roleById(editing.parent);
  return !!p && (p.id === 'admin' || !!p.perms[k]);
}
function renderPerms() {
  const locked = roleLocked();
  $('#permGroups').innerHTML = catalog.map(g => `
    <div class="col-lg-6"><div class="card h-100">
      <div class="card-header d-flex justify-content-between align-items-center">
        <span><i class="bi ${esc(g.icon)} me-2"></i>${esc(g.label)}</span>
        ${locked ? '' : `<span class="small"><a href="#" data-grp="${esc(g.id)}:1">vše</a> · <a href="#" data-grp="${esc(g.id)}:0">nic</a></span>`}
      </div>
      <div class="card-body">${g.perms.map(p => {
        const allowed = parentHas(p.key);
        return `<div class="form-check mb-2">
          <input class="form-check-input perm-cb" type="checkbox" id="pk-${esc(p.key)}" data-key="${esc(p.key)}" ${editing.perms.has(p.key) && allowed ? 'checked' : ''} ${locked || !allowed ? 'disabled' : ''}>
          <label class="form-check-label ${allowed ? '' : 'text-secondary'}" for="pk-${esc(p.key)}">${esc(p.label)}${allowed ? '' : ' <span class="small">(rodičovská role toto právo nemá)</span>'}</label>
        </div>`;
      }).join('')}</div>
    </div></div>`).join('');
}
const dependents = key => catalog.flatMap(g => g.perms).filter(p => p.requires === key).map(p => p.key);
function setPerm(key, on) {
  if (on) {
    editing.perms.add(key);
    const req = catalog.flatMap(g => g.perms).find(p => p.key === key)?.requires;
    if (req && parentHas(req)) editing.perms.add(req); // „měnit“ vyžaduje „zobrazit“
  } else {
    editing.perms.delete(key);
    dependents(key).forEach(d => setPerm(d, false));
  }
}
document.addEventListener('change', e => {
  const cb = e.target.closest('.perm-cb');
  if (cb && editing) { setPerm(cb.dataset.key, cb.checked); renderPerms(); }
  if (e.target.id === 'roleParent' && editing) {
    editing.parent = e.target.value;
    const before = editing.perms.size;
    [...editing.perms].forEach(k => { if (!parentHas(k)) editing.perms.delete(k); }); // nikdy víc než rodič
    renderPerms();
    if (editing.perms.size < before) toast('Práva, která nová rodičovská role nemá, byla odebrána.', 'warning');
  }
});
document.addEventListener('click', e => {
  const grp = e.target.closest('[data-grp]');
  if (grp && editing) {
    e.preventDefault();
    const [id, on] = grp.dataset.grp.split(':');
    catalog.find(g => g.id === id).perms.forEach(p => { if (on === '1') { if (parentHas(p.key)) setPerm(p.key, true); } else setPerm(p.key, false); });
    renderPerms();
  }
  const det = e.target.closest('[data-role]');
  if (det) openRole(det.dataset.role);
  const del = e.target.closest('[data-role-del]');
  if (del && !del.disabled) deleteRole(del.dataset.roleDel);
});
$('#roleAdd').addEventListener('click', () => openRole(null));
$('#roleBack').addEventListener('click', showRoleList);
$('#roleCancel').addEventListener('click', showRoleList);

const labelList = keys => `<ul class="mb-2 small">${keys.map(k => `<li>${esc(permLabel(k))}</li>`).join('')}</ul>`;
$('#roleSave').addEventListener('click', async () => {
  const payload = { id: editing.id, name: $('#roleName').value.trim(), parent: editing.parent, perms: [...editing.perms] };
  const pv = await api.roles.preview(payload);
  if (!pv.ok) { toast(pv.error, 'danger'); return; }
  const parentName = roleById(pv.parent)?.name || '–';
  let body = `Role <b>${esc(payload.name)}</b>, odvozená z role <b>${esc(parentName)}</b>.`;
  if (pv.selfRemoved.length) body += `<div class="mt-3"><b>Této roli se odeberou práva:</b>${labelList(pv.selfRemoved)}</div>`;
  if (pv.impact.length) {
    body += `<div class="mt-2"><b>Odeberou se i z odvozených rolí:</b>` +
      pv.impact.map(i => `<div class="mt-2"><i class="bi bi-shield-minus me-1"></i><b>${esc(i.name)}</b>${labelList(i.removed)}</div>`).join('') + '</div>';
  }
  if (pv.users.length) body += `<div class="mt-2"><b>Práva ztratí také uživatelé:</b> ${pv.users.map(esc).join(', ')}</div>`;
  const danger = pv.impact.length > 0 || pv.users.length > 0;
  if (!await confirmBox({ title: payload.id ? 'Uložit změny role' : 'Vytvořit roli', body, ok: 'Uložit', danger })) return;
  const res = await api.roles.save(payload);
  if (!res.ok) { toast(res.error, 'danger'); return; }
  roles = res.roles; renderRoles(); showRoleList();
  toast(payload.id ? 'Role uložena.' : 'Role vytvořena.');
});
$('#roleDelete').addEventListener('click', () => deleteRole(editing.id));
async function deleteRole(id) { // sdílí tlačítko v seznamu i v detailu
  const r = roleById(id);
  const pv = await api.roles.previewDelete(id);
  if (!pv.ok) { toast(pv.error, 'danger'); return; }
  let body = `Role <b>${esc(r.name)}</b> bude smazána.`;
  if (pv.children.length) body += `<div class="mt-2">Odvozené role (${pv.children.map(esc).join(', ')}) se přesunou pod roli <b>${esc(pv.parentName)}</b>.</div>`;
  if (!await confirmBox({ title: 'Smazat roli', body, ok: 'Smazat', danger: true })) return;
  const res = await api.roles.remove(id);
  if (!res.ok) { toast(res.error, 'danger'); return; }
  roles = res.roles; userCounts = await api.roles.counts(); renderRoles(); showRoleList();
  toast('Role smazána.', 'secondary');
}

// ===== Uživatelé =====
let users = [], editingUser = null; // editingUser: { isNew, name, role, admin, origRole, perms:Set }
async function loadUsers() {
  [catalog, roles, users, userCounts] = await Promise.all([api.roles.catalog(), api.roles.list(), api.users.list(), api.roles.counts()]);
  renderUsers();
}
function showUserList() {
  $('#usersListView').classList.remove('d-none');
  $('#userDetailView').classList.add('d-none');
  editingUser = null;
}
const roleKeys = roleId => allKeys().filter(k => roleById(roleId)?.perms[k]);
const userEffective = u => allKeys().filter(k => roleById(u.role)?.perms[k] && u.perms[k]);
function renderUsers() {
  const total = allKeys().length;
  const rows = [
    { name: 'ADMIN', role: 'admin', count: total, main: true },
    ...users.map(u => ({ name: u.name, role: u.role, count: userEffective(u).length, main: false, must: u.mustChange }))
  ];
  $('#userRows').innerHTML = rows.map(r => `<tr>
    <td><i class="bi bi-person-circle me-2"></i><b>${esc(r.name)}</b>${r.main ? ' <i class="bi bi-lock-fill text-secondary small" title="Hlavní účet – nelze smazat"></i>' : ''}${r.must ? ' <span class="badge text-bg-warning" title="Při přihlášení musí změnit heslo">změna hesla</span>' : ''}</td>
    <td>${esc(roleById(r.role)?.name || '–')}</td>
    <td>${r.count} / ${total}</td>
    <td class="text-end text-nowrap">
      <button class="btn btn-sm btn-outline-primary" data-user="${esc(r.name)}"><i class="bi bi-sliders me-1"></i>Detail</button>
      ${r.main || !can('users.delete') || r.name === sessionStorage.getItem('auth') ? '' : `<button class="btn btn-sm btn-outline-danger ms-1" data-user-del="${esc(r.name)}" title="Smazat uživatele"><i class="bi bi-trash"></i></button>`}
    </td>
  </tr>`).join('');
}
const userLocked = () => !editingUser || editingUser.admin || !can('users.manage');
const uRoleHas = k => editingUser.admin || !!roleById(editingUser.role)?.perms[k];

function openUser(name) {
  const u = name === 'ADMIN' ? { name: 'ADMIN', role: 'admin', perms: {} } : name ? users.find(x => x.name === name) : null;
  const role = u ? u.role : (roleById('readonly') ? 'readonly' : 'admin');
  editingUser = {
    isNew: !name, name: u ? u.name : '', role, origRole: role, admin: name === 'ADMIN',
    perms: new Set(name === 'ADMIN' ? allKeys() : name ? allKeys().filter(k => u.perms[k] && roleById(role)?.perms[k]) : roleKeys(role))
  };
  $('#usersListView').classList.add('d-none');
  $('#userDetailView').classList.remove('d-none');
  $('#userTitle').textContent = name ? `Detail uživatele: ${u.name}` : 'Nový uživatel';
  $('#userBadge').innerHTML = editingUser.admin ? '<span class="badge text-bg-danger">Hlavní účet</span>' : '';
  $('#userName').value = editingUser.name;
  $('#userName').disabled = !editingUser.isNew;
  $('#userPass').value = '';
  $('#userMust').checked = editingUser.isNew ? true : !!(u && u.mustChange);
  $('#userMust').disabled = editingUser.admin || !can('users.manage');
  $('#userPassLabel').textContent = editingUser.isNew ? 'Heslo' : 'Nové heslo (nechej prázdné, pokud se nemění)';
  $('#userAdminNote').classList.toggle('d-none', !editingUser.admin);
  const locked = userLocked();
  $('#userPass').disabled = locked;
  $('#userSave').classList.toggle('d-none', locked);
  $('#userDelete').classList.toggle('d-none', locked || editingUser.isNew || !can('users.delete') || name === sessionStorage.getItem('auth'));
  const sel = $('#userRole');
  sel.innerHTML = roles.map(r => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
  sel.value = role;
  sel.disabled = locked;
  renderUserPerms();
}
function renderUserPerms() {
  const locked = userLocked();
  $('#userPermGroups').innerHTML = catalog.map(g => `
    <div class="col-lg-6"><div class="card h-100">
      <div class="card-header d-flex justify-content-between align-items-center">
        <span><i class="bi ${esc(g.icon)} me-2"></i>${esc(g.label)}</span>
        ${locked ? '' : `<span class="small"><a href="#" data-ugrp="${esc(g.id)}:1">vše</a> · <a href="#" data-ugrp="${esc(g.id)}:0">nic</a></span>`}
      </div>
      <div class="card-body">${g.perms.map(p => {
        const allowed = uRoleHas(p.key);
        return `<div class="form-check mb-2">
          <input class="form-check-input user-perm-cb" type="checkbox" id="uk-${esc(p.key)}" data-key="${esc(p.key)}" ${editingUser.perms.has(p.key) && allowed ? 'checked' : ''} ${locked || !allowed ? 'disabled' : ''}>
          <label class="form-check-label ${allowed ? '' : 'text-secondary'}" for="uk-${esc(p.key)}">${esc(p.label)}${allowed ? '' : ' <span class="small">(zvolená role toto právo nemá)</span>'}</label>
        </div>`;
      }).join('')}</div>
    </div></div>`).join('');
}
function setUserPerm(key, on) {
  if (on) {
    editingUser.perms.add(key);
    const req = catalog.flatMap(g => g.perms).find(p => p.key === key)?.requires;
    if (req && uRoleHas(req)) editingUser.perms.add(req); // „měnit“ vyžaduje „zobrazit“
  } else {
    editingUser.perms.delete(key);
    dependents(key).forEach(d => setUserPerm(d, false));
  }
}
document.addEventListener('change', e => {
  if (!editingUser) return;
  const cb = e.target.closest('.user-perm-cb');
  if (cb) { setUserPerm(cb.dataset.key, cb.checked); renderUserPerms(); }
  if (e.target.id === 'userRole') {
    editingUser.role = e.target.value;
    editingUser.perms = new Set(roleKeys(editingUser.role)); // nová role → práva podle ní, pak je jde ubírat
    renderUserPerms();
    toast('Práva nastavena podle zvolené role.', 'info');
  }
});
document.addEventListener('click', e => {
  const grp = e.target.closest('[data-ugrp]');
  if (grp && editingUser) {
    e.preventDefault();
    const [id, on] = grp.dataset.ugrp.split(':');
    catalog.find(g => g.id === id).perms.forEach(p => { if (on === '1') { if (uRoleHas(p.key)) setUserPerm(p.key, true); } else setUserPerm(p.key, false); });
    renderUserPerms();
  }
  const det = e.target.closest('[data-user]');
  if (det) openUser(det.dataset.user);
  const del = e.target.closest('[data-user-del]');
  if (del) deleteUser(del.dataset.userDel);
});
$('#userName').addEventListener('input', e => {
  const p = e.target.selectionStart;
  e.target.value = e.target.value.toUpperCase();
  e.target.setSelectionRange(p, p);
});
$('#userAdd').addEventListener('click', () => openUser(null));
$('#userBack').addEventListener('click', showUserList);
$('#userCancel').addEventListener('click', showUserList);
$('#userSave').addEventListener('click', async () => {
  const u = editingUser;
  const payload = { isNew: u.isNew, name: $('#userName').value.trim().toUpperCase(), password: $('#userPass').value, role: u.role, perms: [...u.perms], mustChange: $('#userMust').checked };
  const roleName = roleById(u.role)?.name || '–';
  let body = `Uživatel <b>${esc(payload.name || '–')}</b>, role <b>${esc(roleName)}</b>, práv: <b>${payload.perms.filter(uRoleHas).length}</b> z ${allKeys().length}.`;
  if (!u.isNew && u.role !== u.origRole) body += `<div class="mt-2 small text-secondary">Role se mění z <b>${esc(roleById(u.origRole)?.name || '–')}</b> na <b>${esc(roleName)}</b>.</div>`;
  if (!u.isNew && payload.password) body += '<div class="mt-2 small text-secondary">Heslo bude změněno.</div>';
  if (!await confirmBox({ title: u.isNew ? 'Přidat uživatele' : 'Uložit změny uživatele', body, ok: 'Uložit' })) return;
  const res = await api.users.save(payload);
  if (!res.ok) { toast(res.error, 'danger'); return; }
  users = res.users; userCounts = await api.roles.counts(); renderUsers(); showUserList();
  toast(u.isNew ? 'Uživatel přidán.' : 'Uživatel uložen.');
});
$('#userDelete').addEventListener('click', () => deleteUser(editingUser.name));
async function deleteUser(name) {
  if (!await confirmBox({ title: 'Smazat uživatele', body: `Uživatel <b>${esc(name)}</b> bude smazán a už se nepřihlásí.`, ok: 'Smazat', danger: true })) return;
  const res = await api.users.remove(name);
  if (!res.ok) { toast(res.error, 'danger'); return; }
  users = res.users; userCounts = await api.roles.counts(); renderUsers(); showUserList();
  toast('Uživatel smazán.', 'secondary');
}

// ===== Změna hesla (vlastní účet; vynucená při prvním přihlášení) =====
const pwEl = $('#pwModal'), pwModal = new bootstrap.Modal(pwEl);
let pwResolve = null;
function askPasswordChange(forced = false, prefillOld = '') {
  return new Promise(resolve => {
    pwResolve = resolve;
    $('#pwForm').reset(); $('#pwErr').classList.add('d-none');
    $('#pwOld').value = prefillOld;
    $('#pwForced').classList.toggle('d-none', !forced);
    $('#pwCancel').textContent = forced ? 'Odhlásit' : 'Zrušit';
    $('#pwTitle').textContent = forced ? 'Nastav si nové heslo' : 'Změna hesla';
    pwModal.show();
    setTimeout(() => $(forced ? '#pwNew' : '#pwOld').focus(), 450);
  });
}
const pwFinish = ok => { const r = pwResolve; pwResolve = null; pwModal.hide(); r?.(ok); };
$('#pwCancel').addEventListener('click', () => pwFinish(false));
$('#pwForm').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#pwErr'), fail = m => { err.textContent = m; err.classList.remove('d-none'); };
  const n = $('#pwNew').value;
  if (n !== $('#pwNew2').value) return fail('Nová hesla se neshodují.');
  if (!n) return fail('Zadej nové heslo.');
  const r = await api.auth.changePassword($('#pwOld').value, n);
  if (!r.ok) return fail(r.error);
  pwFinish(true);
  toast('Heslo bylo změněno.');
});
$('#changePw').addEventListener('click', () => askPasswordChange(false));

// ===== Upozornění a záloha (Nastavení → Systém) =====
document.querySelectorAll('[data-notify]').forEach(b => b.addEventListener('click', () => { $('#setNotify').value = b.dataset.notify; markPresets(); }));
$('#notifyForm').addEventListener('submit', async e => {
  e.preventDefault();
  const minutes = Math.max(0, Math.min(120, Math.floor(+$('#setNotify').value) || 0)), taskNotify = $('#setTaskNotify').checked;
  const body = `${minutes ? `Před naplánovanou akcí upozorním <b>${minutes} min</b> předem.` : 'Upozornění před akcí bude <b>vypnuto</b>.'}<br>${taskNotify ? 'Úlohy se budou připomínat v čase termínu.' : 'Připomínání úloh bude <b>vypnuto</b>.'}`;
  if (!await confirmBox({ title: 'Uložit upozornění', body, ok: 'Uložit' })) return;
  const s = await api.settings.set({ ...await api.settings.get(), notifyMinutes: minutes, taskNotify });
  if (s.denied) return toast('Nemáš oprávnění měnit upozornění.', 'danger');
  await loadSettings();
  toast('Upozornění uložena.');
});
$('#bkExport').addEventListener('click', async () => {
  const includeUsers = $('#bkUsers').checked;
  const body = `Vytvoří se soubor se zálohou rolí, preferencí a úloh${includeUsers ? ', <b>včetně uživatelů a jejich hesel (hash)</b>. Soubor pak chraň jako citlivý' : ''}.<br><span class="small text-secondary">Heslo účtu ADMIN se nikdy neexportuje.</span>`;
  if (!await confirmBox({ title: 'Exportovat nastavení', body, ok: 'Exportovat' })) return;
  const r = await api.backup.export({ includeUsers });
  if (r.canceled) return toast('Export zrušen.', 'secondary');
  toast(r.ok ? `Záloha uložena: ${r.file}` : r.error, r.ok ? 'success' : 'danger');
});
$('#bkImport').addEventListener('click', async () => {
  const pk = await api.backup.pick();
  if (pk.canceled) return;
  if (!pk.ok) return toast(pk.error, 'danger');
  const s = pk.summary;
  const body = `Soubor <b>${esc(pk.file)}</b> (vytvořen ${esc(s.exportedAt.replace('T', ' '))}).<ul class="mb-2 mt-2"><li>Rolí: <b>${s.roles}</b></li><li>Úloh: <b>${s.tasks}</b></li><li>Uživatelů: <b>${s.users === null ? 'v záloze nejsou (stávající zůstanou)' : s.users}</b></li></ul>
    <span class="text-warning small">Stávající role${s.users === null ? '' : ', uživatelé'}, úlohy a preference budou přepsány. Heslo ADMIN a plány vypnutí se nemění. Aplikace se poté znovu načte.</span>`;
  if (!await confirmBox({ title: 'Importovat nastavení', body, ok: 'Importovat', danger: true })) return;
  const r = await api.backup.apply(pk.token);
  if (!r.ok) return toast(r.error, 'danger');
  toast('Nastavení importováno.');
  setTimeout(() => location.reload(), 700); // znovu načte preference (téma, pořadí karet, …)
});

// ===== Správa PC =====
let pcTab = 'procs', svcAll = [];
const fmtMB = mb => mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : mb + ' MB';
function setPcTab(tab) {
  pcTab = tab;
  document.querySelectorAll('[data-pctab]').forEach(b => b.classList.toggle('active', b.dataset.pctab === tab));
  document.querySelectorAll('[data-pcpane]').forEach(p => p.classList.toggle('d-none', p.dataset.pcpane !== tab));
  loadPcTab(tab);
}
function loadPcTab(tab) { return ({ procs: loadPcProcs, services: loadServices, startup: loadStartup, disks: loadDisksUpdates })[tab](); }
document.querySelectorAll('[data-pctab]').forEach(b => b.addEventListener('click', () => setPcTab(b.dataset.pctab)));
document.querySelectorAll('[data-pcrefresh]').forEach(b => b.addEventListener('click', () => loadPcTab(b.dataset.pcrefresh)));
setInterval(() => { if (!$('#page-pc').classList.contains('d-none') && pcTab === 'procs' && !document.hidden) loadPcProcs(); }, 5000);

let procAll = [];
async function loadPcProcs() {
  procAll = await api.pc.procs();
  renderProcs();
}
function renderProcs() {
  const q = $('#procSearch').value.trim().toLowerCase(), LIMIT = 100;
  const all = q ? procAll.filter(p => p.Name.toLowerCase().includes(q) || String(p.Id) === q) : procAll;
  const rows = all.slice(0, LIMIT);
  $('#procInfo').textContent = q ? `Nalezeno ${all.length} z ${procAll.length}`
    : `${procAll.length} procesů, seřazeno podle RAM (obnovuje se každých 5 s)` + (all.length > LIMIT ? ` – zobrazeno ${LIMIT}` : '');
  $('#pcProcRows').innerHTML = rows.length ? rows.map(p => `<tr>
    <td><b>${esc(p.Name)}</b></td><td class="text-secondary">${p.Id}</td><td class="text-end tabular">${fmtMB(p.MB)}</td><td class="text-end tabular">${p.CPU}</td>
    <td class="text-end">${can('pc.kill') ? `<button class="btn btn-sm btn-outline-danger" data-kill="${p.Id}" data-killname="${esc(p.Name)}" title="Ukončit proces"><i class="bi bi-x-octagon"></i></button>` : ''}</td>
  </tr>`).join('') : '<tr><td colspan="5" class="text-secondary text-center">Žádný proces nenalezen</td></tr>';
}
$('#procSearch').addEventListener('input', renderProcs);
async function loadServices() {
  svcAll = await api.pc.services();
  renderServices();
}
function renderServices() {
  const q = $('#svcSearch').value.trim().toLowerCase(), st = $('#svcFilter').value;
  const list = svcAll.filter(s => (!st || s.Status === st) && (!q || (s.Name + ' ' + s.DisplayName).toLowerCase().includes(q)));
  $('#svcCount').textContent = `Zobrazeno ${Math.min(list.length, 200)} z ${list.length} (celkem ${svcAll.length} služeb)${list.length > 200 ? ' – zpřesni hledání' : ''}`;
  $('#svcRows').innerHTML = list.slice(0, 200).map(s => {
    const run = s.Status === 'Running', ctl = can('pc.services');
    return `<tr>
      <td><b>${esc(s.DisplayName)}</b><div class="small text-secondary">${esc(s.Name)}</div></td>
      <td><span class="badge text-bg-${run ? 'success' : 'secondary'}">${run ? 'Běží' : s.Status === 'Stopped' ? 'Zastavena' : esc(s.Status)}</span></td>
      <td class="text-secondary small">${esc(s.StartType)}</td>
      <td class="text-end text-nowrap">${ctl ? (run
        ? `<button class="btn btn-sm btn-outline-warning me-1" data-svc="restart:${esc(s.Name)}" title="Restartovat"><i class="bi bi-arrow-repeat"></i></button><button class="btn btn-sm btn-outline-danger" data-svc="stop:${esc(s.Name)}" title="Zastavit"><i class="bi bi-stop-fill"></i></button>`
        : `<button class="btn btn-sm btn-outline-success" data-svc="start:${esc(s.Name)}" title="Spustit"><i class="bi bi-play-fill"></i></button>`) : ''}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="4" class="text-secondary text-center">Nic nenalezeno</td></tr>';
}
$('#svcSearch').addEventListener('input', renderServices);
$('#svcFilter').addEventListener('change', renderServices);
async function loadStartup() {
  const rows = await api.pc.startup();
  $('#startRows').innerHTML = rows.length ? rows.map(r => `<tr><td><b>${esc(r.Name)}</b></td><td class="small text-break">${esc(r.Command || '')}</td><td class="small text-secondary">${esc(r.Location || '')}</td><td class="small">${esc(r.User || '')}</td></tr>`).join('')
    : '<tr><td colspan="4" class="text-secondary text-center">Žádné položky</td></tr>';
}
async function loadDisksUpdates() {
  const [disks, upd] = await Promise.all([api.pc.disks(), api.pc.updates()]);
  $('#diskHealthRows').innerHTML = disks.length ? disks.map(d => `<tr><td><b>${esc(d.FriendlyName)}</b></td><td>${esc(d.MediaType)}</td>
    <td><span class="badge text-bg-${d.HealthStatus === 'Healthy' ? 'success' : d.HealthStatus === 'Warning' ? 'warning' : 'danger'}">${d.HealthStatus === 'Healthy' ? 'V pořádku' : esc(d.HealthStatus)}</span></td>
    <td class="text-secondary">${esc(d.OperationalStatus)}</td><td class="text-end tabular">${d.GB >= 1000 ? (d.GB / 1000).toFixed(1) + ' TB' : d.GB + ' GB'}</td></tr>`).join('')
    : '<tr><td colspan="5" class="text-secondary text-center">Informace o discích nejsou k dispozici</td></tr>';
  $('#updReboot').classList.toggle('d-none', !upd.rebootPending);
  $('#hotRows').innerHTML = upd.hotfixes.length ? upd.hotfixes.map(h => `<tr><td><b>${esc(h.HotFixID)}</b></td><td>${esc(h.Description || '')}</td><td class="text-secondary">${esc(h.InstalledOn || '')}</td></tr>`).join('')
    : '<tr><td colspan="3" class="text-secondary text-center">Žádné údaje</td></tr>';
}
document.addEventListener('click', async e => {
  const k = e.target.closest('[data-kill]');
  if (k) {
    const pid = +k.dataset.kill, name = k.dataset.killname;
    if (!await confirmBox({ title: 'Ukončit proces', body: `Ukončit všechny procesy <b>${esc(name)}</b>?<br><span class="text-warning small">Neuložená data v něm budou ztracena.</span>`, ok: 'Ukončit', danger: true })) return;
    const r = await api.pc.kill(pid);
    toast(r.ok ? `Ukončeno: ${name}${r.count > 1 ? ` (${r.count} procesů)` : ""}.` : r.error, r.ok ? 'success' : 'danger');
    return loadPcProcs();
  }
  const s = e.target.closest('[data-svc]');
  if (s) {
    const [action, name] = s.dataset.svc.split(':'), label = { start: 'Spustit', stop: 'Zastavit', restart: 'Restartovat' }[action];
    if (!await confirmBox({ title: `${label} službu`, body: `${label} službu <b>${esc(name)}</b>?${action === 'start' ? '' : '<br><span class="text-warning small">Programy, které službu používají, mohou přestat fungovat.</span>'}`, ok: label, danger: action !== 'start' })) return;
    toast(`${label}: ${name}…`, 'info');
    const r = await api.pc.serviceAction(name, action);
    toast(r.ok ? `Hotovo: ${label.toLowerCase()} ${name}.` : r.error, r.ok ? 'success' : 'danger');
    setTimeout(loadServices, 800);
  }
});
$('#updCheck').addEventListener('click', async () => {
  if (!await confirmBox({ title: 'Vyhledat aktualizace', body: 'Dotáže se Windows Update na čekající aktualizace. Nic se neinstaluje a vyhledání může trvat až minutu.', ok: 'Vyhledat' })) return;
  const btn = $('#updCheck'), box = $('#updFound');
  btn.disabled = true; btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span>Hledám…';
  box.innerHTML = '';
  const r = await api.pc.checkUpdates();
  btn.disabled = false; btn.innerHTML = '<i class="bi bi-search me-1"></i>Vyhledat aktualizace';
  if (!r.ok) { box.innerHTML = `<div class="alert alert-danger py-2">${esc(r.error)}</div>`; return; }
  box.innerHTML = r.items.length
    ? `<div class="alert alert-info py-2 mb-2">Čeká ${r.items.length} aktualizací (instalaci provedou Windows Update):</div><ul class="small">${r.items.map(i => `<li>${esc(i.Title)}${i.MB ? ` <span class="text-secondary">(${i.MB} MB)</span>` : ''}</li>`).join('')}</ul>`
    : '<div class="alert alert-success py-2">Systém je aktuální, žádné čekající aktualizace.</div>';
});

// ===== Protokol akcí =====
const AUDIT_LABEL = {
  'auth.login': ['Přihlášení', 'success'], 'auth.fail': ['Neúspěšné přihlášení', 'danger'], 'auth.lock': ['Zablokování přihlášení', 'danger'],
  'auth.logout': ['Odhlášení', 'secondary'], 'auth.setup': ['První nastavení hesla', 'info'], 'auth.password': ['Změna hesla', 'info'], 'auth.pwfail': ['Chybná změna hesla', 'warning'],
  'users.add': ['Přidán uživatel', 'primary'], 'users.edit': ['Upraven uživatel', 'primary'], 'users.delete': ['Smazán uživatel', 'danger'],
  'roles.add': ['Vytvořena role', 'primary'], 'roles.edit': ['Upravena role', 'primary'], 'roles.delete': ['Smazána role', 'danger'],
  'plans.add': ['Naplánována akce', 'primary'], 'plans.cancel': ['Zrušen plán', 'secondary'], 'plans.abort': ['Zastaven odpočet', 'warning'],
  'plans.run': ['Provedena plánovaná akce', 'danger'], 'plans.missed': ['Zmeškaná akce', 'warning'], 'plans.dryrun': ['Zkušební provedení', 'secondary'],
  'tasks.add': ['Přidána úloha', 'primary'], 'tasks.delete': ['Smazána úloha', 'secondary'],
  'settings.edit': ['Změna nastavení', 'info'], 'app.restart': ['Restart aplikace', 'warning'],
  'pc.kill': ['Ukončen proces', 'danger'], 'pc.killfail': ['Ukončení procesu selhalo', 'warning'], 'pc.service': ['Změna služby', 'warning'], 'pc.servicefail': ['Změna služby selhala', 'warning'], 'pc.updates': ['Hledání aktualizací', 'info'],
  'backup.export': ['Export zálohy', 'info'], 'backup.import': ['Import zálohy', 'danger']
};
let auditTimer = null;
async function loadAudit() {
  const rows = await api.audit.list({ category: $('#auditCat').value, text: $('#auditText').value.trim(), limit: 500 });
  $('#auditCount').textContent = `Zobrazeno ${rows.length} záznamů (nejnovější nahoře)`;
  $('#auditRows').innerHTML = rows.length ? rows.map(a => {
    const [label, color] = AUDIT_LABEL[a.action] || [a.action, 'secondary'];
    return `<tr><td class="text-nowrap tabular small">${esc(fmt(a.t))}</td><td><b>${esc(a.user)}</b></td><td><span class="badge text-bg-${color}">${esc(label)}</span></td><td class="small text-break">${esc(a.detail)}</td></tr>`;
  }).join('') : '<tr><td colspan="4" class="text-secondary text-center">Žádné záznamy</td></tr>';
}
$('#auditRefresh').addEventListener('click', loadAudit);
$('#auditCat').addEventListener('change', loadAudit);
$('#auditText').addEventListener('input', () => { clearTimeout(auditTimer); auditTimer = setTimeout(loadAudit, 250); });

// ===== Křížek pro smazání textu v textových polích =====
document.querySelectorAll('input.form-control').forEach(inp => {
  const t = inp.getAttribute('type');
  if ((t && t !== 'text' && t !== 'search') || inp.readOnly || inp.disabled || inp.closest('.input-group')) return;
  const wrap = document.createElement('div');
  wrap.className = 'clr-wrap';
  // okrajové / flex třídy a max-width se přesunou na obal, aby se rozložení nezměnilo
  [...inp.classList].filter(c => /^(m[tbse]?-\d|flex-\S+|col-\S+)$/.test(c)).forEach(c => { inp.classList.remove(c); wrap.classList.add(c); });
  if (inp.style.maxWidth) { wrap.style.maxWidth = inp.style.maxWidth; wrap.style.width = '100%'; inp.style.maxWidth = ''; }
  inp.before(wrap); wrap.append(inp);
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'clr-btn'; btn.tabIndex = -1; btn.title = 'Smazat text'; btn.setAttribute('aria-label', 'Smazat text');
  btn.innerHTML = '<i class="bi bi-x-lg"></i>';
  wrap.append(btn);
  const sync = () => wrap.classList.toggle('has-val', inp.value !== '');
  inp.addEventListener('input', sync);
  ['focusin', 'mouseenter'].forEach(ev => wrap.addEventListener(ev, sync));
  btn.addEventListener('mousedown', e => e.preventDefault()); // pole neztratí fokus
  btn.addEventListener('click', () => { inp.value = ''; sync(); inp.dispatchEvent(new Event('input', { bubbles: true })); inp.focus(); });
  sync();
});
