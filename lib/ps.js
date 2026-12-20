// Spouštění PowerShellu (bez shellu, argumenty předávané jako pole) + pomocné funkce
const { execFile } = require('child_process');

const q = s => "'" + String(s).replace(/'/g, "''") + "'"; // bezpečné uvození řetězce pro PowerShell
const PRE = "[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ProgressPreference='SilentlyContinue';";

function run(script, timeout = 15000) {
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PRE + script],
      { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => resolve({ ok: !err, out: (stdout || '').trim(), err: ((stderr || '') || (err && err.message) || '').trim() }));
  });
}
// Výstup ConvertTo-Json vždy jako pole (PowerShell vrací u jediné položky objekt)
async function json(script, timeout) {
  const r = await run(script, timeout);
  if (!r.ok || !r.out) return [];
  try { const j = JSON.parse(r.out); return Array.isArray(j) ? j : [j]; } catch { return []; }
}

module.exports = { run, json, q };
