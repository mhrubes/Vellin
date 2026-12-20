const { contextBridge, ipcRenderer } = require('electron');
const inv = (ch, ...a) => ipcRenderer.invoke(ch, ...a);

contextBridge.exposeInMainWorld('api', {
  plans: {
    list: () => inv('plans:list'),
    add: p => inv('plans:add', p),
    remove: id => inv('plans:remove', id),
    onChange: cb => ipcRenderer.on('plans:changed', (_e, v) => cb(v)),
    onWarn: cb => ipcRenderer.on('plans:warn', (_e, v) => cb(v))
  },
  tasks: {
    list: () => inv('tasks:list'),
    save: list => inv('tasks:save', list),
    onChange: cb => ipcRenderer.on('tasks:changed', (_e, v) => cb(v))
  },
  // Uživatelská data (user.json): synchronní snapshot při startu + ukládání změn
  user: {
    data: ipcRenderer.sendSync('user:getSync'),
    patch: p => inv('user:patch', p)
  },
  roles: {
    catalog: () => inv('roles:catalog'),
    list: () => inv('roles:list'),
    counts: () => inv('roles:counts'),
    preview: r => inv('roles:preview', r),
    save: r => inv('roles:save', r),
    previewDelete: id => inv('roles:previewDelete', id),
    remove: id => inv('roles:remove', id)
  },
  users: {
    list: () => inv('users:list'),
    save: u => inv('users:save', u),
    remove: name => inv('users:remove', name)
  },
  me: { perms: () => inv('auth:perms') },
  auth: {
    status: () => inv('auth:status'),
    setup: pw => inv('auth:setup', pw),
    login: (user, pw) => inv('auth:login', user, pw),
    logout: reason => inv('auth:logout', reason),
    changePassword: (oldPw, newPw) => inv('auth:changePassword', oldPw, newPw)
  },
  audit: { list: opts => inv('audit:list', opts) },
  pc: {
    procs: () => inv('pc:procs'),
    kill: pid => inv('pc:kill', pid),
    services: () => inv('pc:services'),
    serviceAction: (name, action) => inv('pc:serviceAction', name, action),
    startup: () => inv('pc:startup'),
    disks: () => inv('pc:disks'),
    updates: () => inv('pc:updates'),
    checkUpdates: () => inv('pc:checkUpdates')
  },
  backup: {
    export: opts => inv('backup:export', opts),
    pick: () => inv('backup:pick'),
    apply: token => inv('backup:apply', token)
  },
  restart: opts => inv('app:restart', opts),
  launch: ipcRenderer.sendSync('launch:getSync'), // { user, hash } po restartu z aplikace, jinak null
  settings: {
    get: () => inv('settings:get'),
    set: s => inv('settings:set', s)
  },
  screenSize: () => inv('screen:size'),
  abort: () => inv('shutdown:abort'),
  sys: {
    stats: () => inv('sys:stats'),
    disks: () => inv('sys:disks'),
    procs: () => inv('sys:procs')
  }
});
