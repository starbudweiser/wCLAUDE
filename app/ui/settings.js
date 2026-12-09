import { t, $, esc, invoke, send, on, brand, fit } from './panel.js';

const fmtDate = (ms) => new Intl.DateTimeFormat(window.wclaude.lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
let s = {};
let yt = {};
let upd = {};
let ytNote = ['', ''];
let copied = false;

const row = (label, desc, control = '', cls = '') => `<div class="r"><div class="l">${esc(label)}${desc ? `<div class="d ${cls}">${esc(desc)}</div>` : ''}</div>${control ? `<div class="c">${control}</div>` : ''}</div>`;
const sw = (key, label, onValue, disabled) => `<button class="sw" type="button" role="switch" data-sw="${key}" aria-label="${esc(label)}" aria-checked="${!!onValue}"${disabled ? ' disabled' : ''}></button>`;
const seg = (key, label, values, current, name) => `<span class="seg" role="radiogroup" aria-label="${esc(label)}">${values.map((v) => `<button type="button" role="radio" data-seg="${key}" data-value="${v}" aria-checked="${v === current}">${esc(name(v))}</button>`).join('')}</span>`;
const btn = (act, text, extra = '') => `<button class="sc-btn sc-btn--secondary" type="button" data-act="${act}"${extra}>${esc(text)}</button>`;
const toggle = (key, labelKey, desc, disabled) => row(t(labelKey), desc, sw(key, t(labelKey), s[key], disabled));
const group = (title, body) => `<section><h2>${esc(title)}</h2><div class="box">${body}</div></section>`;

function updText() {
  const v = { version: upd.latest, current: upd.current };
  const status = {
    uptodate: ['upd.upToDate', { version: upd.current }], available: ['upd.available', v], ready: ['upd.ready', v],
    checking: ['upd.checking'], downloading: ['upd.downloading', v], verifying: ['upd.verifying'], error: ['upd.error'],
  }[upd.status];
  if (status) return t(...status);
  return upd.lastCheck ? t('upd.lastCheck', { date: fmtDate(upd.lastCheck) }) : t('upd.never');
}

function youtube() {
  const channel = yt.connected ? t('settings.youtubeChannel', { channel: (yt.channel && yt.channel.title) || '—' }) : t('settings.youtubeNotConnected');
  const connect = yt.clientConfigured && (!yt.connected || yt.needsReconnect);
  let html = row(channel, yt.needsReconnect ? t('settings.youtubeNeedsReconnect') : t(yt.clientConfigured ? 'settings.youtubeClient' : 'settings.youtubeNoClient'),
    (connect ? btn('ytConnect', t(yt.connected ? 'settings.youtubeReconnect' : 'settings.youtubeConnect')) : '') + (yt.connected ? btn('ytDisconnect', t('settings.youtubeDisconnect')) : ''));
  html += row(t('settings.youtubeKey'), yt.clientConfigured ? '' : t('settings.youtubeHow'), btn('ytChoose', t(yt.clientConfigured ? 'settings.youtubeReplace' : 'settings.youtubeChoose')));
  if (!yt.clientConfigured) {
    html += `<form id="ytForm" autocomplete="off">
      <label class="sc-field"><span class="sc-field__label">${esc(t('settings.youtubeClientId'))}</span><input class="sc-field__input" id="ytId" type="text" spellcheck="false"></label>
      <label class="sc-field"><span class="sc-field__label">${esc(t('settings.youtubeClientSecret'))}</span><input class="sc-field__input" id="ytSecret" type="password"></label>
      <div class="c"><button class="sc-btn sc-btn--secondary" type="submit">${esc(t('settings.youtubeSave'))}</button></div></form>`;
  }
  if (ytNote[0]) html += `<div class="r"><div class="l ${ytNote[1]}">${esc(t(ytNote[0]))}</div></div>`;
  return html;
}

function render() {
  const focus = document.activeElement && document.activeElement.closest('[data-sw],[data-seg],[data-act]');
  const typed = [$('ytId')?.value, $('ytSecret')?.value];
  const pct = (v) => (v === 150 || v === 130 ? `${v} %` : String(v));
  $('left').innerHTML =
    group(t('settings.general'),
      row(t('settings.icon'), '', seg('iconMode', t('settings.icon'), ['menubar', 'dock', 'both'], s.iconMode, (m) => t('settings.icon.' + m)))
      + toggle('autoStart', 'settings.autoStart', t(s.autoStartAvailable ? 'settings.autoStartHint' : 'settings.autoStartDev'), !s.autoStartAvailable)
      + row(t('upd.auto'), updText(), btn('updCheck', t('upd.checkNow')) + sw('autoInstall', t('upd.auto'), s.autoInstall), upd.status === 'error' ? 'err' : ''))
    + group(t('settings.display'),
      toggle('legibleFont', 'settings.legibleFont', '')
      + row(t('settings.textSize'), '', seg('textSize', t('settings.textSize'), [100, 115, 130, 150], s.textSize, (v) => (v === 150 ? '150 %' : String(v))))
      + row(t('settings.uiSize'), '', seg('uiSize', t('settings.uiSize'), [90, 100, 115, 130], s.uiSize, (v) => (v === 130 ? '130 %' : String(v)))))
    + group(t('settings.agent'),
      toggle('agentControl', 'settings.agentAllow', t('settings.agentAllowHint'))
      + row(t('settings.mcp'), [s.agentActive ? t('settings.agentState', { port: s.cdpPort }) : t('settings.agentOff'), s.lastAgent ? t('settings.agentConnected', { agent: s.lastAgent }) : ''].filter(Boolean).join(' · '),
        btn('copy', t(copied ? 'settings.copied' : 'settings.copyConfig'))));
  $('right').innerHTML =
    group(t('settings.navigation'),
      row(t('settings.downloads'), s.downloadsDir.replace(/^\/Users\/[^/]+/, '~'), btn('dlOpen', t('settings.openFolder')))
      + toggle('mdownLink', 'settings.mdownLink', t(s.mdownInstalled ? 'settings.mdownHint' : 'settings.mdownMissing'))
      + row(t('settings.mobile'), s.mobileSites.length ? '' : t('settings.mobileEmpty'))
      + s.mobileSites.map((site) => row(site, '', btn('remove', t('settings.remove'), ` data-site="${esc(site)}"`))).join(''))
    + group(t('settings.youtube'), youtube())
    + group(t('settings.watch'),
      toggle('watchNotify', 'settings.watchNotify', t('settings.watchNotifyHint'))
      + row(t('settings.watchSources'), '', btn('watchOpen', t('settings.watchOpen'))));
  if ($('ytId')) { $('ytId').value = typed[0] || ''; $('ytSecret').value = typed[1] || ''; }
  if (focus) {
    const d = focus.dataset;
    const q = d.sw ? `[data-sw="${d.sw}"]` : d.seg ? `[data-seg="${d.seg}"][data-value="${d.value}"]` : `[data-act="${d.act}"]`;
    document.querySelector(q)?.focus();
  }
  brand();
  fit();
}

const ytResult = (r, errorKey) => {
  if (r.cancelled) return;
  ytNote = r.error ? [errorKey, 'err'] : ['', ''];
  if (!r.error) yt = r;
  render();
};

const actions = {
  dlOpen: () => send('downloads:open'),
  watchOpen: () => invoke('settings:openWatch'),
  copy: async () => { await invoke('settings:copyConfig'); copied = true; render(); },
  updCheck: async () => { upd = { ...upd, status: 'checking' }; render(); upd = await invoke('update:check'); render(); },
  remove: async (el) => { await invoke('settings:removeMobile', el.dataset.site); load(); },
  ytChoose: async () => ytResult(await invoke('yt:import'), 'settings.youtubeBadFile'),
  ytConnect: async () => { ytNote = ['settings.youtubeWaiting', '']; render(); ytResult(await invoke('yt:connect'), 'settings.youtubeError'); },
  ytDisconnect: async () => { yt = await invoke('yt:disconnect'); render(); },
};

document.body.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-sw],[data-seg],[data-act]');
  if (!el) return;
  const { sw: key, seg: segKey, value, act } = el.dataset;
  if (act) return actions[act](el);
  if (key) {
    const v = !s[key];
    const r = await invoke('settings:set', { key, value: v });
    s[key] = key === 'autoStart' ? r : v;
  } else {
    s[segKey] = segKey === 'iconMode' ? value : Number(value);
    await invoke('settings:set', { key: segKey, value: s[segKey] });
  }
  render();
});
document.body.addEventListener('submit', async (e) => {
  e.preventDefault();
  const r = await invoke('yt:saveClient', { clientId: $('ytId').value, clientSecret: $('ytSecret').value });
  $('ytSecret').value = '';
  ytResult(r, 'settings.youtubeBadValues');
});

async function load() {
  s = await invoke('settings:get');
  upd = s.update;
  render();
}

$('title').textContent = t('settings.heading');
on('update:state', (u) => { upd = u; if (s.downloadsDir) render(); });
load().then(async () => { yt = await invoke('yt:status'); render(); });
