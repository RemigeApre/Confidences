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

/**
 * Fusionne une case à cocher tag avec les tags libres, sans doublon.
 * checked=true → ajoute tagName si absent ; checked=false → retire si présent.
 * @param {string[]} tags
 * @param {string} tagName  nom normalisé (ex: "ultra", "en couleur")
 * @param {boolean} checked
 * @returns {string[]}
 */
function applyTagCheckbox(tags, tagName, checked) {
  const has = tags.some((t) => t.toLowerCase() === tagName);
  if (checked && !has) return [...tags, tagName];
  if (!checked && has) return tags.filter((t) => t.toLowerCase() !== tagName);
  return tags;
}

/** Raccourci pour le tag "ultra" (utilisé dans bd et galerie). */
function applyUltraCheckbox(tags, checked) {
  return applyTagCheckbox(tags, "ultra", checked);
}

module.exports = { normalizeTag, tagKey, parseTags, applyTagCheckbox, applyUltraCheckbox };
