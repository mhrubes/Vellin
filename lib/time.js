// Čistá časová logika (bez závislostí na Electronu) – plány a opakování
const pad = n => String(n).padStart(2, '0');
const localIso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const isWeekend = d => d.getDay() === 0 || d.getDay() === 6;
const WHEN_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

// Další výskyt opakované akce po čase "from" (ms); pro neopakované (nebo neplatné) vrací null.
// repeat: 'daily' | 'weekdays' (po–pá) | 'weekly' (stejný den v týdnu)
// hm: kotva původního času "HH:mm" – zajistí, že se čas po přechodu na letní/zimní čas nevrátí posunutý navždy
function nextOccurrence(whenStr, repeat, from, hm) {
  const m = WHEN_RE.exec(String(whenStr));
  if (!m || !repeat || repeat === 'none') return null;
  const y = +m[1], mo = +m[2] - 1, da = +m[3];
  let H = +m[4], Mi = +m[5];
  if (typeof hm === 'string' && /^\d{2}:\d{2}$/.test(hm)) { H = +hm.slice(0, 2); Mi = +hm.slice(3); }
  const step = repeat === 'weekly' ? 7 : 1;
  for (let k = 0; k < 4000; k++) {
    const cand = new Date(y, mo, da + k * step, H, Mi);
    if (cand.getTime() > from && !(repeat === 'weekdays' && isWeekend(cand))) return localIso(cand);
  }
  return null;
}

module.exports = { pad, localIso, isWeekend, nextOccurrence };
