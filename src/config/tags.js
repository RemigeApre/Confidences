/**
 * src/config/tags.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Utilitaires de normalisation des tags — partagés entre wiki, galerie, bd,
 * nouvelles, liens, etc.
 *
 * Ces fonctions étaient dupliquées 6 fois dans les routes. Les modifier ici
 * les applique partout.
 * ─────────────────────────────────────────────────────────────────────────────
 */

/** Lowercase + trim + tirets normalisés (espaces et underscores → tiret). */
function normalizeTag(t) {
  return String(t)
    .toLowerCase()
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Clé de déduplication : normalizeTag sans tirets. */
function tagKey(t) {
  return normalizeTag(t).replace(/-/g, "");
}

/**
 * Parse une chaîne brute de tags séparés par virgule/point-virgule.
 * Déduplique via tagKey, supprime les vides.
 * @param {string} raw
 * @returns {string[]}
 */
function parseTags(raw) {
  const seen = new Set();
  return String(raw || "")
    .split(/[,;]+/)
    .map(normalizeTag)
    .filter((t) => {
      if (!t) return false;
      const k = tagKey(t);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

module.exports = { normalizeTag, tagKey, parseTags };
