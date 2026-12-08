// wCLAUDE — Rapports de veille : stockage (reports.json) et décisions de l'utilisateur.
// Le rapport est écrit par l'agent connecté (outil MCP watch_report_save) ; rien ici n'appelle d'IA.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const core = require('./reports-core');
const { SUPPORT_DIR } = require('./config');

const FILE = path.join(SUPPORT_DIR, 'reports.json');
const KEEP = 26; // six mois de rapports hebdomadaires

let data = null;
const listeners = [];

function load() {
  if (data) return data;
  try { data = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { data = null; }
  if (!data || !Array.isArray(data.reports)) data = { version: 1, requestedAt: 0, reports: [] };
  return data;
}

function changed() {
  fs.mkdirSync(SUPPORT_DIR, { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, FILE);
  for (const fn of listeners) { try { fn(); } catch { /* écouteur fermé */ } }
}

const byId = (id) => load().reports.find((r) => r.id === String(id));
const latest = () => load().reports[0] || null;

/** Enregistre un rapport ; replaces = id d'un rapport à mettre à jour (mêmes place et id, réponses gardées). */
function save(input, { agent, replaces } = {}) {
  const r = core.normalize(input);
  if (!r.agent) r.agent = agent || '';
  const old = replaces ? byId(replaces) : null;
  if (replaces && !old) throw new Error('no_report');
  if (old) {
    const fresh = core.carryAnswers(old, r);
    Object.assign(old, r, { updatedAt: Date.now(), submittedAt: fresh ? 0 : old.submittedAt }); // décision nouvelle : réponses à renvoyer
    data.requestedAt = 0;
    changed();
    return old;
  }
  const rep = { id: crypto.randomBytes(5).toString('hex'), createdAt: Date.now(), submittedAt: 0, ...r };
  load().reports.unshift(rep);
  data.reports = data.reports.slice(0, KEEP);
  data.requestedAt = 0;
  changed();
  return rep;
}

function answer(id, decisionId, value) {
  const r = byId(id);
  if (!r) throw new Error('no_report');
  const d = r.decisions.find((x) => x.id === String(decisionId));
  if (!d) throw new Error('no_decision');
  d.answer = core.ANSWERS.includes(value) && d.answer !== value ? value : null;
  r.submittedAt = 0; // une réponse modifiée doit être renvoyée
  changed();
  return r;
}

function submit(id) {
  const r = byId(id);
  if (!r) throw new Error('no_report');
  r.submittedAt = Date.now();
  changed();
  return r;
}

/** L'agent signale ce qu'il a fait d'une décision (« fait », « essayé, échec »…). */
function markApplied(id, list) {
  const r = byId(id);
  if (!r) throw new Error('no_report');
  let n = 0;
  for (const a of list || []) {
    const d = r.decisions.find((x) => x.id === String(a.decision_id ?? a.id));
    if (d) { d.applied = { at: Date.now(), note: String(a.note || '').slice(0, 300) }; n++; }
  }
  if (n) changed();
  return n;
}

function request() { load().requestedAt = Date.now(); changed(); return true; }

function snapshot() {
  const d = load();
  return {
    reports: d.reports.map((r) => ({ ...r, answered: core.answered(r), waiting: core.waiting(r) })),
    requestedAt: d.requestedAt || 0,
    waiting: d.reports.filter(core.waiting).length,
    file: FILE,
  };
}

/** Rapport à rédiger ? (pour watch_digest et watch_report_context) */
function due(unread) {
  const last = latest();
  return core.due({ last: last && last.createdAt, unread, requested: load().requestedAt });
}

function onChange(fn) { listeners.push(fn); }

module.exports = { FILE, save, answer, submit, markApplied, request, snapshot, due, byId, latest, onChange, waitingCount: () => load().reports.filter(core.waiting).length };
