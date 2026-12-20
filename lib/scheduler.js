// Plány vypnutí v Plánovači úloh Windows (složka \Vellin\), aby se provedly i při zavřené aplikaci.
// Úloha běží pod aktuálním uživatelem (jen když je přihlášen), proto nejsou potřeba práva správce.
const { run, json, q } = require('./ps');

const FOLDER = '\\Vellin\\';
const taskName = id => 'Vellin_' + id;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function trigger(plan) {
  const at = `([datetime]::ParseExact(${q(plan.when)},'yyyy-MM-ddTHH:mm',[Globalization.CultureInfo]::InvariantCulture))`;
  switch (plan.repeat) {
    case 'daily': return `New-ScheduledTaskTrigger -Daily -At ${at}`;
    case 'weekdays': return `New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At ${at}`;
    case 'weekly': return `New-ScheduledTaskTrigger -Weekly -DaysOfWeek ${DAYS[new Date(plan.when).getDay()]} -At ${at}`;
    default: return `New-ScheduledTaskTrigger -Once -At ${at}`;
  }
}
const actionArgs = (plan, warn) =>
  plan.action === 'h' ? '/h' : `${plan.action === 'r' ? '/r' : '/s'} /t ${warn} /c "Planovane z aplikace Vellin"`;

async function register(plan, warn) {
  const script = `$ErrorActionPreference='Stop';
$a=New-ScheduledTaskAction -Execute 'shutdown.exe' -Argument ${q(actionArgs(plan, warn))};
$t=${trigger(plan)};
$s=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 5);
Register-ScheduledTask -TaskName ${q(taskName(plan.id))} -TaskPath ${q(FOLDER)} -Action $a -Trigger $t -Settings $s -Force | Out-Null`;
  const r = await run(script, 30000);
  return r.ok ? { ok: true } : { ok: false, error: r.err.split('\n').find(Boolean) || 'Úlohu se nepodařilo vytvořit.' };
}
const unregister = id =>
  run(`Unregister-ScheduledTask -TaskName ${q(taskName(id))} -TaskPath ${q(FOLDER)} -Confirm:$false -ErrorAction SilentlyContinue`, 20000);

async function listIds() {
  const rows = await json(`Get-ScheduledTask -TaskPath ${q(FOLDER)} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty TaskName | ConvertTo-Json -Compress`);
  return rows.map(String).filter(n => n.startsWith('Vellin_')).map(n => n.slice(7));
}
// Sladí Windows s plány v aplikaci: chybějící úlohy dotvoří, cizí (osiřelé) ve složce \Vellin\ smaže
async function reconcile(osPlans, warn) {
  const have = new Set(await listIds()), want = new Set(osPlans.map(p => p.id));
  for (const id of have) if (!want.has(id)) await unregister(id);
  const failed = [];
  for (const p of osPlans) if (!have.has(p.id)) { const r = await register(p, warn); if (!r.ok) failed.push(p.id); }
  return { failed };
}

module.exports = { register, unregister, listIds, reconcile, taskName, FOLDER };
