// Avec plusieurs écrans, macOS peut afficher l'icône de la barre de menus à un endroit et laisser sa fenêtre ailleurs
// (constaté sous macOS 27 : plus de 1 000 points d'écart). Au moment d'un clic dans la barre, le curseur est sur
// l'icône affichée : s'il est hors de la position connue, le menu s'ouvre sous lui. Même règle que `socleShow` (Socle).
const BAR_HEIGHT = 30;
const TOLERANCE = 4;

/** Point où ouvrir le menu quand la position connue de l'icône est périmée, sinon null. */
function staleAnchor(icon, cursor, display) {
  const inside = cursor.x >= icon.x - TOLERANCE && cursor.x <= icon.x + icon.width + TOLERANCE
    && cursor.y >= icon.y - TOLERANCE && cursor.y <= icon.y + icon.height + TOLERANCE;
  if (inside) return null;
  const barBottom = Math.max(display.workArea.y, display.bounds.y + BAR_HEIGHT);
  if (cursor.y > barBottom + 1) return null; // hors de la barre : le curseur ne désigne pas l'icône
  return { x: Math.round(cursor.x - icon.width / 2), y: barBottom };
}

module.exports = { staleAnchor };
