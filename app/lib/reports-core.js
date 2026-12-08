// wCLAUDE — Rapports de veille : validation et mise en forme, sans Electron (testable).
// L'agent connecté rédige le rapport ; wCLAUDE le range, l'affiche et recueille les décisions de l'utilisateur.
const FAMILIES = ['skyrim', 'toolkit', 'clients', 'other'];
const ANSWERS = ['yes', 'later', 'no'];
const LIMITS = { title: 90, summary: 300, label: 24, detail: 240, details: 3, decisions: 12, infos: 12, quiet: 30, quietItem: 200 };

const str = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function link(v) {
  if (!v || typeof v !== 'object') return null;
  const url = str(v.url, 2000);
  if (!/^https?:\/\//i.test(url)) return null;
  return { url, label: str(v.label, 120) || url };
}

function topic(v, i, kind) {
  if (!v || typeof v !== 'object') throw new Error(`${kind}[${i}] must be an object`);
  const title = str(v.title, LIMITS.title);
  if (!title) throw new Error(`${kind}[${i}].title is required`);
  const family = FAMILIES.includes(v.family) ? v.family : 'other';
  const out = {
    id: str(v.id, 40) || `${kind === 'decisions' ? 'd' : 'i'}${i + 1}`,
    auto: !str(v.id, 40), // id donné par wCLAUDE, pas par l'agent
    title,
    family,
    label: str(v.label, LIMITS.label),
    details: (Array.isArray(v.details) ? v.details : []).map((d) => str(d, LIMITS.detail)).filter(Boolean).slice(0, LIMITS.details),
    link: link(v.link),
  };
  if (kind === 'decisions') {
    const e = Number(v.effort);
    out.effort = e >= 1 && e <= 3 ? Math.round(e) : 2;
    out.answer = null;
    out.applied = null;
  }
  return out;
}

/** Contrôle et nettoie un rapport envoyé par l'agent. Lève une erreur lisible si l'essentiel manque. */
function normalize(input = {}) {
  const summary = str(input.summary, LIMITS.summary);
  if (!summary) throw new Error('summary is required (one short sentence)');
  const decisions = (Array.isArray(input.decisions) ? input.decisions : []).slice(0, LIMITS.decisions).map((d, i) => topic(d, i, 'decisions'));
  const infos = (Array.isArray(input.infos) ? input.infos : []).slice(0, LIMITS.infos).map((d, i) => topic(d, i, 'infos'));
  const ids = new Set();
  for (const d of decisions) {
    if (ids.has(d.id)) d.id = `${d.id}-${ids.size + 1}`;
    ids.add(d.id);
  }
  return {
    title: str(input.title, LIMITS.title),
    summary,
    agent: str(input.agent, 60),
    itemsRead: Math.max(0, Math.round(Number(input.items_read ?? input.itemsRead) || 0)),
    decisions,
    infos,
    quiet: (Array.isArray(input.quiet) ? input.quiet : []).map((q) => str(q, LIMITS.quietItem)).filter(Boolean).slice(0, LIMITS.quiet),
  };
}

const answered = (r) => r.decisions.filter((d) => d.answer).length;
/** Un rapport attend l'utilisateur tant que ses réponses ne sont pas envoyées et qu'il a des décisions. */
const waiting = (r) => !r.submittedAt && r.decisions.length > 0;

/** Faut-il un nouveau rapport ? Demande explicite, ou aucun depuis 7 jours alors que la veille a du nouveau. */
function due({ last, unread, requested, now = Date.now() }) {
  if (requested) return 'requested';
  if (!unread) return '';
  if (!last) return 'first';
  return now - last >= 7 * 24 * 3600 * 1000 ? 'weekly' : '';
}

/** Mise à jour d'un rapport : chaque décision reprend la réponse (et le « fait ») de l'ancienne de même id ou de même titre. */
// Rend le nombre de décisions nouvelles (sans équivalent dans l'ancien rapport).
function carryAnswers(old, next) {
  const used = new Set();
  let fresh = 0;
  const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  for (const d of next.decisions) {
    const free = old.decisions.filter((x) => !used.has(x));
    // le titre d'abord ; l'id seulement s'il vient de l'agent (sinon d1, d2… désigneraient d'autres décisions)
    const o = free.find((x) => same(x.title, d.title)) || (!d.auto && free.find((x) => x.id === d.id));
    if (o) { used.add(o); Object.assign(d, { id: o.id, answer: o.answer, applied: o.applied, matched: true }); } else fresh++;
  }
  // une décision nouvelle ne doit reprendre l'id d'aucune ancienne décision, ni celui d'une autre
  const taken = new Set([...old.decisions.map((o) => o.id), ...next.decisions.filter((d) => d.matched).map((d) => d.id)]);
  let n = 1;
  for (const d of next.decisions) {
    if (d.matched) continue;
    while (taken.has(d.id)) d.id = `n${n++}`;
    taken.add(d.id);
  }
  for (const d of next.decisions) delete d.matched;
  return fresh;
}

module.exports = { carryAnswers, FAMILIES, ANSWERS, LIMITS, normalize, answered, waiting, due };
