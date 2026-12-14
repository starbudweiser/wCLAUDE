// wCLAUDE — navigateur pilotable par un agent IA (MCP), interface Socle.
const {
  app, BrowserWindow, WebContentsView, Menu, ipcMain, session, shell, screen, clipboard, nativeTheme, Notification, dialog, webContents } = require('electron');
const path = require('path');
const fs = require('fs');
const config = require('./lib/config');
const i18n = require('./lib/i18n');
const keychain = require('./lib/keychain');
const updater = require('./lib/updater');
const control = require('./lib/control');
const youtube = require('./lib/youtube');
const presence = require('./lib/presence');
const autostart = require('./lib/autostart');
const watch = require('./lib/watch');
const reports = require('./lib/reports');
const mdown = require('./lib/mdown');
const browserImport = require('./lib/browserimport');
const pkg = require('../package.json');

const UI = path.join(__dirname, 'ui');
const { pathToFileURL } = require('url');
const NEWTAB_BASE = pathToFileURL(path.join(UI, 'newtab.html')).href;
let NEWTAB = NEWTAB_BASE; // complété après le choix de la langue (textes passés dans l'adresse)
const isNewTab = (url) => String(url || '').startsWith(NEWTAB_BASE);
const WATCH_URL = pathToFileURL(path.join(UI, 'watch.html')).href;
const WATCH_ADDRESS = 'wclaude://veille';
const isWatch = (url) => String(url || '').split(/[?#]/)[0] === WATCH_URL;
// Onglets en sommeil : un onglet rouvert au démarrage ou inutilisé depuis SLEEP_AFTER ne garde pas sa page en
// mémoire (page locale vide à la place). Il la recharge quand on l'affiche ou quand un agent s'en sert.
const SLEEP_BASE = pathToFileURL(path.join(UI, 'sleep.html')).href;
const isSleepPage = (url) => String(url || '').startsWith(SLEEP_BASE);
const SLEEP_AFTER = Number(process.env.WCLAUDE_SLEEP_AFTER_MS) || 30 * 60 * 1000; // variable : essais seulement
const isWatchAddress = (text) => /^wclaude:\/\/(veille|watch)\/?$/i.test(String(text || '').trim());
const identity = require('./lib/identity');
const DESKTOP = identity.desktopIdentity({
  chromeVersion: process.versions.chrome,
  macVersion: typeof process.getSystemVersion === 'function' ? process.getSystemVersion() : '',
  arch: process.arch,
});
const CHROME_UA = DESKTOP.userAgent;
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
const IPHONE = { width: 390, height: 844, scale: 3 };
let TOOLBAR_H = 92; // rangée des onglets (40) + barre de navigation (52) + barre du relais quand elle est affichée (mesurée par la page)
const BACKGROUND = process.argv.includes('--background');

// ---------- avant le démarrage ----------
// Dossier de données d'abord : le verrou « une seule instance » en dépend (une édition d'essai a le sien).
app.setName('wCLAUDE');
app.setPath('userData', config.SUPPORT_DIR);
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
app.userAgentFallback = CHROME_UA;
const AGENT_CONTROL = config.get('agentControl') !== false;
const CDP_PORT = Number(process.env.WCLAUDE_CDP_PORT || config.get('cdpPort') || 9333);
if (AGENT_CONTROL) {
  app.commandLine.appendSwitch('remote-debugging-port', String(CDP_PORT));
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
}
// Une fenêtre cachée derrière d'autres applis continue d'afficher et d'agir : l'agent peut travailler en arrière-plan.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

// ---------- état ----------
let win = null;
const tabs = [];
let activeId = null;
let nextTabId = 1;
let fullscreen = false;
const downloads = [];
let nextDownloadId = 1;
let notice = null;
let noticeTimer = null;
const agent = { label: '', name: '', at: 0, tabId: null };
let pushQueued = false;
// Relais humain : l'agent attend que l'utilisateur agisse lui-même dans la fenêtre (connexion, CAPTCHA, blocage…).
let handoff = null; // { id, reason, kind, agent, tabId, at, status: waiting | done | cancelled }
let nextHandoffId = 1;

const t = (k, v) => i18n.t(k, v);
const tabById = (id) => tabs.find((x) => x.id === Number(id));
const tabByWc = (wc) => tabs.find((x) => x.wc === wc || x.wc.id === (wc && wc.id));
const activeTab = () => tabById(activeId);
// Adresse d'un onglet, vide s'il a été détruit (fermeture, plantage du rendu).
const urlOf = (tab) => (!tab ? '' : tab.sleeping ? tab.realUrl : !tab.wc.isDestroyed() ? tab.wc.getURL() : '');
const webTabs = () => tabs.filter((x) => !x.internal);
const isBusy = () => watch.snapshot().running || Date.now() - agent.at < 120000 || downloads.some((d) => d.state === 'progressing') || (handoff && handoff.status === 'waiting') || youtube.uploading();

// ---------- barre d'outils ----------
function publicTab(tab) {
  const url = urlOf(tab);
  return {
    id: tab.id,
    targetId: tab.targetId,
    url: isNewTab(url) ? '' : isWatch(url) ? WATCH_ADDRESS : url,
    internal: isWatch(url) ? 'watch' : '',
    title: tab.title || '',
    favicon: tab.favicon || '',
    loading: tab.loading,
    mobile: tab.mobile,
    active: tab.id === activeId,
    sleeping: !!tab.sleeping,
    canBack: !tab.sleeping && !tab.wc.isDestroyed() && tab.wc.navigationHistory.canGoBack(),
    canForward: !tab.sleeping && !tab.wc.isDestroyed() && tab.wc.navigationHistory.canGoForward(),
  };
}

function pushState() {
  if (pushQueued) return;
  pushQueued = true;
  setImmediate(() => {
    pushQueued = false;
    if (!win || win.isDestroyed()) return;
    const tab = activeTab();
    const site = tab ? config.registrableDomain(config.hostOf(urlOf(tab))) : '';
    win.webContents.send('state', {
      tabs: tabs.map(publicTab),
      activeId,
      site,
      mobile: tab ? tab.mobile : false,
      fullscreen,
      downloads: {
        active: downloads.filter((d) => d.state === 'progressing').length,
        count: downloads.length,
      },
      agent: { label: agent.label, name: agent.name || t('agent.generic'), at: agent.at, tabId: agent.tabId },
      notice,
      mdownLink: config.get('mdownLink') === true,
      watch: { unread: watch.unreadCount() },
      handoff: handoff && handoff.status === 'waiting' ? { id: handoff.id, reason: handoff.reason, kind: handoff.kind, agent: handoff.agent || t('agent.generic') } : null,
    });
  });
}

function showNotice(text, kind = 'help', action = null) {
  notice = { text, kind, action, at: Date.now() };
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice = null; pushState(); }, action ? 15000 : 6000);
  pushState();
}

// ---------- disposition ----------
function layout() {
  const top = Math.round(TOOLBAR_H * uiZoom());
  if (!win || win.isDestroyed()) return;
  const [w, h] = win.getContentSize();
  for (const tab of tabs) {
    if (tab.id !== activeId) {
      tab.view.setVisible(false);
      continue;
    }
    tab.view.setVisible(true);
    if (fullscreen) tab.view.setBounds({ x: 0, y: 0, width: w, height: h });
    else if (tab.mobile) {
      const vw = Math.min(IPHONE.width, w);
      tab.view.setBounds({ x: Math.round((w - vw) / 2), y: top, width: vw, height: Math.max(0, h - top) });
      const size = mobileSize(tab);
      if (tab.wc.debugger.isAttached() && (size.width !== tab.lastW || size.height !== tab.lastH)) {
        tab.lastW = size.width; tab.lastH = size.height;
        tab.wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: IPHONE.scale, mobile: true, screenWidth: IPHONE.width, screenHeight: IPHONE.height }).catch(() => {});
      }
    } else tab.view.setBounds({ x: 0, y: top, width: w, height: Math.max(0, h - top) });
  }
}

// ---------- version iPhone ----------
function mobileSize(tab) {
  const b = tab.view.getBounds();
  return { width: Math.max(1, b.width || IPHONE.width), height: Math.max(1, b.height || IPHONE.height) };
}

const IPHONE_PLATFORM = "Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'iPhone', configurable: true });";

async function applyEmulation(tab) {
  const d = tab.wc.debugger;
  if (!d.isAttached()) return;
  try {
    if (tab.mobile) {
      const { width, height } = mobileSize(tab);
      await d.sendCommand('Emulation.setUserAgentOverride', { userAgent: IPHONE_UA, platform: 'iPhone' });
      await d.sendCommand('Emulation.setDeviceMetricsOverride', {
        width, height, deviceScaleFactor: IPHONE.scale, mobile: true,
        screenWidth: IPHONE.width, screenHeight: IPHONE.height,
      });
      await d.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await d.sendCommand('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
      if (!tab.platformScript) {
        tab.platformScript = (await d.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: IPHONE_PLATFORM })).identifier;
      }
    } else {
      await d.sendCommand('Emulation.setUserAgentOverride', { userAgent: CHROME_UA, platform: 'MacIntel', userAgentMetadata: DESKTOP.metadata });
      await d.sendCommand('Emulation.clearDeviceMetricsOverride');
      await d.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false });
      await d.sendCommand('Emulation.setEmitTouchEventsForMouse', { enabled: false });
      if (tab.platformScript) {
        await d.sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier: tab.platformScript });
        tab.platformScript = null;
      }
    }
  } catch { /* onglet fermé entre-temps */ }
}

async function setMobile(tab, mobile, { reload = false } = {}) {
  const changed = tab.mobile !== mobile;
  tab.mobile = mobile;
  tab.lastW = tab.lastH = 0;
  if (changed) layout();
  await applyEmulation(tab);
  if (changed && reload && !tab.wc.isDestroyed()) tab.wc.reload();
  pushState();
}

async function setMobileSite(site, enabled) {
  if (!site) return;
  config.setMobileSite(site, enabled);
  for (const tab of tabs) {
    const url = urlOf(tab);
    if (config.registrableDomain(config.hostOf(url)) === site || config.hostOf(url).endsWith('.' + site)) {
      await setMobile(tab, enabled, { reload: true });
    }
  }
  pushState();
}

// ---------- onglets ----------
function toUrl(text) {
  text = String(text || '').trim();
  if (!text) return null;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(text)) return 'http://' + text;
  if (/^(https?|file|about|data|chrome):/i.test(text)) return text;
  if (!/\s/.test(text) && /^[^\s/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text)) return 'https://' + text;
  return 'https://www.google.com/search?q=' + encodeURIComponent(text);
}

async function attachDebugger(tab) {
  try {
    tab.wc.debugger.attach('1.3');
    const { targetInfo } = await tab.wc.debugger.sendCommand('Target.getTargetInfo');
    await tab.wc.debugger.sendCommand('Page.enable');
    tab.targetId = targetInfo.targetId;
  } catch { /* outils de développement déjà ouverts sur cet onglet */ }
}

function createTab(url, { activate = true, webContents = null, internal = '', sleep = false, title = '' } = {}) {
  ensureWindow();
  const prefs = { sandbox: true, contextIsolation: true, backgroundThrottling: false, spellcheck: true };
  // Page interne Veille : préchargement dédié (canaux watch:*), qui ne s'active que sur cette page.
  if (internal === 'watch') Object.assign(prefs, { preload: path.join(UI, 'watch-preload.js'), spellcheck: false });
  const view = webContents ? new WebContentsView({ webContents }) : new WebContentsView({ webPreferences: prefs });
  const tab = { id: nextTabId++, view, wc: view.webContents, mobile: false, title: '', favicon: '', loading: false, targetId: null, internal, sleeping: false, realUrl: '', lastUsed: Date.now() };
  // L'onglet Veille est épinglé : toujours le premier, jamais fermé.
  if (internal === 'watch') tabs.unshift(tab);
  else tabs.push(tab);
  win.contentView.addChildView(view);
  const wc = tab.wc;

  // Pendant le sommeil, la page locale de remplacement ne change ni le titre, ni l'icône, ni la version iPhone.
  wc.on('page-title-updated', (_e, title) => { if (tab.sleeping) return; tab.title = title; pushState(); });
  wc.on('page-favicon-updated', (_e, icons) => { if (tab.sleeping) return; tab.favicon = icons[0] || ''; pushState(); });
  wc.on('did-start-loading', () => { if (tab.sleeping) return; tab.loading = true; pushState(); });
  wc.on('did-stop-loading', () => { tab.loading = false; pushState(); });
  wc.on('did-navigate', () => { if (tab.sleeping) return; tab.favicon = ''; pushState(); });
  wc.on('did-navigate-in-page', () => pushState());
  wc.on('before-input-event', () => { tab.lastUsed = Date.now(); });
  wc.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument || tab.sleeping) return;
    const want = config.isMobileUrl(details.url);
    if (want !== tab.mobile) setMobile(tab, want);
  });
  wc.on('enter-html-full-screen', () => { fullscreen = true; win.setFullScreen(true); layout(); pushState(); });
  wc.on('leave-html-full-screen', () => { fullscreen = false; win.setFullScreen(false); layout(); pushState(); });
  wc.on('context-menu', (_e, params) => contextMenu(tab, params));
  if (internal === 'watch') {
    // La page Veille ne quitte jamais sa page : un lien s'ouvre dans un nouvel onglet.
    wc.on('will-navigate', (e, target) => { if (!isWatch(target)) { e.preventDefault(); if (/^https?:/.test(target)) createTab(target); } });
  }
  wc.setWindowOpenHandler(({ url, disposition }) => {
    // Les fenêtres ouvertes par la page (connexion, partage…) deviennent des onglets et gardent leur lien avec elle.
    return {
      action: 'allow',
      createWindow: (options) => {
        const child = createTab(null, { activate: disposition !== 'background-tab', webContents: options.webContents });
        return child.wc;
      },
      outlivesOpener: true,
    };
  });

  // Un onglet endormi n'a pas encore de page : on ne s'y attache qu'à son réveil (sinon Page.enable attend sans fin).
  tab.ready = sleep && url ? Promise.resolve() : attachDebugger(tab).then(() => applyEmulation(tab));
  if (sleep && url) {
    // Rien n'est chargé : la page viendra quand on affichera l'onglet ou quand un agent s'en servira.
    tab.sleeping = true;
    tab.realUrl = url;
    tab.title = title || config.hostOf(url) || url;
  } else if (url !== null) wc.loadURL(url || NEWTAB).catch(() => {});
  if (activate) selectTab(tab.id);
  else layout();
  pushState();
  return tab;
}

function selectTab(id) {
  const tab = tabById(id);
  if (!tab) return;
  activeId = tab.id;
  tab.lastUsed = Date.now();
  if (tab.sleeping && win && !win.isDestroyed() && win.isVisible()) wakeTab(tab);
  layout();
  pushState();
}

/** Endort un onglet : sa page quitte la mémoire, son adresse, son titre et son historique restent. */
function sleepTab(tab) {
  if (!tab || tab.sleeping || tab.internal || tab.wc.isDestroyed()) return;
  const url = tab.wc.getURL();
  if (!/^https?:/i.test(url)) return;
  tab.sleeping = true;
  tab.realUrl = url;
  tab.loading = false;
  tab.wc.loadURL(SLEEP_BASE).catch(() => {});
  pushState();
}

/** Réveille un onglet endormi ; la promesse se résout quand sa page a fini de charger (15 s au plus). */
function wakeTab(tab) {
  if (!tab || !tab.sleeping || tab.wc.isDestroyed()) return Promise.resolve();
  const wc = tab.wc;
  const h = wc.navigationHistory;
  tab.sleeping = false;
  tab.lastUsed = Date.now();
  const loaded = new Promise((resolve) => {
    const end = () => { clearTimeout(timer); wc.off('did-stop-loading', end); resolve(); };
    const timer = setTimeout(end, 15000);
    wc.on('did-stop-loading', end);
  });
  if (isSleepPage(wc.getURL()) && h.canGoBack()) {
    // Retour à la page d'avant le sommeil, puis la page de remplacement sort de l'historique.
    const sleepIndex = h.getActiveIndex();
    wc.once('did-navigate', () => { try { h.removeEntryAtIndex(sleepIndex); } catch { /* entrée déjà partie */ } pushState(); });
    h.goBack();
  } else {
    wc.loadURL(tab.realUrl).catch(() => {});
    if (!tab.targetId) {
      // Premier réveil d'un onglet rouvert endormi : attache maintenant que la page existe, puis version iPhone si besoin.
      tab.ready = attachDebugger(tab).then(() => applyEmulation(tab)).then(() => {
        if (tab.mobile && !tab.wc.isDestroyed()) tab.wc.reload(); // version iPhone appliquée après le début du chargement
      });
    }
  }
  pushState();
  return Promise.all([loaded, tab.ready]).then(() => {});
}

/** Toutes les 5 minutes : endort les onglets inutilisés depuis SLEEP_AFTER (jamais l'onglet affiché ni un onglet occupé). */
function sleepIdleTabs() {
  const now = Date.now();
  const visible = win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  for (const tab of tabs) {
    if (tab.sleeping || tab.internal || tab.wc.isDestroyed()) continue;
    if (visible && tab.id === activeId) { tab.lastUsed = now; continue; }
    if (now - tab.lastUsed < SLEEP_AFTER || tab.loading || tab.wc.isCurrentlyAudible()) continue;
    if (agent.tabId === tab.id && now - agent.at < SLEEP_AFTER) continue;
    if (handoff && handoff.status === 'waiting' && handoff.tabId === tab.id) continue;
    if (downloads.some((d) => d.state === 'progressing')) continue;
    sleepTab(tab);
  }
}

function closeTab(id) {
  const i = tabs.findIndex((x) => x.id === Number(id));
  if (i < 0 || tabs[i].internal === 'watch') return; // onglet Veille : jamais fermé
  const [tab] = tabs.splice(i, 1);
  if (win && !win.isDestroyed()) win.contentView.removeChildView(tab.view);
  if (!tab.wc.isDestroyed()) tab.wc.close();
  if (activeId === tab.id) activeId = tabs.length ? tabs[Math.min(i, tabs.length - 1)].id : null;
  if (!tabs.some((x) => !x.internal) && win && !win.isDestroyed()) createTab(''); // toujours un onglet web
  layout();
  pushState();
}

function cycleTab(dir) {
  if (tabs.length < 2) return;
  const i = tabs.findIndex((x) => x.id === activeId);
  selectTab(tabs[(i + dir + tabs.length) % tabs.length].id);
}

function contextMenu(tab, p) {
  const items = [];
  if (p.linkURL) {
    items.push({ label: t('ctx.openLinkInTab'), click: () => createTab(p.linkURL, { activate: false }) });
    items.push({ label: t('ctx.copyLink'), click: () => clipboard.writeText(p.linkURL) });
    items.push({ type: 'separator' });
  }
  if (p.mediaType === 'image') {
    items.push({ label: t('ctx.copyImage'), click: () => tab.wc.copyImageAt(p.x, p.y) });
    items.push({ type: 'separator' });
  }
  if (p.isEditable) {
    items.push({ label: t('ctx.cut'), role: 'cut', enabled: p.editFlags.canCut });
    items.push({ label: t('ctx.copy'), role: 'copy', enabled: p.editFlags.canCopy });
    items.push({ label: t('ctx.paste'), role: 'paste', enabled: p.editFlags.canPaste });
    items.push({ label: t('ctx.selectAll'), role: 'selectAll' });
    items.push({ type: 'separator' });
  } else if (p.selectionText) {
    items.push({ label: t('ctx.copy'), role: 'copy' });
    items.push({ type: 'separator' });
  }
  const h = tab.wc.navigationHistory;
  items.push({ label: t('ctx.back'), enabled: h.canGoBack(), click: () => h.goBack() });
  items.push({ label: t('ctx.forward'), enabled: h.canGoForward(), click: () => h.goForward() });
  items.push({ label: t('ctx.reload'), click: () => tab.wc.reload() });
  items.push({ type: 'separator' });
  items.push({ label: t('ctx.inspect'), click: () => tab.wc.inspectElement(p.x, p.y) });
  Menu.buildFromTemplate(items).popup({ window: win });
}

// ---------- fenêtre principale ----------
let shownOnce = false; // la fenêtre a déjà été affichée une fois depuis le lancement
// quiet : fenêtre recréée pour un agent (ou appli lancée par lui) : elle reste cachée, l'agent travaille sans
// rien faire passer devant le travail de l'utilisateur ; elle s'ouvre d'un clic sur l'icône (barre de menus ou Dock).
function ensureWindow({ quiet = false } = {}) {
  if (win && !win.isDestroyed()) return win;
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const saved = config.get('windowSize') || { width: 1360, height: 900 };
  const width = Math.min(saved.width, area.width);
  const height = Math.min(saved.height, area.height);
  win = new BrowserWindow({
    width, height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    minWidth: 760, minHeight: 480,
    show: false,
    title: 'wCLAUDE',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 13 },
    backgroundColor: '#131316',
    webPreferences: { preload: path.join(UI, 'preload.js'), sandbox: true, contextIsolation: true },
  });
  win.loadFile(path.join(UI, 'toolbar.html'));
  const hidden = quiet || (BACKGROUND && !shownOnce);
  win.once('ready-to-show', () => { if (!hidden) win.show(); });
  win.once('show', () => { shownOnce = true; });
  win.on('show', () => { const tab = activeTab(); if (tab) { tab.lastUsed = Date.now(); wakeTab(tab); } });
  win.on('restore', () => { const tab = activeTab(); if (tab) wakeTab(tab); });
  let sizeTimer;
  win.on('resize', () => {
    layout();
    clearTimeout(sizeTimer);
    sizeTimer = setTimeout(() => {
      if (win && !win.isDestroyed() && !win.isFullScreen()) {
        const [w, h] = win.getSize();
        config.set('windowSize', { width: w, height: h });
      }
    }, 500);
  });
  win.on('close', () => saveTabs());
  win.on('closed', () => {
    for (const tab of tabs.splice(0)) if (!tab.wc.isDestroyed()) tab.wc.close();
    activeId = null;
    win = null;
  });
  return win;
}

function saveTabs() {
  const saved = tabs.map((x) => ({ url: urlOf(x), title: x.title || '' })).filter((x) => x.url && !isNewTab(x.url) && /^https?:/.test(x.url));
  config.set('lastTabs', saved);
}

/** Onglets de la dernière session, rouverts endormis : aucune page n'est chargée avant d'être affichée ou utilisée. */
function openStartTabs() {
  if (!tabs.some((x) => x.internal === 'watch')) createTab(WATCH_URL, { internal: 'watch', activate: false, sleep: true });
  const saved = (config.get('lastTabs') || []).map((x) => (typeof x === 'string' ? { url: x, title: '' } : x)).filter((x) => x && x.url);
  if (saved.length) saved.forEach((x, i) => createTab(x.url, { activate: i === 0, sleep: true, title: x.title }));
  else createTab('');
}

/** Amène la fenêtre principale devant (la recrée si elle a été fermée, la rouvre si elle est masquée ou réduite). */
function showWindow() {
  if (!win || win.isDestroyed()) { ensureWindow(); openStartTabs(); }
  if (win.isMinimized()) win.restore();
  win.show();
  app.focus({ steal: true });
}

/** Menu de l'icône de la barre de menus (clic droit). */
function trayMenu() {
  const shown = win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  const front = (fn) => () => { app.focus({ steal: true }); fn(); };
  return [
    ...watchMenu(),
    shown
      ? { label: t('tray.hide'), click: () => win.hide() }
      : { label: t('tray.show'), click: () => showWindow() },
    { label: t('menu.newTab'), click: () => { showWindow(); createTab(''); focusAddress(); } },
    { type: 'separator' },
    {
      label: t('settings.icon'),
      submenu: presence.MODES.map((mode) => ({
        label: t(`settings.icon.${mode}`), type: 'radio', checked: presence.normalize(config.get('iconMode')) === mode,
        click: () => { config.set('iconMode', presence.apply(mode)); if (mode === 'dock') showWindow(); },
      })),
    },
    { label: t('menu.settings'), click: front(() => openPanel('settings', 980)) },
    { label: t('menu.checkUpdates'), click: front(() => openPanel('update', 480, { manual: '1' })) },
    { label: t('menu.about'), click: front(() => openPanel('about', 356)) },
    { type: 'separator' },
    { label: t('menu.quit'), click: () => app.quit() },
  ];
}

// ---------- Veille ----------
const hhmm = (ms) => (ms ? new Intl.DateTimeFormat(i18n.lang, { hour: '2-digit', minute: '2-digit' }).format(new Date(ms)) : '–');

/** Ouvre l'onglet Veille (le sélectionne s'il existe), en affichant la fenêtre si demandé. */
function openWatch({ show = false } = {}) {
  if (show) showWindow();
  else ensureWindow();
  const tab = tabs.find((x) => !x.wc.isDestroyed() && isWatch(urlOf(x)));
  if (tab) selectTab(tab.id);
  else createTab(WATCH_URL, { internal: 'watch' });
}

function itemDetail(it) {
  if (it.kind === 'version') return it.to || it.title;
  if (it.kind === 'entry') return t('watch.item.entry');
  return t('watch.item.changed');
}

function watchMenu() {
  const items = watch.unreadItems();
  const out = [];
  if (items.length) {
    out.push({ label: t(items.length <= 1 ? 'watch.menu.countOne' : 'watch.menu.count', { count: items.length }), enabled: false });
    // Une ligne par source (la plus récente d'abord) : son compte, ou le titre s'il n'y en a qu'une.
    const bySource = new Map();
    for (const it of [...items].reverse()) bySource.set(it.sourceId, [...(bySource.get(it.sourceId) || []), it]);
    const short = (x) => (x.length > 40 ? `${x.slice(0, 39).trimEnd()}…` : x);
    for (const [id, list] of [...bySource].slice(0, 6)) {
      const s = watch.sourceById(id);
      const what = list.length > 1 ? t('watch.menu.count', { count: list.length }) : (list[0].kind === 'entry' && list[0].title) || itemDetail(list[0]);
      out.push({ label: `${short(s ? s.name : '?')} · ${short(what)}`, click: () => openWatch({ show: true }) });
    }
    out.push({ type: 'separator' });
  }
  const snap = watch.snapshot();
  out.push({ label: t('watch.menu.open'), click: () => openWatch({ show: true }) });
  if (snap.sources.length) out.push({ label: t('watch.menu.check', { time: hhmm(snap.lastPass) }), enabled: !snap.running, click: () => watch.checkNow() });
  out.push({ type: 'separator' });
  return out;
}

/** Une notification groupée et silencieuse par passage ; clic = onglet Veille. */
function notifyWatch(fresh) {
  if (config.get('watchNotify') === false) return;
  const names = [...new Set(fresh.map((it) => (watch.sourceById(it.sourceId) || {}).name).filter(Boolean))];
  try {
    const n = new Notification({ title: 'wCLAUDE', body: `${t(fresh.length === 1 ? 'watch.notifyOne' : 'watch.notify', { count: fresh.length })}\n${names.slice(0, 4).join(', ')}`, silent: true });
    n.on('click', () => openWatch({ show: true }));
    n.show();
  } catch { /* notifications refusées */ }
}

function watchChanged() {
  presence.setBadge(watch.unreadCount() > 0);
  pushState();
  for (const tab of tabs) if (!tab.wc.isDestroyed() && isWatch(urlOf(tab))) tab.wc.send('watch:changed');
}
watch.onChange(watchChanged);
reports.onChange(watchChanged);

/** Les canaux watch:* ne répondent qu'à la page interne Veille. */
function watchHandle(channel, fn) {
  ipcMain.handle(channel, async (e, payload) => {
    if (!isWatch(e.senderFrame && e.senderFrame.url)) throw new Error('forbidden');
    return fn(payload || {});
  });
}
const safe = (fn) => async (p) => { try { return await fn(p); } catch (err) { return { error: String(err.message || err) }; } };
watchHandle('watch:get', () => watch.snapshot());
watchHandle('watch:pending', () => { const p = pendingSource; pendingSource = null; return p; });
watchHandle('watch:test', safe((p) => watch.test(p)));
watchHandle('watch:add', safe((p) => watch.add(p)));
watchHandle('watch:remove', (p) => watch.remove(p.id));
watchHandle('watch:enable', (p) => watch.setEnabled(p.id, p.enabled));
watchHandle('watch:read', (p) => watch.markRead(p.ids));
watchHandle('watch:readSource', (p) => watch.markSourceRead(p.id));
watchHandle('watch:check', safe((p) => watch.checkNow(p.id)));
watchHandle('watch:reports', () => reports.snapshot());
watchHandle('watch:answer', safe((p) => reports.answer(p.id, p.decision, p.answer)));
watchHandle('watch:submit', safe((p) => reports.submit(p.id)));
watchHandle('watch:requestReport', () => reports.request());
watchHandle('watch:open', (p) => { if (/^https?:/.test(String(p.url || ''))) createTab(p.url); return true; });

// ---------- affichage de l'interface (police, taille du texte, taille générale ; jamais les sites) ----------
const TEXT_SIZES = [100, 115, 130, 150];
const UI_SIZES = [90, 100, 115, 130];
const uiZoom = () => (UI_SIZES.includes(config.get('uiSize')) ? config.get('uiSize') : 100) / 100;
const textScale = () => (TEXT_SIZES.includes(config.get('textSize')) ? config.get('textSize') : 100) / 100;
const UI_URL = require('url').pathToFileURL(UI).href + '/';

function applyLook(wc) {
  if (wc.isDestroyed() || !wc.getURL().startsWith(UI_URL)) return;
  wc.setZoomFactor(uiZoom());
  wc.executeJavaScript(`{ const r = document.documentElement;
    r.style.setProperty('--ts', ${textScale()}); r.style.setProperty('--ui', ${uiZoom()});
    r.classList.toggle('legible', ${config.get('legibleFont') === true}); }`).catch(() => {});
}
app.on('web-contents-created', (_e, wc) => wc.on('did-finish-load', () => applyLook(wc)));

// ---------- fenêtres secondaires (À propos, Réglages, mise à jour, Trousseau) ----------
const panels = {};
function openPanel(name, width, query = {}) {
  if (panels[name] && !panels[name].isDestroyed()) {
    panels[name].show();
    return panels[name];
  }
  const titles = { about: 'about.title', settings: 'settings.title', update: 'upd.title', kcadd: 'kcadd.title' };
  const p = new BrowserWindow({
    width, height: 200, show: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    title: t(titles[name]),
    backgroundColor: '#131316',
    ...(name === 'settings' ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: Math.round(26 * uiZoom()) - 7 } } : {}),
    webPreferences: { preload: path.join(UI, 'preload.js'), sandbox: true, contextIsolation: true },
  });
  p.__width = width;
  p.setMenuBarVisibility(false);
  p.loadFile(path.join(UI, name + '.html'), { query });
  panels[name] = p;
  p.on('closed', () => { delete panels[name]; });
  return p;
}

function centerOnApp(p, w, h) {
  const ref = win && !win.isDestroyed() && win.isVisible() ? win.getBounds() : screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  p.setBounds({ x: Math.round(ref.x + (ref.width - w) / 2), y: Math.round(ref.y + (ref.height - h) / 2), width: w, height: h });
}

ipcMain.on('panel:ready', (e, height) => {
  const p = BrowserWindow.fromWebContents(e.sender);
  if (!p || p === win) return;
  const area = screen.getDisplayMatching(p.getBounds()).workArea;
  const w = Math.min(area.width, Math.round(p.__width * uiZoom()));
  p.setContentSize(w, Math.min(area.height - 28, Math.ceil(height * uiZoom())));
  const [ow, oh] = p.getSize();
  centerOnApp(p, ow, oh);
  if (!p.isVisible()) p.show();
});
ipcMain.on('panel:close', (e) => {
  const p = BrowserWindow.fromWebContents(e.sender);
  if (p && p !== win) p.close();
});

// ---------- menus ----------
function buildMenu() {
  const tabAction = (fn) => () => { const tab = activeTab(); if (tab) fn(tab); };
  const template = [
    {
      label: 'wCLAUDE',
      submenu: [
        { label: t('menu.about'), click: () => openPanel('about', 356) },
        { label: t('menu.checkUpdates'), click: () => openPanel('update', 480, { manual: '1' }) },
        { type: 'separator' },
        { label: t('menu.settings'), accelerator: 'CmdOrCtrl+,', click: () => openPanel('settings', 980) },
        { type: 'separator' },
        { label: t('menu.services'), role: 'services' },
        { type: 'separator' },
        { label: t('menu.hide'), role: 'hide' },
        { label: t('menu.hideOthers'), role: 'hideOthers' },
        { label: t('menu.showAll'), role: 'unhide' },
        { type: 'separator' },
        { label: t('menu.quit'), role: 'quit' },
      ],
    },
    {
      label: t('menu.file'),
      submenu: [
        { label: t('menu.newTab'), accelerator: 'CmdOrCtrl+T', click: () => { createTab(''); focusAddress(); } },
        { label: t('menu.closeTab'), accelerator: 'CmdOrCtrl+W', click: () => { if (activeId) closeTab(activeId); } },
        { label: t('menu.openLocation'), accelerator: 'CmdOrCtrl+L', click: () => focusAddress() },
        { type: 'separator' },
        { label: t('menu.addKeychain'), click: () => openKeychainAdd() },
        ...browserImport.available().map((b) => ({ label: t('import.menu', { browser: b.name }), click: () => importFromBrowser(b) })),
      ],
    },
    {
      label: t('menu.edit'),
      submenu: [
        { label: t('menu.undo'), role: 'undo' },
        { label: t('menu.redo'), role: 'redo' },
        { type: 'separator' },
        { label: t('menu.cut'), role: 'cut' },
        { label: t('menu.copy'), role: 'copy' },
        { label: t('menu.paste'), role: 'paste' },
        { label: t('menu.selectAll'), role: 'selectAll' },
      ],
    },
    {
      label: t('menu.view'),
      submenu: [
        { label: t('menu.reload'), accelerator: 'CmdOrCtrl+R', click: tabAction((tab) => tab.wc.reload()) },
        { label: t('nav.back'), accelerator: 'CmdOrCtrl+[', click: tabAction((tab) => tab.wc.navigationHistory.goBack()) },
        { label: t('nav.forward'), accelerator: 'CmdOrCtrl+]', click: tabAction((tab) => tab.wc.navigationHistory.goForward()) },
        { type: 'separator' },
        { label: t('menu.toggleMobile'), accelerator: 'CmdOrCtrl+Shift+M', click: () => toggleMobileForActive() },
        { label: t('menu.openDownloads'), accelerator: 'CmdOrCtrl+Shift+J', click: () => openDownloadsFolder() },
        { type: 'separator' },
        { label: t('menu.devtools'), accelerator: 'Alt+CmdOrCtrl+I', click: tabAction((tab) => tab.wc.toggleDevTools()) },
      ],
    },
    {
      label: t('menu.window'),
      submenu: [
        { label: t('menu.minimize'), role: 'minimize' },
        { label: t('menu.zoom'), role: 'zoom' },
        { type: 'separator' },
        { label: t('menu.nextTab'), accelerator: 'Ctrl+Tab', click: () => cycleTab(1) },
        { label: t('menu.prevTab'), accelerator: 'Ctrl+Shift+Tab', click: () => cycleTab(-1) },
        { type: 'separator' },
        { label: t('menu.front'), role: 'front' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function focusAddress() {
  if (!win || win.isDestroyed()) return;
  win.webContents.focus();
  win.webContents.send('focus-address');
}

function openDownloadsFolder() {
  fs.mkdirSync(config.DOWNLOADS_DIR, { recursive: true });
  shell.openPath(config.DOWNLOADS_DIR);
}

function toggleMobileForActive() {
  const tab = activeTab();
  const site = tab ? config.registrableDomain(config.hostOf(urlOf(tab))) : '';
  if (!site) return showNotice(t('mobile.noSite'), 'help');
  setMobileSite(site, !tab.mobile);
}

function openKeychainAdd() {
  const tab = activeTab();
  const site = tab ? config.registrableDomain(config.hostOf(urlOf(tab))) : '';
  openPanel('kcadd', 480, { site });
}

// ---------- import de session depuis un autre navigateur ----------
// Google refuse la connexion dans wCLAUDE : l'utilisateur se connecte dans son navigateur habituel, puis
// recopie ici sa session Google et celle du site ouvert (cookies, clé lue au Trousseau avec son accord).
let importing = false;
async function importFromBrowser(browser) {
  if (importing) return;
  importing = true;
  const tab = activeTab();
  const url = tab ? urlOf(tab) : '';
  const siteDomain = /^https?:/i.test(url) ? config.registrableDomain(config.hostOf(url)) : '';
  let res;
  try {
    res = await browserImport.importSession({
      browser, siteDomain, ses: session.defaultSession,
      getSecret: async (service, account) => {
        try { const value = await keychain.secretGet(service, account); return { found: !!value, value }; } catch { return { error: 'denied' }; }
      },
    });
  } catch { res = { error: 'read' }; }
  importing = false;
  const ok = !res.error && res.imported > 0;
  const detail = res.error ? t('import.error.' + res.error, { browser: browser.name })
    : ok ? t('import.done', { count: res.imported, browser: browser.name, site: siteDomain || 'google.com' })
      : t('import.none', { browser: browser.name });
  if (ok && tab && !tab.wc.isDestroyed() && /^https?:/i.test(url)) tab.wc.reload();
  const opts = { type: ok ? 'info' : 'warning', message: t('import.title'), detail, buttons: res.error === 'perm' ? [t('import.openSettings'), 'OK'] : ['OK'] };
  const box = win && !win.isDestroyed() && win.isVisible() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
  box.then((r) => { if (res.error === 'perm' && r.response === 0) shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles'); });
}

// ---------- Trousseau ----------
const KEYCHAIN_NOTICES = {
  filled: ['keychain.filled', 'tip'],
  account_only: ['keychain.accountOnly', 'help'],
  denied: ['keychain.denied', 'warning'],
  no_field: ['keychain.noField', 'warning'],
  no_site: ['mobile.noSite', 'help'],
  error: ['keychain.error', 'danger'],
};

async function keychainFill(tab, account, { fromUser = false } = {}) {
  const res = await keychain.fill(tab.wc, account);
  if (fromUser && res.status === 'choose') {
    const items = res.accounts.map((a) => ({ label: a, click: () => keychainFill(tab, a, { fromUser: true }) }));
    Menu.buildFromTemplate([{ label: t('keychain.chooseAccount'), enabled: false }, ...items]).popup({ window: win });
    return res;
  }
  if (res.status === 'no_item') {
    showNotice(t('keychain.none', { site: res.site }), 'help', { id: 'kcadd', label: t('keychain.addEntry') });
  } else if (KEYCHAIN_NOTICES[res.status]) {
    const [key, kind] = KEYCHAIN_NOTICES[res.status];
    showNotice(t(key, { account: res.account || '', site: res.site || '' }), kind);
  }
  return res;
}

// ---------- téléchargements ----------
function uniqueName(dir, name) {
  name = (name || 'download').replace(/[/:]/g, '_');
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = name;
  for (let n = 2; fs.existsSync(path.join(dir, candidate)); n++) candidate = `${base} (${n})${ext}`;
  return candidate;
}

function setupDownloads(ses) {
  ses.on('will-download', (_e, item, wc) => {
    fs.mkdirSync(config.DOWNLOADS_DIR, { recursive: true });
    const name = uniqueName(config.DOWNLOADS_DIR, item.getFilename());
    const file = path.join(config.DOWNLOADS_DIR, name);
    item.setSavePath(file);
    const tab = tabByWc(wc);
    const d = {
      id: nextDownloadId++, name, path: file, url: item.getURL(), state: 'progressing',
      received: 0, total: item.getTotalBytes(), startedAt: Date.now(), endedAt: null, tabId: tab ? tab.id : null,
    };
    downloads.unshift(d);
    item.on('updated', (_ev, st) => {
      d.received = item.getReceivedBytes();
      d.total = item.getTotalBytes();
      d.state = st === 'interrupted' ? 'interrupted' : 'progressing';
      pushState();
    });
    item.once('done', (_ev, st) => {
      d.state = st; // completed | cancelled | interrupted
      d.received = item.getReceivedBytes();
      d.endedAt = Date.now();
      if (st === 'completed') showNotice(t('downloads.finished', { name }), 'tip');
      pushState();
    });
    pushState();
  });
}

function downloadsMenu() {
  const items = downloads.slice(0, 12).map((d) => {
    const pct = d.total ? Math.floor((d.received / d.total) * 100) : 0;
    const status = d.state === 'completed' ? t('downloads.done')
      : d.state === 'progressing' ? t('downloads.progress', { percent: pct })
      : d.state === 'cancelled' ? t('downloads.cancelled') : t('downloads.failed');
    return { label: `${d.name} — ${status}`, click: () => (d.state === 'completed' ? shell.showItemInFolder(d.path) : null) };
  });
  if (!items.length) items.push({ label: t('downloads.empty'), enabled: false });
  items.push({ type: 'separator' }, { label: t('downloads.openFolder'), click: openDownloadsFolder });
  Menu.buildFromTemplate(items).popup({ window: win });
}

// ---------- session : identité, version iPhone, autorisations ----------
function acceptLanguages() {
  // Même liste que navigator.languages (langue de l'appli puis langues du système), comme Chrome.
  const out = [];
  for (const l of [app.getLocale(), ...app.getPreferredSystemLanguages()]) if (l && !out.includes(l)) out.push(l);
  return out.length ? out.join(',') : 'en-US,en';
}

function setupSession(ses) {
  ses.setUserAgent(CHROME_UA, acceptLanguages());
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const tab = tabs.find((x) => x.wc.id === details.webContentsId);
    let mobile = tab ? tab.mobile : false;
    if (details.resourceType === 'mainFrame') mobile = config.isMobileUrl(details.url);
    const headers = details.requestHeaders;
    if (mobile) {
      headers['User-Agent'] = IPHONE_UA;
      for (const k of Object.keys(headers)) if (/^sec-ch-ua/i.test(k)) delete headers[k];
    } else if (/^https:/i.test(details.url) && !Object.keys(headers).some((k) => /^sec-ch-ua$/i.test(k))) {
      // Requêtes hors onglet (Veille, service workers) : mêmes Client Hints que Chrome.
      Object.assign(headers, DESKTOP.headers);
    }
    cb({ requestHeaders: headers });
  });
  const allowed = new Set(['clipboard-sanitized-write', 'fullscreen', 'notifications', 'pointerLock']);
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)));
  setupDownloads(ses);
}

// ---------- IPC de la barre d'outils et des fenêtres ----------
ipcMain.on('i18n', (e) => { e.returnValue = { lang: i18n.lang, strings: i18n.strings }; });
ipcMain.on('nav', (_e, { action, url }) => {
  const tab = activeTab();
  if (!tab) return;
  const h = tab.wc.navigationHistory;
  if (action === 'go') {
    if (isWatchAddress(url)) return openWatch();
    const target = toUrl(url);
    if (target) tab.wc.loadURL(target).catch(() => {});
    tab.wc.focus();
  } else if (action === 'back') h.goBack();
  else if (action === 'forward') h.goForward();
  else if (action === 'reload') tab.wc.reload();
  else if (action === 'stop') tab.wc.stop();
});
ipcMain.on('tab:new', () => { createTab(''); focusAddress(); });
ipcMain.on('watch:open', () => openWatch());
// « Surveiller » : la page de l'onglet actif, gardée jusqu'à ce que la Veille la prenne.
let pendingSource = null;
ipcMain.on('watch:addPage', () => {
  const tab = activeTab();
  const url = tab ? urlOf(tab) : '';
  if (!/^https?:/.test(url)) return;
  pendingSource = { url, name: tab.wc.getTitle() };
  openWatch();
  wakeTab(activeTab());
  watchChanged();
});
ipcMain.on('tab:select', (_e, id) => selectTab(id));
ipcMain.on('tab:close', (_e, id) => closeTab(id));
ipcMain.on('mobile:toggle', () => toggleMobileForActive());
async function sendToMdown(tab, { mode = 'video', quality, useSession = true } = {}) {
  if (config.get('mdownLink') !== true) { showNotice(t('mdown.disabled'), 'help'); return { ok: false, error: 'disabled' }; }
  const url = tab ? urlOf(tab) : '';
  if (!/^https?:/i.test(url || '')) { showNotice(t('mdown.noPage'), 'help'); return { error: 'no_page' }; }
  const r = await mdown.send({ url, mode, quality, ses: session.defaultSession, baseDomain: config.registrableDomain(config.hostOf(url)), useSession });
  if (r.ok) showNotice(t('mdown.sent'), 'help');
  else showNotice(t(r.error === 'not_installed' ? 'mdown.missing' : 'mdown.off'), 'help');
  return r;
}
ipcMain.on('mdown:send', () => { const tab = activeTab(); if (tab) sendToMdown(tab); });
ipcMain.on('keychain:fill', () => { const tab = activeTab(); if (tab) keychainFill(tab, null, { fromUser: true }); });
ipcMain.on('downloads:menu', () => downloadsMenu());
ipcMain.on('downloads:open', () => openDownloadsFolder());
ipcMain.on('notice:action', (_e, id) => {
  notice = null;
  pushState();
  if (id === 'kcadd') openKeychainAdd();
  if (id === 'update') openPanel('update', 480);
});
ipcMain.on('state:request', () => pushState());
ipcMain.on('toolbar:height', (_e, h) => {
  const v = Math.max(92, Math.min(400, Math.round(Number(h) || 92)));
  if (v !== TOOLBAR_H) { TOOLBAR_H = v; layout(); }
});
ipcMain.on('handoff:answer', (_e, { id, done }) => answerHandoff(id, done ? 'done' : 'cancelled'));

function startHandoff({ reason, kind, agentName, tabId }) {
  if (handoff && handoff.status === 'waiting') handoff.status = 'cancelled';
  handoff = { id: nextHandoffId++, reason: String(reason || '').slice(0, 300), kind: kind || 'other', agent: agentName || '', tabId: tabId || null, at: Date.now(), status: 'waiting' };
  if (tabId && tabById(tabId)) selectTab(tabId);
  ensureWindow();
  // Prévenir sans voler le focus : notification du système et rebond discret dans le Dock.
  try {
    const n = new Notification({ title: 'wCLAUDE', body: t('handoff.notify', { agent: handoff.agent || t('agent.generic'), reason: handoff.reason || t('handoff.kind.' + handoff.kind) }) });
    n.on('click', () => showWindow());
    n.show();
  } catch { /* notifications refusées */ }
  if (app.dock) app.dock.bounce('informational');
  pushState();
  return handoff;
}

function answerHandoff(id, status) {
  if (!handoff || handoff.id !== Number(id) || handoff.status !== 'waiting') return false;
  handoff.status = status;
  pushState();
  return true;
}

ipcMain.handle('about:support', () => shell.openExternal('https://github.com/sponsors/starbudweiser'));
ipcMain.handle('about:info', () => {
  let build = '';
  try {
    const plist = fs.readFileSync(path.join(process.resourcesPath, '..', 'Info.plist'), 'utf8');
    build = (plist.match(/<key>CFBundleVersion<\/key>\s*<string>([^<]*)<\/string>/) || [])[1] || '';
  } catch { /* lancement depuis les sources */ }
  return { version: app.getVersion(), build: build || 'dev' };
});
ipcMain.handle('settings:get', async () => ({
  mdownLink: config.get('mdownLink') === true,
  mdownInstalled: await mdown.isInstalled(),
  mobileSites: config.get('mobileSites'),
  autoInstall: !!config.get('autoInstall'),
  agentControl: config.get('agentControl') !== false,
  legibleFont: config.get('legibleFont') === true,
  textSize: Math.round(textScale() * 100),
  uiSize: Math.round(uiZoom() * 100),
  agentActive: AGENT_CONTROL,
  cdpPort: CDP_PORT,
  downloadsDir: config.DOWNLOADS_DIR,
  lastAgent: config.get('lastAgent') || '',
  update: updater.publicState(),
  iconMode: presence.normalize(config.get('iconMode')),
  autoStart: app.isPackaged && autostart.isEnabled(process.execPath),
  autoStartAvailable: app.isPackaged,
  watchNotify: config.get('watchNotify') !== false,
  watchFile: watch.FILE,
}));
ipcMain.handle('settings:set', (_e, { key, value }) => {
  if (['autoInstall', 'agentControl', 'watchNotify', 'mdownLink', 'legibleFont'].includes(key)) config.set(key, !!value);
  if ((key === 'textSize' && TEXT_SIZES.includes(value)) || (key === 'uiSize' && UI_SIZES.includes(value))) config.set(key, value);
  if (['legibleFont', 'textSize', 'uiSize'].includes(key)) {
    webContents.getAllWebContents().forEach(applyLook);
    layout();
  }
  if (key === 'mdownLink') pushState();
  if (key === 'iconMode' && presence.MODES.includes(value)) config.set('iconMode', presence.apply(value));
  if (key === 'autoStart' && app.isPackaged) return autostart.setEnabled(process.execPath, !!value);
  return true;
});
ipcMain.handle('settings:openWatch', () => { openWatch({ show: true }); return true; });
ipcMain.handle('settings:removeMobile', (_e, site) => setMobileSite(site, false));
ipcMain.handle('settings:copyConfig', () => {
  clipboard.writeText(JSON.stringify({ mcpServers: { wclaude: { command: mcpLauncher(), args: [] } } }, null, 2));
  return true;
});
ipcMain.handle('update:state', () => updater.publicState());
ipcMain.handle('update:check', () => updater.check({ lang: i18n.lang }).then(() => updater.publicState()));
ipcMain.handle('update:install', async () => {
  if (isBusy()) return { error: 'busy' };
  try {
    await updater.prepare();
    if (updater.installOnExit(true)) setTimeout(() => app.quit(), 200);
    return { ok: true };
  } catch (e) {
    return { error: String(e.message || e).startsWith('verify') ? 'verify' : 'network' };
  }
});
// ---------- YouTube (API officielle) ----------
const ytPage = (ok) => `<!doctype html><html lang="${i18n.lang}"><head><meta charset="utf-8"><title>wCLAUDE</title>
<style>html,body{margin:0;height:100%;background:#131316;color:#e4dccb;font:15px/22px -apple-system,BlinkMacSystemFont,sans-serif}
body{display:grid;place-items:center}div{max-width:520px;padding:24px;text-align:center}b{color:#f3ead8;font-size:20px;display:block;margin-bottom:12px}
span{color:#d97757}</style></head><body><div><b><span>w</span>CLAUDE</b>${ok ? t('yt.pageOk') : t('yt.pageFail')}</div></body></html>`;

async function youtubeConnect() {
  return youtube.connect({ openExternal: (url) => shell.openExternal(url), page: ytPage });
}

function watchUpload(job) {
  const timer = setInterval(() => {
    const j = youtube.uploadStatus(job.id);
    if (!j || j.state === 'uploading' || j.state === 'starting') return;
    clearInterval(timer);
    if (j.state === 'done') showNotice(t('yt.uploaded', { name: j.name }), 'tip');
    else showNotice(t('yt.uploadFailed', { name: j.name }), 'danger');
  }, 2000);
}

ipcMain.handle('yt:status', () => youtube.status().catch(() => ({ clientConfigured: false, connected: false })));
ipcMain.handle('yt:import', async (e) => {
  const parent = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(parent, { properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (r.canceled || !r.filePaths[0]) return { cancelled: true };
  try { return await youtube.importClient(r.filePaths[0]); } catch { return { error: 'client_file' }; }
});
ipcMain.handle('yt:saveClient', async (_e, { clientId, clientSecret }) => {
  try { return await youtube.saveClient(clientId, clientSecret); } catch { return { error: 'client_values' }; }
});
ipcMain.handle('yt:connect', async () => { try { return await youtubeConnect(); } catch (err) { return { error: String(err.message || err) }; } });
ipcMain.handle('yt:disconnect', () => youtube.disconnect());

ipcMain.handle('kc:add', async (_e, { site, account, password }) => {
  const res = await keychain.addEntry(site, account, password);
  if (res.saved) showNotice(t('kcadd.saved', { site: res.site }), 'tip');
  return res;
});

function mcpLauncher() {
  return path.join(__dirname, 'bin', 'wclaude-mcp');
}

updater.onChange((s) => {
  if (s.status === 'ready' && config.get('autoInstall')) showNotice(t('upd.ready', { version: s.latest }), 'tip');
  for (const p of Object.values(panels)) if (!p.isDestroyed()) p.webContents.send('update:state', updater.publicState());
});

// ---------- interface de pilotage pour le serveur MCP ----------
async function waitTarget(tab) {
  await tab.ready;
  return publicTab(tab);
}

const routes = {
  'GET /state': () => ({
    version: app.getVersion(),
    tabs: webTabs().map(publicTab), // l'onglet Veille n'est pas proposé aux agents : ils passent par les outils watch_*
    activeId,
    downloadsDir: config.DOWNLOADS_DIR,
    mobileSites: config.get('mobileSites'),
  }),
  'POST /tabs/ensure': async () => {
    const created = !win || win.isDestroyed() || !tabs.length;
    if (!win || win.isDestroyed()) ensureWindow({ quiet: true });
    if (!webTabs().length) openStartTabs();
    await Promise.all(tabs.map((x) => x.ready));
    return { created, tabs: webTabs().map(publicTab), activeId };
  },
  'POST /tabs/new': async (b) => {
    const tab = createTab(b.url ? toUrl(b.url) : '', { activate: b.activate !== false });
    return { tab: await waitTarget(tab) };
  },
  'POST /tabs/select': (b) => { selectTab(b.id); return { ok: !!tabById(b.id) }; },
  // Avant d'agir sur un onglet, l'agent le réveille et attend que sa page soit chargée.
  'POST /tabs/wake': async (b) => {
    const tab = tabById(b.id) || activeTab();
    if (!tab) return { ok: false };
    tab.lastUsed = Date.now();
    await wakeTab(tab);
    return { ok: true, tab: publicTab(tab) };
  },
  'POST /tabs/close': (b) => { const ok = !!tabById(b.id); closeTab(b.id); return { ok }; },
  'POST /mobile': async (b) => {
    const tab = tabById(b.id) || activeTab();
    const site = b.site ? config.registrableDomain(String(b.site).replace(/^https?:\/\//, '').split('/')[0]) : tab ? config.registrableDomain(config.hostOf(urlOf(tab))) : '';
    if (!site) return { error: 'no_site' };
    await setMobileSite(site, !!b.enabled);
    return { site, enabled: !!b.enabled, mobileSites: config.get('mobileSites') };
  },
  'POST /mdown/send': async (b) => {
    const tab = tabById(b.id) || activeTab();
    if (config.get('mdownLink') !== true) return { ok: false, error: 'disabled' };
    if (b.url) { const r = await mdown.send({ url: b.url, mode: b.mode, quality: b.quality, ses: session.defaultSession, useSession: b.useSession !== false }); return r; }
    return sendToMdown(tab, { mode: b.mode, quality: b.quality, useSession: b.useSession !== false });
  },
  // mDOWN demande les cookies d'un site (tests des plateformes avec compte) : seulement si l'utilisateur a relié wCLAUDE à mDOWN.
  'GET /mdown/cookies': async (_b, q) => (config.get('mdownLink') === true && /^https?:/i.test(q.url || '') ? { ok: true, cookies: await mdown.cookiesFor(q.url, session.defaultSession) } : { ok: false, error: 'disabled' }),
  'GET /mdown/job': (_b, q) => (config.get('mdownLink') === true ? mdown.status(q.id) : { ok: false, error: 'disabled' }),
  'GET /downloads': () => ({ dir: config.DOWNLOADS_DIR, downloads }),
  'GET /keychain/accounts': async (_b, q) => {
    const tab = tabById(q.id) || activeTab();
    const site = tab ? config.registrableDomain(config.hostOf(urlOf(tab))) : '';
    return { site, accounts: [...new Set((await keychain.listAccounts(site)).map((a) => a.account))] };
  },
  'POST /keychain/fill': async (b) => {
    const tab = tabById(b.id) || activeTab();
    if (!tab) return { status: 'no_site' };
    selectTab(tab.id);
    return keychainFill(tab, b.account || null);
  },
  'POST /handoff': (b) => {
    const h = startHandoff({ reason: b.reason, kind: b.kind, agentName: b.agent, tabId: b.tabId });
    return { id: h.id };
  },
  'GET /handoff': (_b, q) => ({ status: handoff && handoff.id === Number(q.id) ? handoff.status : 'cancelled' }),
  'POST /handoff/cancel': (b) => ({ ok: answerHandoff(b.id, 'cancelled') }),
  'GET /youtube/status': () => youtube.status(),
  'POST /youtube/connect': () => youtubeConnect(),
  'GET /youtube/channel': () => youtube.channel(),
  'GET /youtube/videos': (_b, q) => youtube.listVideos({ max: Number(q.max) || 25, pageToken: q.pageToken }),
  'GET /youtube/video': (_b, q) => youtube.getVideo(q.id),
  'POST /youtube/video': (b) => youtube.updateVideo(b.id, b),
  'POST /youtube/thumbnail': (b) => youtube.setThumbnail(b.id, b.path),
  'POST /youtube/upload': (b) => { const job = youtube.startUpload(b); watchUpload(job); return youtube.uploadStatus(job.id); },
  'GET /youtube/upload': (_b, q) => youtube.uploadStatus(q.id) || { error: 'no_job' },
  'GET /youtube/analytics': (_b, q) => youtube.analytics(q),
  'GET /youtube/captions': (_b, q) => youtube.listCaptions(q.videoId),
  'POST /youtube/caption': (b) => youtube.uploadCaption(b),
  'GET /watch/digest': () => watch.snapshot(),
  'GET /watch/history': (_b, q) => watch.history(q.id, Number(q.limit) || 20),
  'POST /watch/add': (b) => watch.add(b),
  'POST /watch/check': (b) => watch.checkNow(b.id, { wait: b.wait !== false }),
  'POST /watch/read': (b) => ({ marked: watch.markRead(b.ids) }),
  'GET /watch/reports': () => ({ ...reports.snapshot(), due: reports.due(watch.unreadCount()), lang: i18n.lang }),
  'POST /watch/reports/save': (b) => reports.save(b.report || {}, { agent: b.agent, replaces: b.replaces }),
  'POST /watch/reports/applied': (b) => ({ marked: reports.markApplied(b.id, b.applied) }),
  'POST /activity': (b) => {
    const key = 'act.' + String(b.action || '');
    agent.label = i18n.strings[key] ? t(key) : String(b.action || '').slice(0, 40);
    agent.name = String(b.agent || '').slice(0, 40);
    agent.at = Date.now();
    agent.tabId = b.tabId || null;
    if (agent.name && agent.name !== config.get('lastAgent')) config.set('lastAgent', agent.name);
    if (b.tabId && tabById(b.tabId) && b.tabId !== activeId) selectTab(b.tabId);
    pushState();
    return { ok: true };
  },
};

// ---------- démarrage ----------
app.whenReady().then(async () => {
  i18n.init(app.getPreferredSystemLanguages());
  NEWTAB = `${NEWTAB_BASE}?t=${encodeURIComponent(t('tab.new'))}&d=${encodeURIComponent(t('app.description'))}`;
  nativeTheme.themeSource = 'dark'; // toujours sombre, pages web comprises
  // Lancement depuis les sources : l'icône de wCLAUDE dans le Dock (l'appli compilée a la sienne dans son paquet).
  if (!app.isPackaged && app.dock) {
    const devIcon = path.join(__dirname, '..', 'assets', 'icon-1024.png');
    if (fs.existsSync(devIcon)) app.dock.setIcon(devIcon);
  }
  setupSession(session.defaultSession);
  buildMenu();
  presence.init({ getWindow: () => (win && !win.isDestroyed() ? win : null), showWindow, buildMenu: trayMenu });
  presence.apply(config.get('iconMode'));
  presence.setBadge(watch.unreadCount() > 0);
  watch.start({ userAgent: CHROME_UA, notify: notifyWatch });
  ensureWindow();
  openStartTabs();
  setInterval(sleepIdleTabs, Math.min(5 * 60 * 1000, SLEEP_AFTER / 2));
  if (AGENT_CONTROL) {
    await control.start(routes, { cdpPort: CDP_PORT, version: app.getVersion(), app: app.isPackaged ? path.resolve(process.execPath, '..', '..', '..') : null });
  }
  if (app.isPackaged) {
    updater.schedule({
      lang: i18n.lang,
      isBusy,
      onAvailable: (s) => showNotice(t('upd.available', { version: s.latest, current: app.getVersion() }), 'help', { id: 'update', label: t('upd.notes') }),
    });
  }
});

app.on('second-instance', () => {
  ensureWindow();
  if (!tabs.length) openStartTabs();
  win.show();
});
app.on('activate', () => {
  if (!win || win.isDestroyed()) { ensureWindow(); openStartTabs(); }
  else if (!win.isVisible()) win.show(); // fenêtre masquée depuis la barre de menus, rouverte par le Dock
});
app.on('window-all-closed', () => { /* macOS : l'appli reste ouverte, l'agent peut rouvrir une fenêtre */ });
app.on('before-quit', () => { if (win && !win.isDestroyed()) saveTabs(); control.stop(); });
