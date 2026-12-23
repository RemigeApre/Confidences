/**
 * src/config/page-hues.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Hues CSS (valeur de --ch-hue) par section principale du site.
 *
 * Pour changer la couleur d'une section :
 *   1. Modifier la valeur ici.
 *   2. Mettre à jour le même --ch-hue dans le <main style=""> de la vue EJS
 *      correspondante (voir colonne "Vues" ci-dessous).
 *
 * Section       │ Hue │ Vues EJS principales
 * ──────────────┼─────┼──────────────────────────────────────────────────────
 * histoires     │ 330 │ nouvelles.ejs
 * personnages   │ 270 │ protagonistes.ejs, protagoniste-detail.ejs
 * quiz          │  52 │ quiz-home.ejs, quiz-tous.ejs, profil-quiz-*.ejs
 * codex         │  25 │ wiki-index.ejs, wiki-brouillons.ejs
 * bd            │ 140 │ bd.ejs
 * galerie       │ 215 │ gallery.ejs
 * ──────────────┼─────┼──────────────────────────────────────────────────────
 * Pages non-principales (toutes → turquoise)
 * parodies      │ 175 │ parodies.ejs
 * tags          │ 175 │ tags.ejs, tags-masques.ejs
 * races         │ 175 │ races.ejs
 * ─────────────────────────────────────────────────────────────────────────────
 * Ces valeurs sont exposées aux vues via res.locals.pageHues (server.js).
 * ─────────────────────────────────────────────────────────────────────────────
 */

module.exports = {
  histoires:  330,
  personnages: 270,
  quiz:         52,
  codex:        25,
  bd:          140,
  galerie:     215,
  // Pages non-principales
  parodies:    175,
  tags:        175,
  races:       175,
  liens:       175,
};
