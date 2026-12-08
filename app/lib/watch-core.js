// wCLAUDE — Veille : fonctions pures (sans Electron), testées par test/unit.test.mjs.
// Détection déterministe, aucune IA : normalisation du texte, lignes ajoutées, numéros de version, flux RSS/Atom.

const MAX_TEXT = 200 * 1024; // texte de référence gardé par source
const MAX_LINE = 400;

/** Texte visible → lignes nettoyées (espaces réduits, lignes vides et doublons consécutifs retirés), borné. */
function normalize(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/[\s ​]+/g, ' ').trim().slice(0, MAX_LINE);
    if (line && line !== out[out.length - 1]) out.push(line);
  }
  let s = out.join('\n');
  if (s.length > MAX_TEXT) s = s.slice(0, MAX_TEXT).replace(/\n[^\n]*$/, '');
  return s;
}

const wordCount = (text) => (String(text).match(/[\p{L}\p{N}]+/gu) || []).length;

// Lignes qui changent à chaque visite sans rien dire (heures, compteurs, « il y a 5 minutes ») : jamais une alerte.
const NOISE = [
  /^[\d\s.,:;/+\-–—%()|·•]*$/,
  /^(il y a|hace|fa|\d+\s*(s|sec|min|h|j|d|days?|hours?|minutes?|seconds?|jours?|heures?|giorni|ore|días|horas)\b.*\b(ago|fa)?)\b/i,
  /^\d+\s*(s|sec|min|mins|h|hrs?|d|days?|hours?|minutes?|jours?|heures?)\s*(ago)?$/i,
  /^(\d+(\.\d+)?[kKmM]?\s*)?(views?|vues|likes?|comments?|commentaires|visualizaciones|visualizzazioni|downloads?|téléchargements)$/i,
  // compteur suivi d'un ou deux mots : « 6 507 625 membres », « 1.2k upvotes », « 85 872 members online »
  /^[+\-]?\d[\d\s.,\u00a0\u202f]*[kKmM]?\s+\p{L}+(\s(online|en ligne|connectés|en línea|in linea|mensuels|monthly|mensuales|mensili))?$/iu,
  // publicités
  /^(sponsoris[ée]e?|sponsored|promoted|publicité|publicidad|pubblicità|annonce|advertisement|ad|promu)$/i,
];
// Dates et âges seuls (« il y a 13 j », « Updated Aug 5 », « 3 days ago ») : jamais une alerte, même dans une zone choisie.
const MONTH = '(jan|feb|fév|fev|mar|apr|avr|may|mai|jun|juin|jul|juil|aug|août|aou|sep|oct|nov|dec|déc|ene|abr|ago|dic|gen|giu|lug|set|ott)[a-zéû]*\\.?';
const ALWAYS_NOISE = [
  /^(il y a|hace|fa)\s+\d+\s*\p{L}*\.?$/iu,
  /^(edited\s+|modifié\s+)?\d+\s*(s|sec|min|mins|h|hr|hrs|j|d|mo|y|days?|hours?|minutes?|months?|years?|jours?|heures?|mois|ans?)\.?\s*(ago)?$/iu,
  new RegExp(`^((updated|mis à jour|actualizado|aggiornato|published|publié)\\s+(on\\s+|le\\s+)?)?(${MONTH}\\s+\\d{1,2}(,?\\s+\\d{4})?|\\d{1,2}\\s+${MONTH}(\\s+\\d{4})?)$`, 'iu'),
];
const isNoise = (line) => line.length < 3 || !/\p{L}/u.test(line) || NOISE.some((r) => r.test(line)) || ALWAYS_NOISE.some((r) => r.test(line));

/** Lignes présentes dans le nouveau texte et absentes (ou moins nombreuses) dans l'ancien, dans l'ordre. */
function addedLines(oldText, newText, { keepNoise = false } = {}) {
  const count = new Map();
  for (const l of String(oldText || '').split('\n')) count.set(l, (count.get(l) || 0) + 1);
  const added = [];
  for (const l of String(newText || '').split('\n')) {
    const n = count.get(l) || 0;
    if (n > 0) count.set(l, n - 1);
    else if (l && (keepNoise ? !ALWAYS_NOISE.some((r) => r.test(l)) : !isNoise(l))) added.push(l);
  }
  return added;
}

/** Mots-clés : alerte seulement si l'un d'eux apparaît dans le texte ajouté (sans accents ni casse). */
const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
function matchesKeywords(lines, keywords) {
  const kw = (keywords || []).map(fold).filter(Boolean);
  if (!kw.length) return true;
  const hay = fold(lines.join('\n'));
  return kw.some((k) => hay.includes(k));
}

function parseKeywords(v) {
  if (Array.isArray(v)) return v.map((s) => String(s).trim()).filter(Boolean).slice(0, 30);
  return String(v || '').split(/[,;\n]/).map((s) => s.trim()).filter(Boolean).slice(0, 30);
}

// ---------- numéros de version ----------
const VERSION_RE = /(?<![\w.])v?(\d{1,4})\.(\d{1,4})(?:\.(\d{1,5}))?(?:\.(\d{1,5}))?(?:[-\s]?(alpha|beta|preview|rc|pre)[-.\s]?(\d{1,3})?)?(?![\w.]*\d)/gi;
const STAGE = { alpha: 1, pre: 2, preview: 2, beta: 3, rc: 4 };

function parseVersion(m) {
  const nums = [m[1], m[2], m[3], m[4]].map((x) => (x === undefined ? 0 : Number(x)));
  const stage = m[5] ? STAGE[m[5].toLowerCase()] : 9; // version finale après alpha, beta, rc
  return { text: m[0].trim(), nums, stage, stageNum: m[6] ? Number(m[6]) : 0 };
}

function compareVersions(a, b) {
  for (let i = 0; i < 4; i++) if (a.nums[i] !== b.nums[i]) return a.nums[i] - b.nums[i];
  if (a.stage !== b.stage) return a.stage - b.stage;
  return a.stageNum - b.stageNum;
}

/** Plus haut numéro de version du texte (« v1.4.3 », « 27.0.1 », « 2.0 beta 3 ») ; les dates sont ignorées. */
function highestVersion(text) {
  // Zone qui ne contient qu'un numéro (« 6.9 » d'une page Nexus lue par sélecteur) : c'est la version.
  const bare = String(text || '').trim().match(/^v?\d{1,4}(\.\d{1,5}){1,3}([-.]?[a-z]+\.?\d*)?$/i);
  if (bare) return bare[0];
  let best = null;
  for (const m of String(text || '').matchAll(VERSION_RE)) {
    const v = parseVersion(m);
    if (v.nums[0] > 999) continue; // 2026.11 : une date
    if (v.nums[2] >= 1900 && v.nums[2] <= 2100 && v.nums[0] <= 31 && v.nums[1] <= 31) continue; // 10.11.2026 : une date
    if (!m[3] && !/^v/i.test(v.text) && !m[5]) {
      // « 10.11 » seul : date ou nombre décimal plutôt qu'une version
      continue;
    }
    if (!best || compareVersions(v, best) > 0) best = v;
  }
  return best ? best.text.replace(/\s+/g, ' ') : null;
}

function versionGreater(a, b) {
  const pa = [...String(a).matchAll(VERSION_RE)][0];
  const pb = [...String(b).matchAll(VERSION_RE)][0];
  if (!pa || !pb) return a !== b;
  return compareVersions(parseVersion(pa), parseVersion(pb)) > 0;
}

// ---------- flux RSS / Atom ----------
const decode = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();

const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1] : '';
};

const looksLikeFeed = (body) => /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<(rss|feed|rdf:RDF)\b/i.test(String(body || '').slice(0, 2000));

/** Éléments d'un flux : { id, title, url, at, summary }, du plus récent au plus ancien (ordre du flux). */
function parseFeed(xml) {
  xml = String(xml || '');
  const entries = [];
  const atom = /<feed\b/i.test(xml.slice(0, 2000));
  const re = atom ? /<entry\b[\s\S]*?<\/entry>/gi : /<item\b[\s\S]*?<\/item>/gi;
  for (const [block] of xml.matchAll(re)) {
    let url = '';
    if (atom) {
      const alt = block.match(/<link\b[^>]*rel=["']alternate["'][^>]*>/i) || block.match(/<link\b[^>]*>/i);
      url = alt ? (alt[0].match(/href=["']([^"']+)["']/i) || [])[1] || '' : '';
    } else url = decode(tag(block, 'link'));
    const title = decode(tag(block, 'title'));
    const id = decode(tag(block, atom ? 'id' : 'guid')) || url || title;
    const summary = decode(tag(block, atom ? 'summary' : 'description') || tag(block, 'content') || tag(block, 'content:encoded')).slice(0, 600);
    const at = Date.parse(decode(tag(block, atom ? 'updated' : 'pubDate') || tag(block, 'published') || tag(block, 'dc:date'))) || 0;
    if (id) entries.push({ id: id.slice(0, 500), title: title.slice(0, 300), url: url.replace(/&amp;/g, '&'), at, summary });
  }
  return entries;
}

/** <link rel="alternate" type="application/rss+xml|atom+xml" href="…"> d'une page HTML, en adresse absolue. */
function feedLink(html, base) {
  for (const [linkTag] of String(html || '').matchAll(/<link\b[^>]*>/gi)) {
    if (!/rel=["']?alternate/i.test(linkTag) || !/type=["']?application\/(rss|atom)\+xml/i.test(linkTag)) continue;
    const href = (linkTag.match(/href=["']([^"']+)["']/i) || [])[1];
    if (!href || /comments/i.test(href)) continue;
    try { return new URL(href.replace(/&amp;/g, '&'), base).href; } catch { /* adresse invalide */ }
  }
  return null;
}

/** github.com/owner/repo(/releases…) → { owner, repo } */
function githubRepo(url) {
  try {
    const u = new URL(url);
    if (!/^(www\.)?github\.com$/i.test(u.hostname)) return null;
    const [owner, repo] = u.pathname.split('/').filter(Boolean);
    if (!owner || !repo || ['orgs', 'topics', 'settings', 'marketplace', 'sponsors'].includes(owner)) return null;
    return { owner, repo: repo.replace(/\.git$/, '') };
  } catch {
    return null;
  }
}

// ---------- barrières : connexion, CAPTCHA, anti-robots (jamais contournées) ----------
const WALL = /captcha|verify (that )?you are (a )?human|are you a robot|unusual traffic|just a moment|checking your browser|attention required|access denied|vérifiez que vous (êtes|n'êtes pas)|confirmez que vous êtes humain|cloudflare ray id|enable javascript and cookies/i;

/** { title, text, hasPassword, status } → raison « main demandée » ou null. */
function needsUser({ title = '', text = '', hasPassword = false, status = 200 }) {
  if (WALL.test(title) || WALL.test(String(text).slice(0, 3000))) return 'challenge';
  if (hasPassword && wordCount(text) < 400) return 'signin';
  if ((status === 401 || status === 407)) return 'signin';
  return null;
}

/**
 * Liste d'articles d'une page sans flux RSS (blog, newsletter, archive) : liens du même site qui partagent
 * un même début de chemin (/p/…, /blog/…, /articles/…). Rend les articles dans l'ordre de la page, ou [] si la
 * page n'en montre pas au moins 3. links : [[href, texte], …] relevés dans la page.
 */
const NOT_ARTICLE = new Set(['tag', 'tags', 'category', 'categories', 'categorie', 'author', 'authors', 'auteur', 'page', 'login', 'signin', 'signup', 'subscribe', 'account', 'search', 'archive', 'archives', 'about', 'privacy', 'terms', 'legal', 'contact', 'cdn-cgi', 'feed', 'rss', 'upgrade', 'settings', 'u', 'user', 'users', 'r', 'search']);
function articleList(links, pageUrl, { min = 3, max = 40 } = {}) {
  let page;
  try { page = new URL(pageUrl); } catch { return []; }
  const host = (h) => h.replace(/^www\./, '');
  const groups = new Map();
  for (const [href, text] of links || []) {
    let u;
    try { u = new URL(href, page); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || host(u.hostname) !== host(page.hostname)) continue;
    const segs = u.pathname.split('/').filter(Boolean);
    if (!segs.length || u.pathname.replace(/\/$/, '') === page.pathname.replace(/\/$/, '')) continue;
    if (segs.some((x) => NOT_ARTICLE.has(x.toLowerCase()))) continue;
    const last = segs[segs.length - 1];
    if (last.length < 6 || /\.(png|jpe?g|gif|webp|svg|pdf|zip|css|js)$/i.test(last)) continue;
    if (segs.length === 1 && !/[-_]/.test(last)) continue; // /pricing, /features… : pas des articles
    const key = segs.length > 1 ? segs.slice(0, -1).join('/') : '';
    const url = `${u.origin}${u.pathname}`;
    if (!groups.has(key)) groups.set(key, new Map());
    const g = groups.get(key);
    // carte d'article : « Dec 8, 2026 • 11 min read / Titre / Chapeau » → titre + chapeau (résumé)
    const meta = /^\W*([a-zéû]{3,9}\.? \d{1,2},? \d{4}|\d{1,2} [a-zéû]{3,9}\.? \d{4}|\d+\s*(min|minutes?)\b)/i;
    const lines = String(text || '').split(/\n+/).map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l && /\p{L}{3}/u.test(l) && !meta.test(l) && !(l.length < 30 && l === l.toUpperCase())); // « VISION IA » : signature, pas texte
    const title = (lines[0] || '').slice(0, 200);
    const summary = lines.slice(1).join(' ').slice(0, 400);
    const cur = g.get(url);
    if (!cur) g.set(url, { title, summary, order: g.size });
    else if (title.length > cur.title.length) Object.assign(cur, { title, summary: summary || cur.summary });
  }
  let best = null;
  for (const g of groups.values()) if (!best || g.size > best.size) best = g;
  if (!best || best.size < min) return [];
  return [...best.entries()].sort((a, b) => a[1].order - b[1].order).slice(0, max).map(([url, v]) => ({
    id: url, url, at: 0, summary: v.summary || '',
    title: v.title || decodeURIComponent(url.split('/').filter(Boolean).pop()).replace(/[-_]+/g, ' ').slice(0, 200),
  }));
}

module.exports = {
  articleList,
  MAX_TEXT, normalize, wordCount, addedLines, isNoise, matchesKeywords, parseKeywords,
  highestVersion, versionGreater, parseFeed, looksLikeFeed, feedLink, githubRepo, needsUser, decode,
};
