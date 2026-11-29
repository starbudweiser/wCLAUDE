// wCLAUDE — présence de l'appli : Dock, barre de menus en haut de l'écran, ou les deux (préférence « iconMode »).
// Modèle : hERALD (Presence.swift). Clic gauche sur l'icône : affiche ou masque la fenêtre ; clic droit (ou Ctrl-clic) :
// menu, ouvert par wCLAUDE lui-même juste sous l'icône (jamais tray.setContextMenu, que macOS place parfois loin
// de l'icône sur plusieurs écrans).
const { app, Tray, Menu, nativeImage, screen, BrowserWindow } = require('electron');
const path = require('path');
const { staleAnchor } = require('./trayanchor');

const MODES = ['dock', 'menubar', 'both'];
let tray = null;
let hooks = null; // { getWindow, showWindow, buildMenu }
let badge = false; // pastille bleue : nouveautés de la veille non lues

function normalize(mode) {
  return MODES.includes(mode) ? mode : 'menubar';
}

function apply(mode) {
  const m = normalize(mode);
  if (app.dock) {
    if (m === 'menubar') app.dock.hide();
    else app.dock.show().catch(() => {});
  }
  if (m === 'dock') removeTray();
  else installTray();
  return m;
}

function installTray() {
  if (tray && !tray.isDestroyed()) return;
  tray = new Tray(trayImage());
  // Pas d'info-bulle sur l'icône : macOS 27 peut la laisser affichée.
  tray.setIgnoreDoubleClickEvents(true);
  tray.on('click', (e) => (e.ctrlKey ? popMenu() : toggle()));
  tray.on('right-click', () => popMenu());
}

function removeTray() {
  if (tray && !tray.isDestroyed()) tray.destroy();
  tray = null;
}

function popMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate(hooks.buildMenu());
  const cursor = screen.getCursorScreenPoint();
  const point = staleAnchor(tray.getBounds(), cursor, screen.getDisplayNearestPoint(cursor));
  // popUpContextMenu ouvre le menu sous l'icône, à la manière de NSMenu.popUp(positioning:at:in:)
  if (point) popAt(menu, point);
  else tray.popUpContextMenu(menu);
}

/** Electron ne sait ouvrir un menu à une position donnée que dans une fenêtre : une fenêtre invisible d'un point. */
function popAt(menu, point) {
  const anchor = new BrowserWindow({
    ...point, width: 1, height: 1, show: false, frame: false, transparent: true, hasShadow: false,
    resizable: false, skipTaskbar: true, focusable: false, type: 'panel',
  });
  anchor.showInactive();
  menu.popup({ window: anchor, x: 0, y: 0, callback: () => setImmediate(() => anchor.destroy()) });
}

/** Fenêtre devant (visible, active, non réduite) : on la masque ; sinon on l'amène devant. */
function toggle() {
  const w = hooks.getWindow();
  if (w && w.isVisible() && w.isFocused() && !w.isMinimized()) w.hide();
  else hooks.showWindow();
}

/** Disque argile et « w » foncé, en couleur (pas une image « modèle ») ; tray-new : avec la pastille bleue. */
function trayImage() {
  const img = nativeImage.createFromPath(path.join(__dirname, '..', 'ui', badge ? 'tray-new.png' : 'tray.png'));
  img.setTemplateImage(false);
  return img;
}

function setBadge(on) {
  if (badge === !!on) return;
  badge = !!on;
  if (tray && !tray.isDestroyed()) tray.setImage(trayImage());
}

function init(h) {
  hooks = h;
}

module.exports = { MODES, init, apply, normalize, toggle, setBadge };
