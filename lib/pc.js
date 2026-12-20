// Správa PC: procesy, služby, spouštěné programy, disky a aktualizace (PowerShell, jen lokálně)
const { run, json, q } = require('./ps');

// Procesy a služby, které se z aplikace nikdy neukončují ani nezastavují
const PROTECTED_PROCS = new Set(['system', 'idle', 'registry', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass',
  'svchost', 'dwm', 'fontdrvhost', 'memcompression', 'secure system', 'electron', 'vellin']);
const PROTECTED_SERVICES = new Set(['rpcss', 'dcomlaunch', 'lsm', 'samss', 'eventlog', 'winmgmt', 'plugplay', 'power',
  'profsvc', 'usermanager', 'cryptsvc', 'bfe', 'mpssvc', 'brokerinfrastructure', 'systemeventsbroker', 'coreuiregistrar']);

const procs = () => json("Get-Process | Sort-Object WS -Descending | Select-Object Name,Id,@{n='MB';e={[math]::Round($_.WS/1MB)}},@{n='CPU';e={if($_.CPU){[math]::Round($_.CPU,1)}else{0}}} | ConvertTo-Json -Compress");

async function killProcess(pid) {
  pid = Number(pid);
  if (!Number.isInteger(pid) || pid <= 4) return { ok: false, error: 'Neplatné PID.' };
  if (pid === process.pid) return { ok: false, error: 'Aplikaci Vellin nelze ukončit tímto způsobem.' };
  const info = await run(`(Get-Process -Id ${pid} -ErrorAction Stop).ProcessName`);
  if (!info.ok) return { ok: false, error: 'Proces neexistuje (nebo už skončil).' };
  if (PROTECTED_PROCS.has(info.out.toLowerCase())) return { ok: false, error: `Proces ${info.out} je chráněný a nelze ho ukončit.` };
  // Aplikace jako Discord běží v mnoha procesech a hlavní proces ukončené potomky hned znovu spustí – proto se ukončí všechny se stejným názvem
  const r = await run(`$n = Get-Process -Name ${q(info.out)} -ErrorAction Stop; $n | Stop-Process -Force -ErrorAction Stop; $n.Count`);
  return r.ok ? { ok: true, name: info.out, count: parseInt(r.out, 10) || 1 } : { ok: false, error: r.err.split('\n').find(Boolean) || 'Proces se nepodařilo ukončit.' };
}

const services = () => json("Get-Service | Sort-Object DisplayName | Select-Object Name,DisplayName,@{n='Status';e={[string]$_.Status}},@{n='StartType';e={[string]$_.StartType}} | ConvertTo-Json -Compress", 30000);

async function serviceAction(name, action) {
  if (!/^[A-Za-z0-9_.$-]{1,80}$/.test(String(name))) return { ok: false, error: 'Neplatný název služby.' };
  if (!['start', 'stop', 'restart'].includes(action)) return { ok: false, error: 'Neplatná akce.' };
  if (action !== 'start' && PROTECTED_SERVICES.has(String(name).toLowerCase())) return { ok: false, error: 'Tuto systémovou službu nelze zastavit ani restartovat.' };
  const cmd = { start: 'Start-Service', stop: 'Stop-Service -Force', restart: 'Restart-Service -Force' }[action];
  const r = await run(`$ErrorActionPreference='Stop'; ${cmd} -Name ${q(name)}`, 60000);
  if (r.ok) return { ok: true };
  // PowerShell vrací víceřádkovou chybu; bez práv správce je důvodem „Cannot open … service“ / „Access is denied“
  if (/access|přístup|denied|oprávn|cannot open|nelze otev/i.test(r.err))
    return { ok: false, error: 'Nedostatečná oprávnění – tuto službu může ovládat jen správce (spusť Vellin jako správce).' };
  return { ok: false, error: r.err.replace(/\s+/g, ' ').replace(/^.*?:\s*/, '').slice(0, 160) || 'Akce se nezdařila.' };
}

const startup = () => json("Get-CimInstance Win32_StartupCommand | Select-Object Name,Command,Location,User | ConvertTo-Json -Compress", 30000);
const disks = () => json("Get-PhysicalDisk | Select-Object FriendlyName,@{n='MediaType';e={[string]$_.MediaType}},@{n='HealthStatus';e={[string]$_.HealthStatus}},@{n='OperationalStatus';e={[string]$_.OperationalStatus}},@{n='GB';e={[math]::Round($_.Size/1GB)}} | ConvertTo-Json -Compress", 30000);

async function updates() {
  const hot = await json("Get-HotFix | Sort-Object InstalledOn -Descending | Select-Object -First 8 HotFixID,Description,@{n='InstalledOn';e={if($_.InstalledOn){$_.InstalledOn.ToString('yyyy-MM-dd')}else{''}}} | ConvertTo-Json -Compress", 40000);
  const rb = await run("(Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired') -or (Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending')");
  return { hotfixes: hot, rebootPending: rb.out === 'True' };
}
// Hledání čekajících aktualizací přes Windows Update (jen vyhledání, nic se neinstaluje) – může trvat desítky sekund
async function checkUpdates() {
  const r = await run("$s=New-Object -ComObject Microsoft.Update.Session;$r=$s.CreateUpdateSearcher().Search('IsInstalled=0 and IsHidden=0');"
    + "@($r.Updates | ForEach-Object { [pscustomobject]@{Title=$_.Title;KB=($_.KBArticleIDs -join ',');MB=[math]::Round($_.MaxDownloadSize/1MB)} }) | ConvertTo-Json -Compress", 180000);
  if (!r.ok) return { ok: false, error: r.err.split('\n').find(Boolean) || 'Vyhledání aktualizací se nezdařilo.' };
  if (!r.out) return { ok: true, items: [] };
  try { const j = JSON.parse(r.out); return { ok: true, items: Array.isArray(j) ? j : [j] }; } catch { return { ok: true, items: [] }; }
}

module.exports = { procs, killProcess, services, serviceAction, startup, disks, updates, checkUpdates, PROTECTED_PROCS, PROTECTED_SERVICES };
