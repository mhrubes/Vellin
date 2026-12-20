// Protokol akcí: kdo, kdy a co udělal. Ukládá se do audit.json (posledních MAX záznamů).
const fs = require('fs');

const MAX = 2000;

module.exports = function createAudit(filePath) {
  let entries = [];
  try { const j = JSON.parse(fs.readFileSync(filePath, 'utf8')); if (Array.isArray(j)) entries = j.slice(-MAX); } catch {}

  function save() {
    try { fs.writeFileSync(filePath + '.tmp', JSON.stringify(entries)); fs.renameSync(filePath + '.tmp', filePath); } catch {}
  }
  return {
    add(user, action, detail = '') {
      entries.push({ t: new Date().toISOString(), user: String(user || '–'), action: String(action), detail: String(detail).slice(0, 300) });
      if (entries.length > MAX) entries = entries.slice(-MAX);
      save();
    },
    // nejnovější první; volitelný filtr podle kategorie (část akce před tečkou) a textu
    list({ category = '', text = '', limit = 500 } = {}) {
      const tx = String(text).toLowerCase();
      return entries.slice().reverse()
        .filter(e => (!category || e.action.startsWith(category + '.')) && (!tx || `${e.user} ${e.action} ${e.detail}`.toLowerCase().includes(tx)))
        .slice(0, Math.max(1, Math.min(MAX, limit)));
    },
    count: () => entries.length
  };
};
