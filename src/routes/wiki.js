const path = require("path");
const fs = require("fs");
const express = require("express");
const {
  insertWikiPage,
  listWikiPages,
  getWikiPage,
  updateWikiPage,
  reactWikiPage,
  deleteWikiPage,
  incrementWikiViews,
  setWikiPageMaturity,
  getWikiPageLinks,
  getWikiBacklinks,
  addWikiPageLink,
  removeWikiPageLink,
  getWishlistForPage,
  addWishlistItem,
  removeWishlistItem,
  getBuyStatuses,
  setBuyStatus,
  clearBuyStatus,
  getWikiQuestionLinks,
  addWikiQuestionLink,
  removeWikiQuestionLink,
  getPagesForQuestion,
  getImageLinks,
  addImageLink,
  removeImageLink,
  isFavorite,
  addFavorite,
  removeFavorite,
  getUserNote,
  setUserNote,
  mergeUserReactions,
  mergePartnerReaction,
  excludeHidden,
  getUserReaction,
  createStandaloneTag,
  insertGalleryImage,
  updateGalleryImage,
  deleteGalleryImage,
  setGalleryImageWikiSynced,
  listGalleryImages,
  listWikiPagesLight,
  getTagImageCounts,
  listUnexploredWikiPages,
  listBlacklistedTags,
  normalizeParody,
  checkAndGrantActionLootbox,
  checkAndGrantNoteMilestones,
  countUserRatingsTotal,
  getTranslationsForEntity,
  getFieldTranslationsByEntity,
  setTranslation,
  listCodexAuthors,
  getCodexAuthorBySlug,
  getWikiPageBySlug,
  updateWikiPageSlug,
  getWikiSubPages,
  getWikiParents,
  setWikiParents,
  getUserById,
  invalidateSfwSet,
  setWikiPageSfwPaths,
  getAllTagMeta,
  getCodexPollAggregate,
  getCodexPollUserVote,
  getCodexPollAnonVote,
  saveCodexPoll,
  getUserWikiStatus,
  setUserWikiStatus,
  getTopCommunityFlamed,
  publishScheduledPages,
  listWikiDrafts,
} = require("../db");
const crypto = require("crypto");
const _POLL_SALT = process.env.POLL_SALT || "lq-poll-2025";
const { requireUser, requireUserJson, requireAdmin } = require("../auth");
const { generateThumb } = require("../thumbs");
const { filterOff, isOffForUser, specialTagOf } = require("../specialContent");
const { sanitizeUploadsMiddleware } = require("../strip-exif");
const { WIKI_CATEGORIES } = require("../config/categories");
const { normalizeTag, tagKey, parseTags } = require("../config/tags");
const { UPLOADS_BASE, createImageUpload } = require("../utils/uploads");

// ── Rate limiter par utilisateur pour les routes d'action ────────────────
// Limite les routes /react et /note à 60 appels/min par userId
const _actionLimits = new Map();
function userActionAllowed(userId) {
  const now = Date.now();
  let entry = _actionLimits.get(userId);
  if (!entry || now - entry.windowStart >= 60000) {
    _actionLimits.set(userId, { count: 1, windowStart: now });
    return true;
  }
  if (entry.count >= 60) return false;
  entry.count += 1;
  return true;
}
setInterval(() => {
  const cutoff = Date.now() - 60000;
  for (const [k, v] of _actionLimits) if (v.windowStart < cutoff) _actionLimits.delete(k);
}, 5 * 60 * 1000).unref();
// ─────────────────────────────────────────────────────────────────────────

// ── Timezone Paris (DST-aware, sans dépendance externe) ──────────────────
// Renvoie l'offset Paris en minutes (+60 hiver, +120 été) pour une date UTC
function _parisOffsetMin(utcDate) {
  const u = new Date(utcDate.toLocaleString('en-US', { timeZone: 'UTC' }));
  const p = new Date(utcDate.toLocaleString('en-US', { timeZone: 'Europe/Paris' }));
  return (p - u) / 60000;
}
// "2026-12-15T14:30" (saisie Paris) → ISO UTC stocké en DB
function parisLocalToUtcIso(str) {
  if (!str) return null;
  const rough = new Date(str + ':00Z'); // traité comme UTC provisoirement
  if (isNaN(rough.getTime())) return null;
  const offset = _parisOffsetMin(rough);
  return new Date(rough.getTime() - offset * 60000).toISOString();
}
// ISO UTC stocké en DB → "2026-12-15T14:30" (heure Paris, pour datetime-local)
function utcIsoToParisLocal(isoStr) {
  if (!isoStr) return '';
  try {
    return new Date(isoStr)
      .toLocaleString('sv-SE', { timeZone: 'Europe/Paris' })
      .replace(' ', 'T').slice(0, 16);
  } catch (_) { return ''; }
}
// ── Cache léger (TTL 5 min) ───────────────────────────────────────────────
const CACHE_TTL = 5 * 60 * 1000;
let _pagesCache = null;      // { data, at }  — pages publiques uniquement
let _allPagesCache = null;   // { data, at }  — toutes les pages (admin)
let _suggestCache = null;    // Map<pageId, { data, at }>

// Pages visibles du public : exclut brouillons et articles programmés non encore publiés
function getCachedPages() {
  if (_pagesCache && Date.now() - _pagesCache.at < CACHE_TTL) return _pagesCache.data;
  const now = new Date().toISOString();
  const data = listWikiPagesLight().filter(p => {
    if (p.stage === 'draft') return false;
    if (p.stage === 'scheduled') return p.publishAt && p.publishAt <= now;
    return true; // 'published' ou valeur manquante (défaut)
  });
  _pagesCache = { data, at: Date.now() };
  return _pagesCache.data;
}

// Toutes les pages (admin — brouillons + programmés inclus)
function getAllCachedPages() {
  if (_allPagesCache && Date.now() - _allPagesCache.at < CACHE_TTL) return _allPagesCache.data;
  _allPagesCache = { data: listWikiPagesLight(), at: Date.now() };
  return _allPagesCache.data;
}

function getCachedSuggestions(page, allPages) {
  if (!_suggestCache) _suggestCache = new Map();
  const entry = _suggestCache.get(page.id);
  if (entry && Date.now() - entry.at < CACHE_TTL) return entry.data;
  const data = computeSuggestions(page, allPages);
  _suggestCache.set(page.id, { data, at: Date.now() });
  return data;
}

function invalidateWikiCache() {
  _pagesCache = null;
  _allPagesCache = null;
  _suggestCache = null;
}
// ─────────────────────────────────────────────────────────────────────────

const CATEGORIES = WIKI_CATEGORIES;

// "Fantaisie" est un tag libre. "autre" a été fusionné dans "fantasmes" (migration DB).
// La clé "jeu_de_role" est conservée pour ne pas invalider les données existantes.
const FANTASMES_SUBCATS = [
  { key: "hardcore",   label: "Hardcore" },
  { key: "bdsm",       label: "BDSM" },
  { key: "classique",  label: "Classique" },
];
const PRATIQUES_SUBCATS = [
  { key: "bdsm",         label: "BDSM" },
  { key: "posture",      label: "Posture" },
  { key: "stimulations", label: "Stimulations" },
  { key: "sperme",       label: "Sperme" },
  { key: "autre",        label: "Autre" },
];
const TENUES_SUBCATS = [
  { key: "sous-vetements",  label: "Sous-vêtements" },
  { key: "bas-et-collants", label: "Bas et collants" },
  { key: "accessoire",      label: "Accessoire" },
  { key: "autre",           label: "Autre" },
];
const OBJETS_SUBCATS = [
  { key: "substance", label: "Substance" },
  { key: "gode",      label: "Gode" },
  { key: "bdsm",      label: "BDSM" },
  { key: "fantaisie", label: "Fantaisie" },
  { key: "tatouage",  label: "Tatouage" },
  { key: "autre",     label: "Autre" },
];
const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);
const OWNED_CATEGORIES = ["objets", "tenues"];

const uploadsDir = path.join(UPLOADS_BASE, "wiki");
fs.mkdirSync(uploadsDir, { recursive: true });

const upload = createImageUpload(uploadsDir, 20);



// Enrichit les tags avec le titre de la page et ses termes dérivés,
// crée les entrées tag_meta correspondantes, et synchronise les images
// de la page dans gallery_images (un enregistrement lié par page).
function autoEnrichTags(tags, title, derivedTerms) {
  const extras = [title, ...derivedTerms.map((t) => (typeof t === "string" ? t : t.term || ""))].map((s) =>
    s.trim().toLowerCase()
  ).filter(Boolean);
  const result = [...tags];
  extras.forEach((t) => {
    if (!result.map((r) => r.toLowerCase()).includes(t)) result.push(t);
    createStandaloneTag(t);
  });
  return result;
}

// Synchronise les fiches galerie d'une page wiki : une fiche par image
// (principales + variantes/sous-variantes + image de scénario), jamais
// regroupées — chaque image du site doit avoir sa propre fiche, notable/
// masquable/collectionnable indépendamment des autres. Recalculé à chaque
// sauvegarde : les fiches dont l'image n'est plus utilisée (retirée/
// remplacée) sont supprimées, les nouvelles sont créées, celles qui
// existent déjà (même chemin) sont conservées telles quelles pour ne pas
// perdre leurs notes/favoris/collections — seul leur tag de titre est
// resynchronisé (utile en cas de renommage de la page).
// Ne touche jamais une fiche liée à la main depuis l'upload direct de la
// Galerie (wikiSynced=false, voir gallery_images.wiki_synced) : celles-ci
// ne sont pas dérivées du contenu de la page, on ne fait que garder leur
// tag de titre à jour.
// oldTitleTag : ancien titre normalisé, fourni lors d'un renommage pour
//              remplacer le tag périmé dans toutes les images concernées.
function syncPageGalleryImages(pageId, title, imagePaths, meta, oldTitleTag) {
  const items = [];
  (imagePaths || []).forEach((p) => items.push({ path: p, label: "" }));
  const variantes = (meta && Array.isArray(meta.variantes)) ? meta.variantes : [];
  variantes.forEach((v) => {
    (Array.isArray(v.images) ? v.images : []).forEach((p) => items.push({ path: p, label: v.nom || "" }));
    (Array.isArray(v.variantes) ? v.variantes : []).forEach((sv) => {
      (Array.isArray(sv.images) ? sv.images : []).forEach((p) => items.push({ path: p, label: sv.nom || "" }));
    });
  });
  if (meta && meta.scenario_image) items.push({ path: meta.scenario_image, label: "" });

  const seenPaths = new Set();
  const dedupedItems = items.filter((it) => {
    if (seenPaths.has(it.path)) return false;
    seenPaths.add(it.path);
    return true;
  });
  const desiredPaths = new Set(dedupedItems.map((it) => it.path));
  const titleTag = title.trim().toLowerCase();

  function withTitleTag(tags) {
    let result = tags.map((t) =>
      (oldTitleTag && oldTitleTag !== titleTag && t.toLowerCase() === oldTitleTag) ? titleTag : t
    );
    if (!result.some((t) => t.toLowerCase() === titleTag)) result.push(titleTag);
    return result;
  }
  function tagsEqual(a, b) {
    return a.length === b.length && a.every((t, i) => t === b[i]);
  }

  const linked = listGalleryImages().filter((g) => g.wikiPageId === pageId);
  const existingByPath = {};
  linked.forEach((g) => {
    if (!g.wikiSynced) {
      // Lien manuel (upload direct Galerie) : on garde juste le tag de
      // titre à jour, jamais ses images ni sa suppression.
      const updatedTags = withTitleTag(g.tags);
      if (!tagsEqual(updatedTags, g.tags)) {
        updateGalleryImage(g.id, {
          title: g.title, category: g.category, tags: updatedTags, notes: g.notes,
          imagePaths: g.imagePaths, wikiPageId: g.wikiPageId, author: g.author,
          parody: g.parody,
        });
      }
      return;
    }
    if (g.imagePaths.length === 1 && desiredPaths.has(g.imagePaths[0])) {
      existingByPath[g.imagePaths[0]] = g;
    } else {
      // Image retirée/remplacée, ou ancienne fiche "album" multi-images.
      deleteGalleryImage(g.id);
    }
  });

  dedupedItems.forEach((it) => {
    const existing = existingByPath[it.path];
    if (existing) {
      const updatedTags = withTitleTag(existing.tags);
      if (existing.title !== title || !tagsEqual(updatedTags, existing.tags)) {
        updateGalleryImage(existing.id, {
          title, category: existing.category, tags: updatedTags, notes: existing.notes,
          imagePaths: existing.imagePaths, wikiPageId: pageId, author: existing.author,
          parody: existing.parody,
        });
      }
      return;
    }
    const tags = [titleTag];
    if (it.label) tags.push(it.label.toLowerCase());
    const newId = insertGalleryImage({ imagePaths: [it.path], title, tags, notes: "", category: "", wikiPageId: pageId });
    setGalleryImageWikiSynced(newId, true);
  });
}

// Chaque synonyme peut être marqué "anglais" individuellement (suffixe
// interne "::en" ajouté par le widget côté client, jamais tapé par
// l'utilisateur) — remplace l'ancien réglage global "Terme anglais"
// qui s'appliquait à tort à tous les synonymes à la fois.
function parseDerivedTerms(raw) {
  const seen = new Set();
  return String(raw || "")
    .split(/[,;]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => {
      const en = /::en$/.test(t);
      return { term: (en ? t.slice(0, -4).trim() : t).toLowerCase(), en };
    })
    .filter((t) => {
      if (!t.term) return false;
      const key = t.term.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function normalizeCategory(value) {
  return CATEGORY_KEYS.includes(value) ? value : "fantasmes";
}

function arr(v) { return Array.isArray(v) ? v : v ? [v] : []; }

function parseSources(raw) {
  let arr = [];
  try { arr = JSON.parse(raw); } catch (_) { return []; }
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, 20).map((s) => {
    const rawUrl = String(s.url || "").slice(0, 500).trim();
    let safeUrl = "";
    if (rawUrl) {
      try {
        const u = new URL(rawUrl);
        if (/^https?:$/.test(u.protocol)) safeUrl = rawUrl;
      } catch (_) {}
    }
    return {
      label:   String(s.label   || "").slice(0, 500).trim(),
      url:     safeUrl,
      authors: String(s.authors || "").slice(0, 300).trim(),
      year:    String(s.year    || "").slice(0,  10).trim(),
    };
  }).filter((s) => s.label || s.url);
}

// Valide les auteurs secondaires : [{slug, role}], max 10 entrées.
function parseAuthorsSecondary(raw) {
  let arr = [];
  try { arr = JSON.parse(raw); } catch (_) { return []; }
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, 10).map((a) => ({
    slug: String(a.slug || "").slice(0, 100).trim(),
    role: ["relecteur", "correcteur", "contributeur", "traducteur"].includes(a.role) ? a.role : "contributeur",
  })).filter((a) => a.slug);
}

// Valide et nettoie une URL Wikipedia ou Wikidata saisie dans le formulaire admin.
// N'accepte que les domaines wikipedia.org et wikidata.org pour éviter toute
// injection de URL arbitraire dans le JSON-LD sameAs.
function parseWikipediaUrl(raw) {
  const url = String(raw || "").slice(0, 500).trim();
  if (!url) return "";
  try {
    const u = new URL(url);
    if (/(^|\.)wikipedia\.org$/.test(u.hostname) || /(^|\.)wikidata\.org$/.test(u.hostname)) {
      return url;
    }
  } catch (_) {}
  return "";
}

function parseMeta(category, body) {
  // Champs transversaux (toutes catégories)
  const pct = (v) => { const n = parseFloat(v); return (!isNaN(n) && n >= 0 && n <= 100) ? String(Math.round(n * 100) / 100) : ""; };
  const base = {
    termes_derives:     parseDerivedTerms(body.meta_termes_derives || ""),
    orce_name:          String(body.meta_orce_name    || "").slice(0, 200).trim(),
    orce_content:       String(body.meta_orce_content || "").slice(0, 10000).trim(),
    stats_type:              ["pratique","fantasme","both"].includes(body.meta_stats_type) ? body.meta_stats_type : "",
    stats_pct_general:       pct(body.meta_stats_pct_general),
    stats_pct_femmes:        pct(body.meta_stats_pct_femmes),
    stats_pct_femmes_donne:  pct(body.meta_stats_pct_femmes_donne),
    stats_pct_hommes:        pct(body.meta_stats_pct_hommes),
    stats_pct_hommes_donne:  pct(body.meta_stats_pct_hommes_donne),
    stats_source:            String(body.meta_stats_source || "").slice(0, 500).trim(),
    stats_note:              String(body.meta_stats_note   || "").slice(0, 1000).trim(),
    // Champs fantasme
    stats_f_pct_general:     pct(body.meta_stats_f_pct_general),
    stats_f_pct_femmes:      pct(body.meta_stats_f_pct_femmes),
    stats_f_pct_hommes:      pct(body.meta_stats_f_pct_hommes),
    stats_f_source:          String(body.meta_stats_f_source || "").slice(0, 500).trim(),
    stats_f_note:            String(body.meta_stats_f_note   || "").slice(0, 1000).trim(),
    // Rétro-compat lecture (non ressoumis mais conservé dans le JSON existant)
    stats_dir_femmes:        "",
    stats_dir_hommes:        "",
    author_main:            String(body.meta_author_main || "").slice(0, 100).trim(),
    authors_secondary:      parseAuthorsSecondary(body.meta_authors_secondary || "[]"),
    sources:                parseSources(body.meta_sources || "[]"),
    medical:                String(body.meta_medical || "").slice(0, 5000).trim(),
    medical_sources:        parseSources(body.meta_medical_sources || "[]"),
    psychologique:          String(body.meta_psychologique || "").slice(0, 5000).trim(),
    psychologique_sources:  parseSources(body.meta_psychologique_sources || "[]"),
    wikipedia_url:          parseWikipediaUrl(body.meta_wikipedia_url || ""),
  };

  let specific = {};
  if (category === "position") {
    const validCats    = ["penetration","fellation_cunnilingus","anilingus","stimulation_manuelle","double_penetration","position_69","autre"];
    const validDessus  = ["femme","homme","variable","aucun"];
    const validCanal   = ["vagin","anus","bouche","mains","autre"];
    const validOri     = ["face_a_face","face_contre_dos","cote_a_cote","acrobatique","autre"];
    const validNbPart  = ["2","3","4plus","variable"];
    const validActif   = ["femme","homme","les_deux","variable"];
    const validSupport = ["lit","sol","chaise","canape","mur","table","bain","autre"];
    const oneof = (v, list) => list.includes(String(v || "")) ? String(v) : "";
    const manyof = (v, list) => arr(v).filter(x => list.includes(x));
    specific = {
      categorie:        oneof(body.meta_categorie,        validCats),
      qui_dessus:       oneof(body.meta_qui_dessus,       validDessus),
      canal:            manyof(body.meta_canal,           validCanal),
      orientation:      manyof(body.meta_orientation,     validOri),
      nb_partenaires:   oneof(body.meta_nb_partenaires,   validNbPart),
      partenaire_actif: oneof(body.meta_partenaire_actif, validActif),
      supports:         manyof(body.meta_supports,        validSupport),
    };

    // Sections textuelles spécifiques aux positions
    let variantes = [];
    try { variantes = JSON.parse(body.meta_variantes || "[]"); } catch (_) {}
    function sanitizeVar(v) {
      return {
        id: String(v.id || ""),
        nom: String(v.nom || "").slice(0, 200).trim(),
        description: String(v.description || "").slice(0, 5000),
        images: Array.isArray(v.images) ? v.images.filter((s) => typeof s === "string" && s.startsWith("/uploads/")) : [],
        variantes: Array.isArray(v.variantes) ? v.variantes.map(function (sv) {
          return {
            id: String(sv.id || ""),
            nom: String(sv.nom || "").slice(0, 200).trim(),
            description: String(sv.description || "").slice(0, 5000),
            images: Array.isArray(sv.images) ? sv.images.filter((s) => typeof s === "string" && s.startsWith("/uploads/")) : [],
          };
        }) : [],
      };
    }
    specific.variantes     = Array.isArray(variantes) ? variantes.map(sanitizeVar) : [];
    specific.infos_utiles  = String(body.meta_infos_utiles || "").slice(0, 10000);
    specific.nouvelles     = String(body.meta_nouvelles || "").slice(0, 5000);
  } else if (category === "fantasmes") {
    const sub = body.meta_sous_cat;
    const validSubs = FANTASMES_SUBCATS.map((s) => s.key);
    specific = { sous_cat: validSubs.includes(sub) ? sub : "" };
  } else if (category === "partenaires") {
    const oneof  = (v, list) => list.includes(String(v || "")) ? String(v) : "";
    const manyof = (v, list) => arr(v).filter(x => list.includes(x));
    const str    = (v, max)  => String(v || "").slice(0, max).trim();
    const num    = (v)       => { const n = parseFloat(v); return (isNaN(n) || n < 0) ? "" : String(n); };
    specific = {
      sous_cat:            oneof(body.meta_sous_cat, ["nombre","monstre","animaux","fetichisme","autre"]),
      // Communs à tous les types
      nature_acte:         oneof(body.meta_nature_acte,     ["possible","improbable","impossible","fictif","inconnu"]),
      cadre_legal:         oneof(body.meta_cadre_legal,     ["legal","flou","illegal","inconnu"]),
      risque_physique:     oneof(body.meta_risque_physique, ["inconnu","nul","faible","modere","eleve","extreme"]),
      risque_mst:          oneof(body.meta_risque_mst,      ["inconnu","nul","faible","modere","eleve","extreme"]),
      accessibilite:       oneof(body.meta_accessibilite,   ["tres_rare","rare","occasionnel","frequent","inconnu"]),
      scenario:            str(body.meta_scenario, 5000),
      scenario_image:      String(body.meta_scenario_image || "").startsWith("/uploads/") ? String(body.meta_scenario_image).slice(0, 500) : "",
      scenario_human:      body.meta_scenario_human === "on",
      // Nombre
      nb_total:            oneof(body.meta_nb_total,   ["2","3","4","5plus"]),
      nb_feminin:          oneof(body.meta_nb_feminin,  ["0","1","2","3plus"]),
      nb_masculin:         oneof(body.meta_nb_masculin, ["0","1","2","3plus"]),
      // Monstre
      type_creature:        oneof(body.meta_type_creature,        ["machine","sang_froid","mammifere","insectoide","amorphe","elementaire","autre"]),
      type_acte_sexuel:     manyof(body.meta_type_acte_sexuel,    ["penetration","absorption","constriction","pondaison","investation","possession","fusion","parasitage","transformation","insemination","aucun_variable","autre"]),
      niveau_intelligence:  oneof(body.meta_niveau_intelligence,  ["bestiale","faible","correcte","forte","inconnu"]),
      capacite_parole:      oneof(body.meta_capacite_parole,      ["impossible","possible","oui","frequente","inconnu"]),
      compat_anatomique:    oneof(body.meta_compat_anatomique,    ["oui","non","partielle","inconnu"]),
      origine_conceptuelle: oneof(body.meta_origine_conceptuelle, ["fantaisie","science_fiction","imaginaire","autre"]),
      // Animal
      famille_zoologique: oneof(body.meta_famille_zoologique, ["canide","equide","felin","bovin","reptile","aviaire","cetace","autre"]),
      taille_animal:      oneof(body.meta_taille_animal,      ["petit","egal","grand","tres_grand"]),
      // Communs Monstre + Animal
      nature_espece:     oneof(body.meta_nature_espece,      ["domestique","sauvage","inconnu"]),
      taille_penis_qual: oneof(body.meta_taille_penis_qual, ["faible","modere","grand","tres_grand"]),
      taille_penis_min:  body.meta_taille_penis_qual ? "" : num(body.meta_taille_penis_min),
      taille_penis_max:  body.meta_taille_penis_qual ? "" : num(body.meta_taille_penis_max),
      circ_penis_qual:   oneof(body.meta_circ_penis_qual,   ["faible","modere","grand","tres_grand"]),
      circ_penis_min:    body.meta_circ_penis_qual   ? "" : num(body.meta_circ_penis_min),
      circ_penis_max:    body.meta_circ_penis_qual   ? "" : num(body.meta_circ_penis_max),
      vol_ejac_qual:     oneof(body.meta_vol_ejac_qual,     ["faible","modere","grand","tres_grand"]),
      vol_ejac_min:      body.meta_vol_ejac_qual     ? "" : num(body.meta_vol_ejac_min),
      vol_ejac_max:      body.meta_vol_ejac_qual     ? "" : num(body.meta_vol_ejac_max),
      sperme_texture:    str(body.meta_sperme_texture, 200),
      sperme_odeur:      str(body.meta_sperme_odeur,   200),
      sperme_gout:       str(body.meta_sperme_gout,    200),
      type_verrouillage: oneof(body.meta_type_verrouillage, ["aucun","noeud","epines","ventouses","partiel","autre","inconnu"]),
      sensations:        manyof(body.meta_sensations, ["pression","remplissage","frottement","elongation","vibration","chaleur","secousse","autre"]),
      milieu_vie:        oneof(body.meta_milieu_vie,       ["terrestre","aerien","aquatique_mer","dulcaquicole","semi_aquatique","souterrain","inconnu"]),
      structure_sociale: oneof(body.meta_structure_sociale,["monogame","polygame","polyandrie","promiscuite","sans_lien","harem","coloniale","saisonniere","variable","inconnu"]),
    };
  } else if (category === "pratique") {
    const validSubs = PRATIQUES_SUBCATS.map((s) => s.key);
    const sub = body.meta_sous_cat;
    specific = { sous_cat: validSubs.includes(sub) ? sub : "" };
  } else if (category === "lieux") {
    const t = body.meta_type_lieu;
    specific = { type_lieu: ["prive","public","cache"].includes(t) ? t : "" };
  } else if (category === "objets") {
    const validSubs = OBJETS_SUBCATS.map((s) => s.key);
    const sub = body.meta_sous_cat;
    let buyLinks = [];
    try { buyLinks = JSON.parse(body.meta_buy_links || "[]"); } catch (_) {}
    specific = {
      sous_cat:  validSubs.includes(sub) ? sub : "",
      buy_links: Array.isArray(buyLinks) ? buyLinks.map((l) => ({
        url:   String(l.url   || "").slice(0, 1000).trim(),
        label: String(l.label || "").slice(0, 200).trim(),
        image: String(l.image || "").slice(0, 1000).trim(),
        price: String(l.price || "").slice(0, 50).trim(),
      })).filter((l) => l.url) : [],
    };
  } else if (category === "tenues") {
    const validSubs = TENUES_SUBCATS.map((s) => s.key);
    const sub = body.meta_sous_cat;
    specific = { sous_cat: validSubs.includes(sub) ? sub : "" };
  }

  return { ...base, ...specific };
}

// Gestion unifiée des images : lit le champ images_meta (JSON) pour
// produire imagePaths, secondary_image_paths et positional_images.
// images_meta = { cover, secondary[], sections{}, remove[] }
// Les nouvelles images sont uploadées sous fieldname "images".
function parseImagesMeta(body, existingPaths, newFiles) {
  let meta = {};
  try { meta = JSON.parse(body.images_meta || "{}"); } catch { /* ignoré */ }

  const toRemove  = Array.isArray(meta.remove)   ? meta.remove   : [];
  const secondary = Array.isArray(meta.secondary) ? meta.secondary : [];
  const sfwTokens = Array.isArray(meta.sfw)       ? meta.sfw      : [];
  const sections  = (meta.sections && typeof meta.sections === "object") ? meta.sections : {};
  const coverVal  = meta.cover || "";

  // Résolution chemin d'un token (path existant ou "__new__:N")
  function resolve(token) {
    if (!token) return null;
    if (token.startsWith("__new__:")) {
      const f = newFiles[Number(token.slice(8))];
      return f ? `/uploads/wiki/${f.filename}` : null;
    }
    return existingPaths.includes(token) && !toRemove.includes(token) ? token : null;
  }

  // imagePaths : existantes gardées + nouvelles (ordre stable)
  const kept  = existingPaths.filter((p) => !toRemove.includes(p));
  const added = newFiles.map((f) => `/uploads/wiki/${f.filename}`);
  let imagePaths = [...kept, ...added];

  // Couverture en tête
  const cover = resolve(coverVal);
  if (cover && imagePaths.includes(cover)) {
    imagePaths = [cover, ...imagePaths.filter((p) => p !== cover)];
  }

  // Images secondaires (max 16, hors couverture)
  const coverPath = imagePaths[0] || "";
  const secondary_image_paths = secondary
    .map(resolve)
    .filter((p) => p && imagePaths.includes(p) && p !== coverPath)
    .slice(0, 16);

  // Images positionnelles
  const positional_images = Object.entries(sections)
    .map(([token, section]) => {
      const p = resolve(token);
      return p && section ? { path: p, section } : null;
    })
    .filter(Boolean);

  const sfwImagePaths = sfwTokens.map(resolve).filter((p) => p && imagePaths.includes(p));

  return { imagePaths, secondary_image_paths, positional_images, sfwImagePaths };
}

function injectVarianteImages(body, files) {
  if (!body.meta_variantes) return body;
  let variantes;
  try { variantes = JSON.parse(body.meta_variantes); } catch { return body; }
  if (!Array.isArray(variantes)) return body;

  // Index des fichiers par variante ID
  const byVar = {};
  const bySub = {};
  files.forEach((f) => {
    const mv = f.fieldname.match(/^variante_img_(.+)$/);
    if (mv) { (byVar[mv[1]] = byVar[mv[1]] || []).push(`/uploads/wiki/${f.filename}`); }
    const ms = f.fieldname.match(/^variante_sub_img_(.+)$/);
    if (ms) { (bySub[ms[1]] = bySub[ms[1]] || []).push(`/uploads/wiki/${f.filename}`); }
  });

  variantes = variantes.map((v) => {
    const existing = Array.isArray(v.images) ? v.images : [];
    const newImgs  = byVar[v.id] || [];
    const subs = Array.isArray(v.variantes) ? v.variantes.map((sv) => {
      const exSub  = Array.isArray(sv.images) ? sv.images : [];
      const newSub = bySub[sv.id] || [];
      return { ...sv, images: [...exSub, ...newSub] };
    }) : [];
    return { ...v, images: [...existing, ...newImgs], variantes: subs };
  });

  return { ...body, meta_variantes: JSON.stringify(variantes) };
}

const PRESET_TAGS = ["fantaisie", "irréaliste", "ultra"];
const SPECIAL_TAGS = new Set(["ultra", "irréaliste"]);

function getAllTags(pages) {
  const counts = new Map();
  pages.forEach((p) => p.tags.forEach((t) => counts.set(t, (counts.get(t) || 0) + 1)));
  PRESET_TAGS.forEach((t) => { if (!counts.has(t)) counts.set(t, 0); });
  // Inclure aussi les tags connus dans tag_meta (sous-tags, standalone) même s'ils ne sont sur aucune page
  Object.keys(getAllTagMeta()).forEach((t) => { if (!counts.has(t)) counts.set(t, 0); });
  return Array.from(counts.keys()).sort((a, b) => {
    const diff = (counts.get(b) || 0) - (counts.get(a) || 0);
    return diff !== 0 ? diff : a.localeCompare(b, "fr");
  });
}

function getTagCounts(pages) {
  const counts = {};
  pages.forEach(p => p.tags.forEach(t => { counts[t] = (counts[t] || 0) + 1; }));
  return counts;
}

// Liste plate de toutes les questions du quiz (construite une seule fois)
function buildQuestionIndex(config) {
  const list = [];
  (config.sections || []).forEach((s) => {
    const add = (id, text) => list.push({ section_key: s.key, section_title: s.title, question_id: id, question_text: text });
    if (s.groups) s.groups.forEach((g) => g.items.forEach((it) => add(it.id, it.text)));
    if (s.fields) s.fields.forEach((f) => add(f.id, f.label));
    if (s.spectrums) s.spectrums.forEach((f) => add("spectrum:" + f.id, f.label));
    if (s.rankings) s.rankings.forEach((f) => add("ranking:" + f.id, f.label));
    if (s.multiselects) s.multiselects.forEach((f) => add("multiselect:" + f.id, f.label));
  });
  return list;
}

function computeSuggestions(page, allPages) {
  const pageTagSet = new Set(page.tags.map((t) => t.toLowerCase()));
  const pageDerived = new Set((page.meta.termes_derives || []).map((t) => (typeof t === "string" ? t : t.term || "").toLowerCase()));
  const pageTitleWords = new Set(
    page.title.toLowerCase().split(/\s+/).filter((w) => w.length > 3)
  );

  return allPages
    .filter((p) => p.id !== page.id)
    .map((p) => {
      let score = 0;
      // Tags communs
      p.tags.forEach((t) => { if (pageTagSet.has(t.toLowerCase())) score += 3; });
      // Même catégorie
      if (p.category === page.category) score += 2;
      // Termes dérivés communs
      (p.meta.termes_derives || []).forEach((t) => { if (pageDerived.has((typeof t === "string" ? t : t.term || "").toLowerCase())) score += 2; });
      // Mots du titre communs (> 3 lettres)
      p.title.toLowerCase().split(/\s+/).forEach((w) => { if (w.length > 3 && pageTitleWords.has(w)) score += 1; });
      return { p, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map(({ p }) => p);
}

function buildWikiRouter(config) {
  const router = express.Router();
  const ALL_QUESTIONS = buildQuestionIndex(config);

  const CTX = { categories: CATEGORIES, fantasmesSubs: FANTASMES_SUBCATS, pratiquesSubs: PRATIQUES_SUBCATS, objetsSubs: OBJETS_SUBCATS, tenuesSubs: TENUES_SUBCATS };

  function sortedPages() {
    return getCachedPages().sort((a, b) => a.title.localeCompare(b.title, "fr", { sensitivity: "base" }));
  }

  // Slugs corrigés : ancienne faute → nouveau slug correct (301 permanent).
  // Mettre à jour après avoir corrigé le slug dans la DB via l'admin.
  const SLUG_ALIASES = {
    'cuilliere':            'cuillere',
    'sexe-sous-infleunce':  'sexe-sous-influence',
    'hexibition':           'exhibitionnisme',
    'vodoo':                'voodoo',
  };

  // Lookup a page by numeric ID or slug. Returns { page, redirectSlug }.
  // redirectSlug is set when the param was a numeric ID and the page has a slug (caller should 301).
  function findPageByParam(param) {
    if (SLUG_ALIASES[param]) return { page: null, redirectSlug: SLUG_ALIASES[param] };
    const numericId = Number(param);
    if (Number.isInteger(numericId) && numericId > 0) {
      const page = getWikiPage(numericId);
      return { page, redirectSlug: (page && page.slug) ? page.slug : null };
    }
    return { page: getWikiPageBySlug(param), redirectSlug: null };
  }

  // Une page appartient a une categorie si c'est sa categorie principale
  // OU une de ses categories supplementaires : une carte "aussi dans..."
  // doit apparaitre dans chaque chapitre concerne, pas seulement le sien.
  function pagesForCategory(pages, key) {
    return pages.filter((p) => p.category === key || (p.extraCategories || []).includes(key));
  }

  // Une page "ULTRA" porte un simple tag libre "ultra" (insensible a la casse).
  function isUltra(page) {
    return (page.tags || []).some((t) => SPECIAL_TAGS.has(String(t).toLowerCase()));
  }

  // Valide qu'une URL de retour est interne (chemin relatif ou même origine).
  function safeReturnTo(url, fallback) {
    if (!url) return fallback;
    try {
      const parsed = new URL(url, "http://localhost");
      if (parsed.pathname.startsWith("/")) return parsed.pathname + parsed.search;
    } catch (_) {}
    return fallback;
  }

  // Le bouton "retour" d'une page doit ramener a l'endroit precis d'ou l'on
  // vient (sommaire, vue globale ou chapitre d'une categorie), pas toujours
  // au sommaire general.
  function wikiBackTarget(req) {
    const fallback = { href: "/wiki", label: "Sommaire" };
    const ref = req.get("referer");
    if (!ref) return fallback;
    try {
      const url = new URL(ref);
      // Messagerie : ramener à la conversation exacte
      if (url.pathname.startsWith("/messages")) return { href: url.pathname, label: "Messages" };
      // Sommaire avec params de recherche/filtre : les préserver
      if (url.pathname === "/wiki") return { href: "/wiki" + url.search, label: "Sommaire" };
      // Toutes les pages (avec éventuels filtres)
      if (url.pathname === "/wiki/tous") return { href: "/wiki/tous" + url.search, label: "Toutes les pages" };
      // Catégorie
      const m = url.pathname.match(/^\/wiki\/categorie\/([^/]+)$/);
      if (m) {
        const cat = CATEGORIES.find((c) => c.key === m[1]);
        if (cat) return { href: url.pathname + url.search, label: cat.label };
      }
    } catch (_) {}
    return fallback;
  }

  // ── Sommaire : une "etagere" par categorie, comme les chapitres d'un livre ──
  // Vue d'accueil/decouverte : les pages ULTRA restent masquees ici par defaut
  // (elles restent consultables via /wiki/categorie/:key et /wiki/tous).
  router.get("/", (req, res) => {
    const userId = req.user ? req.user.id : null;
    const partnerId = req.user ? req.user.partnerId : null;
    const pages = mergePartnerReaction(filterOff(excludeHidden(mergeUserReactions(sortedPages(), userId, "wiki")), req.user), partnerId, "wiki");
    const visiblePages = pages.filter((p) => !isUltra(p));
    const chapters = CATEGORIES.map((cat) => {
      const allCatPages = pagesForCategory(visiblePages, cat.key);
      // count global (ultra + irréaliste inclus) pour la carte de catégorie
      const primaryCount = pages.filter((p) => p.category === cat.key).length;
      return { ...cat, pages: allCatPages, count: primaryCount, preview: allCatPages.slice(0, 6) };
    });
    const recentAdded = [...pages]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, 30);
    const recentUpdated = [...pages]
      .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
      .slice(0, 7);
    const popular = pages
      .filter((p) => p.rating > 0)
      .sort((a, b) => b.rating - a.rating)
      .slice(0, 30);
    // Pages notées par le partenaire mais pas encore par l'utilisateur courant
    const partnerUser = (req.user && req.user.partnerId) ? getUserById(req.user.partnerId) : null;
    const partnerLoved = (partnerId && partnerUser)
      ? pages.filter((p) => p.partnerReaction && !p.rating).slice(0, 30)
      : [];
    // Pages bien notées par le partenaire (rating > 0)
    const partnerRated = (partnerId && partnerUser)
      ? pages
          .filter((p) => p.partnerReaction && p.partnerReaction.rating > 0)
          .sort((a, b) => (b.partnerReaction.rating || 0) - (a.partnerReaction.rating || 0))
          .slice(0, 30)
      : [];
    // Publications programmées à venir
    const now = new Date().toISOString();
    const scheduledUpcoming = listWikiPagesLight()
      .filter(p => p.stage === 'scheduled' && p.publishAt && p.publishAt > now)
      .sort((a, b) => a.publishAt.localeCompare(b.publishAt))
      .slice(0, 20);
    // Pages les plus "j'adorées" par la communauté
    const flameRanks = getTopCommunityFlamed(60);
    const flameMap = new Map(flameRanks.map((r) => [r.item_id, r.flame_count]));
    const communityLoved = pages
      .filter((p) => flameMap.has(p.id))
      .sort((a, b) => (flameMap.get(b.id) || 0) - (flameMap.get(a.id) || 0))
      .slice(0, 30);
    const wikiTitlesEn = getFieldTranslationsByEntity('wiki', 'title', 'en');
    const aiNavPages = pages.map((p) => ({ id: p.id, title: p.title }));
    res.render("wiki-index", {
      config, chapters, pages,
      allTags: getAllTags(pages),
      tagCounts: getTagCounts(pages),
      totalCount: pages.length,
      recentAdded, recentUpdated, popular, partnerLoved, partnerRated, partnerUser, communityLoved, scheduledUpcoming,
      hasOwnedItems: pages.some((p) => p.owned),
      wikiTitlesEn,
      aiNavPages,
      metaDescription: `Codex Confidence — encyclopédie de sexologie bilingue FR/EN. ${pages.length} fiches : positions, pratiques, fantasmes, partenaires, tenues, objets et plus.`,
      ...CTX
    });
  });

  // ── Vue "tout" : toutes les pages, toutes categories melangees ──
  router.get("/tous", (req, res) => {
    const pages = mergePartnerReaction(filterOff(excludeHidden(mergeUserReactions(sortedPages(), req.user ? req.user.id : null, "wiki")), req.user), req.user ? req.user.partnerId : null, "wiki");
    const partnerUser = (req.user && req.user.partnerId) ? getUserById(req.user.partnerId) : null;
    const wikiTitlesEn = getFieldTranslationsByEntity('wiki', 'title', 'en');
    res.render("wiki", { config, pages, allTags: getAllTags(pages), tagCounts: getTagCounts(pages), lockedCategory: null, hasOwnedItems: pages.some((p) => p.owned), wikiTitlesEn, partnerUser, ...CTX });
  });

  // ── Vue par categorie : un "chapitre" du livre ──
  // Les underscores dans les URLs sont mal interprétés par Google (connecteur, pas séparateur).
  // On redirige les URLs avec underscore vers leur équivalent avec tiret.
  router.get("/categorie/:key", (req, res) => {
    const rawKey = req.params.key;
    // Redirect underscore URLs to hyphen equivalents (301 permanent)
    if (rawKey.includes('_')) {
      return res.redirect(301, '/wiki/categorie/' + rawKey.replace(/_/g, '-'));
    }
    // Accept hyphens in URL but look up the category by its internal key (underscores)
    const lookupKey = rawKey.replace(/-/g, '_');
    const cat = CATEGORIES.find((c) => c.key === lookupKey);
    if (!cat) return res.redirect("/wiki");
    const all = sortedPages();
    const pages = mergePartnerReaction(pagesForCategory(filterOff(excludeHidden(mergeUserReactions(all, req.user ? req.user.id : null, "wiki")), req.user), cat.key), req.user ? req.user.partnerId : null, "wiki");
    const partnerUser = (req.user && req.user.partnerId) ? getUserById(req.user.partnerId) : null;
    const allPagesMin = all.map((p) => ({ id: p.id, title: p.title }));
    const wikiTitlesEn = getFieldTranslationsByEntity('wiki', 'title', 'en');
    res.render("wiki", { config, pages, allPagesMin, allTags: getAllTags(pages), tagCounts: getTagCounts(pages), lockedCategory: cat, hasOwnedItems: pages.some((p) => p.owned), wikiTitlesEn, partnerUser, metaDescription: cat.seoDesc, ...CTX });
  });

  // ── Vue partenaire : toutes les pages notées/aimées par le partenaire ──
  router.get("/partenaire", requireUser, (req, res) => {
    if (!req.user.partnerId) return res.redirect("/wiki");
    const partnerId = req.user.partnerId;
    const partnerUser = getUserById(partnerId);
    if (!partnerUser) return res.redirect("/wiki");

    const all = mergePartnerReaction(
      filterOff(excludeHidden(mergeUserReactions(sortedPages(), req.user.id, "wiki")), req.user),
      partnerId, "wiki"
    );

    const partnerPages = all.filter((p) => p.partnerReaction);
    const partnerFlame = partnerPages.filter((p) => p.partnerReaction.flame);
    const partnerOther = partnerPages.filter((p) => !p.partnerReaction.flame);
    const wikiTitlesEn = getFieldTranslationsByEntity('wiki', 'title', 'en');

    res.render("wiki-partenaire", { config, partnerUser, partnerFlame, partnerOther, wikiTitlesEn, ...CTX });
  });

  // ── Extraction "Mes goûts" : synthèse .txt des pages notées par le
  // visiteur, groupées par degré d'appréciation (J'adore d'abord, puis 5
  // étoiles, 4, 3, 2, 1, puis "Ça m'intéresse" si le seuil choisi va jusque
  // là). Chaque page n'apparaît que dans son degré le plus haut ; le seuil
  // "min" fixe jusqu'où descendre, Ultra/Irréaliste s'excluent au choix. ──
  const GOUTS_ORDER = ["adore", "5", "4", "3", "2", "1", "interesse"];
  const GOUTS_LABELS = {
    adore: "J'adore",
    "5": "Note 5/5",
    "4": "Note 4/5",
    "3": "Note 3/5",
    "2": "Note 2/5",
    "1": "Note 1/5",
    interesse: "Ça m'intéresse",
  };
  const GOUTS_MIN_INDEX = { flame: 0, "5": 1, "4": 2, "3": 3, "2": 4, "1": 5, all: 6 };

  router.get("/export-gouts", requireUser, (req, res) => {
    const includeUltra = req.query.ultra !== "0";
    const includeIrrealiste = req.query.irrealiste !== "0";
    const minKey = Object.prototype.hasOwnProperty.call(GOUTS_MIN_INDEX, req.query.min) ? req.query.min : "all";
    const maxIndex = GOUTS_MIN_INDEX[minKey];

    const pages = excludeHidden(mergeUserReactions(listWikiPages(), req.user.id, "wiki"));
    const buckets = {};
    GOUTS_ORDER.forEach((k) => { buckets[k] = []; });

    pages.forEach((p) => {
      const isUltraTag = p.tags.indexOf("ultra") !== -1;
      const isIrrealisteTag = p.tags.indexOf("irréaliste") !== -1 || p.tags.indexOf("fantaisie") !== -1;
      if (!includeUltra && isUltraTag) return;
      if (!includeIrrealiste && isIrrealisteTag) return;

      let bucket = null;
      if (p.flame) bucket = "adore";
      else if (p.rating >= 5) bucket = "5";
      else if (p.rating >= 4) bucket = "4";
      else if (p.rating >= 3) bucket = "3";
      else if (p.rating >= 2) bucket = "2";
      else if (p.rating >= 1) bucket = "1";
      else if (p.interested) bucket = "interesse";
      if (!bucket || GOUTS_ORDER.indexOf(bucket) > maxIndex) return;

      buckets[bucket].push(p);
    });

    const catLabelOf = (key) => {
      const c = CATEGORIES.find((cat) => cat.key === key);
      return c ? c.label : key;
    };

    let out = "Mes goûts — " + config.title + "\n";
    out += "Généré le " + new Date().toLocaleDateString("fr-FR") + "\n";
    out += "=".repeat(40) + "\n";

    let hasAny = false;
    GOUTS_ORDER.forEach((key) => {
      const items = buckets[key];
      if (!items.length) return;
      hasAny = true;
      const heading = GOUTS_LABELS[key].toUpperCase() + " (" + items.length + ")";
      out += "\n" + heading + "\n" + "-".repeat(heading.length) + "\n";
      items
        .sort((a, b) => a.title.localeCompare(b.title, "fr", { sensitivity: "base" }))
        .forEach((p) => { out += "- " + p.title + " (" + catLabelOf(p.category) + ")\n"; });
    });
    if (!hasAny) out += "\nAucun contenu ne correspond à ces critères.\n";

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Disposition", "attachment; filename=\"mes-gouts.txt\"");
    res.send(out);
  });

  router.post("/", requireAdmin, upload.any(), sanitizeUploadsMiddleware, (req, res) => {
    const title = String(req.body.title || "").trim();
    if (!title) return res.redirect("/wiki");

    const category        = normalizeCategory(req.body.category);
    const content         = String(req.body.content || "").trim();
    let tags              = parseTags(req.body.tags);
    const owned           = req.body.owned === "on";
    const extraCategories = arr(req.body.extra_categories).filter((k) => CATEGORY_KEYS.includes(k) && k !== category);

    const files = req.files || [];
    files.forEach((f) => generateThumb(`/uploads/wiki/${f.filename}`));
    const newImgFiles = files.filter((f) => f.fieldname === "images");
    const bodyWithVarianteImgs = injectVarianteImages(req.body, files);
    const meta = parseMeta(category, bodyWithVarianteImgs);
    const { imagePaths, secondary_image_paths, positional_images, sfwImagePaths } = parseImagesMeta(req.body, [], newImgFiles);
    meta.secondary_image_paths = secondary_image_paths;
    meta.positional_images     = positional_images;
    meta.secondary_configured  = true;
    const scenImgFile = files.find((f) => f.fieldname === "scenario_image");
    if (scenImgFile) meta.scenario_image = `/uploads/wiki/${scenImgFile.filename}`;
    if (meta.orce_name) tags = [...new Set([...tags, meta.orce_name])];
    const enrichedTags = autoEnrichTags(tags, title, meta.termes_derives || []);
    const parody = normalizeParody(String(req.body.parody || ""));
    const subParody = normalizeParody(String(req.body.sub_parody || ""));

    const parentIds = String(req.body.parent_ids || '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0).slice(0, 3);
    const stage = ['published', 'draft', 'scheduled'].includes(req.body.stage) ? req.body.stage : 'published';
    const _rawPat = String(req.body.publish_at || '').trim();
    const publishAt = stage === 'scheduled' ? parisLocalToUtcIso(_rawPat) : null;
    const { id: newId, slug: newSlug } = insertWikiPage({ title, category, content, tags: enrichedTags, imagePaths, sfwImagePaths, owned, meta, extraCategories, parody, subParody, slug: req.body.meta_slug || '', parentId: parentIds[0] || null, stage, publishAt });
    setWikiParents(newId, parentIds);
    invalidateSfwSet();
    invalidateWikiCache();
    syncPageGalleryImages(newId, title, imagePaths, meta);
    if (req.headers['x-save-fetch'] === '1') {
      return res.json({ ok: true, slug: newSlug || String(newId), stage, publishAt });
    }
    res.redirect(`/wiki/${newSlug || newId}`);
  });

  // ── Associations image ─────────────────────────────
  router.get("/image-links", requireUserJson, (req, res) => {
    const src = req.query.src;
    if (!src) return res.json([]);
    res.json(getImageLinks(src));
  });

  router.post("/image-links", requireUserJson, (req, res) => {
    const { src, page_id } = req.body;
    if (!src || !page_id) return res.status(400).json({ ok: false });
    addImageLink(src, Number(page_id));
    res.json({ ok: true });
  });

  router.delete("/image-links", requireUserJson, (req, res) => {
    const { src, page_id } = req.body;
    if (!src || !page_id) return res.status(400).json({ ok: false });
    removeImageLink(src, Number(page_id));
    res.json({ ok: true });
  });

  // ── Recherche de questions du quiz ─────────────────
  router.get("/question-search", (req, res) => {
    const q = String(req.query.q || "").toLowerCase().trim();
    const results = q
      ? ALL_QUESTIONS.filter((x) => x.question_text.toLowerCase().includes(q) || x.section_title.toLowerCase().includes(q)).slice(0, 15)
      : ALL_QUESTIONS.slice(0, 15);
    res.json(results);
  });

  // ── Compteurs X|Y par tag ───────────────────────────
  router.get("/tag-counts", (req, res) => {
    const pages = {};
    listWikiPages().forEach((p) => p.tags.forEach((t) => { pages[t] = (pages[t] || 0) + 1; }));
    const images = {};
    listGalleryImages().forEach((img) => img.tags.forEach((t) => { images[t] = (images[t] || 0) + 1; }));
    res.json({ pages, images });
  });

  // ── Recherche de pages (pour associer) ─────────────
  router.get("/search", (req, res) => {
    const q   = String(req.query.q        || "").toLowerCase().trim();
    const cat = String(req.query.category || "").trim();
    const pages = listWikiPages();
    let pool = cat ? pages.filter((p) => p.category === cat) : pages;
    if (q) pool = pool.filter((p) => p.title.toLowerCase().includes(q));
    res.json(pool.slice(0, 12).map((p) => ({ id: p.id, title: p.title, category: p.category })));
  });

  // ── "Explorer l'inconnu" : pioche une page jamais notée ni en favori ────
  // (voir wiki-index.ejs/wiki.ejs, le bouton, et wiki-detail.ejs, le bandeau
  // Précédent/Suivant). L'historique de navigation entre pioches successives
  // vit côté client (sessionStorage) : ici on ne fait que piocher, en
  // excluant les ids déjà vus (exclude) pour ne pas repasser deux fois par
  // la même page dans une session d'exploration.
  router.get("/explorer/aleatoire", requireUser, (req, res) => {
    const excludeIds = new Set(
      String(req.query.exclude || "").split(",").map(Number).filter(Number.isInteger)
    );
    const hideUltra = req.query.hideUltra === "1";
    const hideIrrealiste = req.query.hideIrrealiste === "1";
    const blacklist = new Set(listBlacklistedTags(req.user.id).map((r) => r.tag));
    const candidates = listUnexploredWikiPages(req.user.id).filter((p) => {
      if (excludeIds.has(p.id)) return false;
      if (isOffForUser(p.tags, req.user)) return false; // exclusion "off" : plus forte que la simple bascule, jamais proposée
      if (p.tags.some((t) => blacklist.has(String(t).toLowerCase()))) return false;
      const special = specialTagOf(p.tags);
      if (special === "ultra" && hideUltra) return false;
      if (special === "irrealiste" && hideIrrealiste) return false;
      return true;
    });
    if (!candidates.length) return res.json({ id: null });
    const pick = candidates[Math.floor(Math.random() * candidates.length)];
    res.json({ id: pick.id });
  });

  router.get("/brouillons", requireAdmin, (req, res) => {
    const drafts = listWikiDrafts();
    res.render("wiki-brouillons", { config, drafts, ...CTX });
  });

  router.get("/ajouter", requireAdmin, (req, res) => {
    const preCategory = String(req.query.category || "");
    const preTitle    = String(req.query.title    || "");
    const parentIdRaw = req.query.parent ? Number(req.query.parent) : null;
    const parentPage  = parentIdRaw ? getWikiPage(parentIdRaw) : null;
    const pages = sortedPages();
    const blankPage = {
      id: null, title: preTitle,
      category: (parentPage && parentPage.category) || preCategory || (CATEGORIES[0] && CATEGORIES[0].key) || "",
      content: "", tags: [], imagePaths: [], owned: false, meta: {},
      extraCategories: [], rating: 0, flame: false, interested: false,
      updatedAt: new Date().toISOString(),
      parentId: parentPage ? parentPage.id : null,
    };
    const parentPages = parentPage ? [parentPage] : [];
    const returnTo = safeReturnTo(req.get("referer"), "/wiki");
    const codexAuthors = listCodexAuthors();
    res.render("wiki-form", { config, page: blankPage, pages, allTags: getAllTags(pages), returnTo, codexAuthors, parentPage: parentPage || null, parentPages, publishAtParis: '', ...CTX });
  });

  // ── Route markdown publique (crawlers IA, clients texte) ────────────────────
  // Retourne le contenu complet de l'article en Markdown brut avec un
  // frontmatter YAML. Aucune auth requise — le texte du Codex est public.
  // Accessible via /wiki/:id.md (ex: /wiki/42.md).
  const CAT_EN_MD = {
    position: "Positions", lieux: "Places", partenaires: "Partners",
    jeu_de_role: "Scenarios", tenues: "Outfits", objets: "Objects",
    pratique: "Practices", fantasmes: "Fantasies", biologie: "Biology",
  };
  // ── Roue du hasard ──────────────────────────────────────────────────────
  router.get("/roue", requireUser, (req, res) => {
    const all = sortedPages().filter(p => !p.hidden);
    const activeCats = CATEGORIES.filter(c => c.key !== 'biologie');
    const byCategory = {};
    activeCats.forEach(c => {
      const pages = pagesForCategory(all, c.key)
        .map(p => ({ id: p.id, title: p.title, slug: p.slug || String(p.id), special: specialTagOf(p.tags) || null, typeLieu: (p.meta && p.meta.type_lieu) || null, cover: p.imagePaths && p.imagePaths[0] ? p.imagePaths[0] : null }));
      if (pages.length > 0) byCategory[c.key] = pages;
    });
    const cats = activeCats.filter(c => byCategory[c.key]);
    res.render("roue", { config, categories: cats, byCategory });
  });

  // ── Récupération image OG (admin, pour le formulaire) ──
  router.get("/og-image", requireAdmin, (req, res) => {
    const rawUrl = String(req.query.url || "").trim();
    if (!rawUrl) return res.status(400).json({ ok: false, error: "url manquante" });

    function fetchOg(url, hops) {
      if (hops > 6) return res.json({ ok: false, error: "trop de redirections" });
      let parsed;
      try { parsed = new URL(url); } catch (_) { return res.json({ ok: false, error: "url invalide" }); }
      const mod = parsed.protocol === "https:" ? require("https") : require("http");
      const opts = {
        hostname: parsed.hostname, path: parsed.pathname + parsed.search, method: "GET",
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml",
          "Accept-Language": "fr-FR,fr;q=0.9"
        },
        timeout: 8000
      };
      const request = mod.request(opts, (resp) => {
        if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) {
          resp.resume();
          let next;
          try { next = new URL(resp.headers.location, url).href; } catch (_) { return res.json({ ok: false, error: "redirect invalide" }); }
          return fetchOg(next, hops + 1);
        }
        let body = "";
        resp.setEncoding("utf8");
        resp.on("data", (chunk) => { if (body.length < 120000) body += chunk; });
        resp.on("end", () => {
          if (res.headersSent) return;
          const m = body.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
            || body.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
          if (m && m[1]) return res.json({ ok: true, image: m[1] });
          return res.json({ ok: false, error: "aucune image trouvée" });
        });
      });
      request.on("error", () => { if (!res.headersSent) res.json({ ok: false, error: "erreur réseau" }); });
      request.on("timeout", () => { request.destroy(); if (!res.headersSent) res.json({ ok: false, error: "timeout" }); });
      request.end();
    }

    fetchOg(rawUrl, 0);
  });

  // ── Upload image pour "Où trouver" (admin, formulaire) ──
  router.post("/buy-image-upload", requireAdmin, upload.single("image"), sanitizeUploadsMiddleware, (req, res) => {
    if (!req.file) return res.status(400).json({ ok: false, error: "aucun fichier" });
    res.json({ ok: true, image: `/uploads/wiki/${req.file.filename}` });
  });

  router.get("/:slug.md", (req, res) => {
    const { page, redirectSlug } = findPageByParam(req.params.slug);
    if (redirectSlug) return res.redirect(301, `/wiki/${redirectSlug}.md`);
    if (!page) return res.status(404).type("text/plain").send("Not found");
    if (page.stage === 'draft' || (page.stage === 'scheduled' && (!page.publishAt || page.publishAt > new Date().toISOString()))) {
      return res.status(404).type("text/plain").send("Not found");
    }
    const cat = CATEGORIES.find((c) => c.key === page.category);
    const tagLine = page.tags.length
      ? `tags: [${page.tags.map((t) => `"${t}"`).join(", ")}]`
      : "tags: []";
    const md = [
      "---",
      `id: ${page.id}`,
      `title: "${page.title.replace(/"/g, '\\"')}"`,
      `category: ${page.category}`,
      cat ? `category_fr: "${cat.label}"` : null,
      `category_en: "${CAT_EN_MD[page.category] || page.category}"`,
      tagLine,
      page.updatedAt ? `updated: "${page.updatedAt.slice(0, 10)}"` : null,
      `url: /wiki/${page.slug || page.id}`,
      page.meta && page.meta.wikipedia_url ? `same_as: "${page.meta.wikipedia_url}"` : null,
      "---",
      "",
      `# ${page.title}`,
      "",
      page.content || "",
    ].filter((l) => l !== null).join("\n");
    res.type("text/markdown; charset=utf-8");
    res.set("Cache-Control", "public, max-age=3600");
    res.set("X-Robots-Tag", "noindex, follow");
    res.send(md);
  });

  router.get("/:slug", (req, res) => {
    const { page, redirectSlug } = findPageByParam(req.params.slug);
    if (redirectSlug) return res.redirect(301, `/wiki/${redirectSlug}`);
    if (!page) return res.status(404).render("404", { config, ...CTX });
    // Brouillons et articles programmés non encore publiés : admins seulement
    if (page.stage === 'draft' || (page.stage === 'scheduled' && (!page.publishAt || page.publishAt > new Date().toISOString()))) {
      if (!req.user || !req.user.isAdmin) return res.status(404).render("404", { config, ...CTX });
    }
    if (isOffForUser(page.tags, req.user)) return res.redirect("/wiki");
    incrementWikiViews(page.id, req.user ? req.user.id : null);
    const userId = req.user ? req.user.id : null;
    Object.assign(page, getUserReaction(userId, "wiki", page.id));
    mergePartnerReaction([page], req.user ? req.user.partnerId : null, "wiki");
    const allPages = filterOff(mergeUserReactions(
      getCachedPages(),
      userId, "wiki"
    ), req.user);
    const idx = allPages.findIndex((p) => p.id === page.id);
    const prevPage = idx > 0 ? { id: allPages[idx - 1].id, slug: allPages[idx - 1].slug, title: allPages[idx - 1].title } : null;
    const nextPage = idx < allPages.length - 1 ? { id: allPages[idx + 1].id, slug: allPages[idx + 1].slug, title: allPages[idx + 1].title } : null;
    const suggestions = getCachedSuggestions(page, allPages);
    const back = wikiBackTarget(req);
    const pageIsFavorite = req.user ? isFavorite(req.user.id, "wiki", page.id) : false;
    let userNote = "";
    try { userNote = req.user ? getUserNote(page.id, req.user.id) : ""; } catch (_) {}
    // Compteurs X|Y par tag (pages wiki | images galerie)
    const tagPageCounts = {};
    allPages.forEach((p) => p.tags.forEach((t) => { tagPageCounts[t] = (tagPageCounts[t] || 0) + 1; }));
    const tagImageCounts = getTagImageCounts();
    // Precharge l'image principale (meme condition que le hero cote vue) :
    // demarre son telechargement des le <head>, avant meme que le CSS/JS
    // n'aient fini de charger, au lieu d'attendre que le navigateur
    // decouvre le <img> en parsant le corps de la page.
    const heroFullAccess = req.user || !req.isFrenchVisitor;
    const heroImg = heroFullAccess && page.imagePaths && page.imagePaths.length
      ? res.locals.thumbUrl(page.imagePaths[0])
      : (!heroFullAccess && page.sfwImagePaths && page.sfwImagePaths.length
        ? res.locals.thumbUrl(page.sfwImagePaths[0]) : null);
    const exploreMode = req.query.explore === "1";
    const varianteGenreId = page.meta && page.meta.variante_genre_id ? Number(page.meta.variante_genre_id) : null;
    const variantePage = varianteGenreId ? getWikiPage(varianteGenreId) : null;
    const translationsEn = getTranslationsForEntity("wiki", page.id, "en");
    // Résoudre les auteurs pour l'affichage et le JSON-LD
    const pageAuthorMain = (page.meta && page.meta.author_main) ? getCodexAuthorBySlug(page.meta.author_main) : null;
    const pageAuthorsSecondary = (page.meta && Array.isArray(page.meta.authors_secondary))
      ? page.meta.authors_secondary.map((a) => {
          const found = getCodexAuthorBySlug(a.slug);
          return found ? { ...found, role: a.role } : null;
        }).filter(Boolean)
      : [];
    const aiNavPages = allPages.map((p) => ({ id: p.id, slug: p.slug || p.id, title: p.title }));
    // Poll communautaire
    const pollAggregate  = getCodexPollAggregate(page.id);
    const userPollVote   = userId ? getCodexPollUserVote(page.id, userId) : null;
    const pollToken      = req.cookies && req.cookies.poll_token ? req.cookies.poll_token : null;
    const anonAlreadyVoted = (!userId && pollToken)
      ? !!getCodexPollAnonVote(page.id, { browserToken: pollToken })
      : false;
    // Sexe du user connecté (pour pré-remplir le form)
    const userSex = req.user ? (req.user.sexe || '') : '';
    const OWNED_CATS = ['objets', 'tenues'];
    const userWikiStatus = (userId && OWNED_CATS.includes(page.category)) ? getUserWikiStatus(userId, page.id) : null;
    const isAdmin = req.user && req.user.isAdmin;
    const subPages = req.user ? getWikiSubPages(page.id) : [];
    const parentPages = getWikiParents(page.id);
    const parentPage = parentPages[0] || null;
    // Siblings : autres sous-cartes partageant au moins un parent avec la page courante
    const siblingPages = (req.user && parentPages.length) ? (() => {
      const seen = new Set([page.id]);
      const out = [];
      parentPages.forEach((pp) => {
        getWikiSubPages(pp.id).forEach((s) => {
          if (!seen.has(s.id)) { seen.add(s.id); out.push(s); }
        });
      });
      return out;
    })() : [];
    const partnerUser = (req.user && req.user.partnerId) ? getUserById(req.user.partnerId) : null;
    res.render("wiki-detail", { config, userWikiStatus, page, pages: allPages, suggestions, prevPage, nextPage, backHref: back.href, backLabel: back.label, isFavorite: pageIsFavorite, userNote, tagPageCounts, tagImageCounts, preloadImage: heroImg, ogImage: heroImg || null, exploreMode, variantePage: variantePage || null, translationsEn, pageAuthorMain, pageAuthorsSecondary, aiNavPages, pollAggregate, userPollVote, anonAlreadyVoted, userSex, subPages, parentPage: parentPage || null, parentPages, siblingPages, partnerUser, ...CTX });
  });

  // ── Sondage communautaire ─────────────────────────────────────────────────
  router.post("/:slug/poll", express.json(), (req, res) => {
    const { page } = findPageByParam(req.params.slug);
    if (!page) return res.status(404).json({ error: "not_found" });

    const userId   = req.user ? req.user.id : null;
    const isAnon   = !userId;
    const body     = req.body || {};

    // Sex : connecté → profil ; anonyme ou profil vide → corps de la requête
    const VALID_SEX = new Set(["femme", "homme", "autre", "nr"]);
    let sex = userId ? (req.user.sexe || "") : (body.sex || "");
    // Si connecté sans sexe renseigné, accepter celui soumis
    if (!VALID_SEX.has(sex)) sex = VALID_SEX.has(body.sex) ? body.sex : "nr";

    // Validation des réponses
    const toInt = (v) => (v === "1" || v === 1) ? 1 : (v === "0" || v === 0) ? 0 : null;
    const fa = toInt(body.fantasme);
    const pr = toInt(body.pratique);
    if (fa === null || pr === null) return res.status(400).json({ error: "incomplete" });
    if (pr === 1 && (toInt(body.pratique_recoit) === null || toInt(body.pratique_donne) === null)) {
      return res.status(400).json({ error: "incomplete" });
    }

    let ipHash = "", browserToken = "";
    if (isAnon) {
      const ip = req.ip || (req.connection && req.connection.remoteAddress) || "";
      ipHash = crypto.createHash("sha256").update(ip + "|" + page.id + "|" + _POLL_SALT).digest("hex").slice(0, 32);
      browserToken = (req.cookies && req.cookies.poll_token) || "";
      const existing = getCodexPollAnonVote(page.id, { ipHash, browserToken });
      if (existing) return res.json({ alreadyVoted: true, aggregate: getCodexPollAggregate(page.id) });
      if (!browserToken) browserToken = crypto.randomUUID();
    }

    const result = saveCodexPoll(page.id, {
      userId,
      sex,
      ageRange: isAnon ? (body.age_range || "") : "",
      fantasme: fa,
      pratique: pr,
      pratiqueRecoit: toInt(body.pratique_recoit),
      pratiqueDonne:  toInt(body.pratique_donne),
      ipHash,
      browserToken,
      isAnonymous: isAnon ? 1 : 0,
    });

    if (isAnon && result === "created") {
      res.cookie("poll_token", browserToken, { httpOnly: true, maxAge: 365 * 24 * 60 * 60 * 1000, sameSite: "lax" });
    }
    return res.json({ success: true, result, aggregate: getCodexPollAggregate(page.id) });
  });

  router.get("/:id/edit", requireAdmin, (req, res) => {
    const { page: pageByParam } = findPageByParam(req.params.id);
    const page = pageByParam;
    const id = page ? page.id : null;
    if (!page) return res.redirect("/wiki");
    const pages = sortedPages();
    const allTags = getAllTags(pages);
    const returnTo = safeReturnTo(req.get("referer"), `/wiki/${page.slug || id}`);
    const editLang = req.query.editLang === "en" ? "en" : "fr";
    const translations = editLang === "en" ? getTranslationsForEntity("wiki", id, "en") : {};
    const codexAuthors = listCodexAuthors();
    // Résoudre l'auteur principal pour l'affichage dans le formulaire (nom)
    const codexAuthorMain = page.meta && page.meta.author_main ? getCodexAuthorBySlug(page.meta.author_main) : null;
    const parentPages = getWikiParents(page.id);
    const parentPage = parentPages[0] || null;
    // Pas de cache pour le formulaire d'édition : empêche la restauration bfcache
    // qui ramènerait l'état pré-saisie si l'utilisateur revient en arrière.
    res.set("Cache-Control", "no-store");
    res.render("wiki-form", { config, page, pages, allTags, returnTo, editLang, translations, codexAuthors, codexAuthorMain, parentPage: parentPage || null, parentPages, publishAtParis: utcIsoToParisLocal(page.publishAt), ...CTX });
  });

  router.post("/:id", requireAdmin, upload.any(), sanitizeUploadsMiddleware, (req, res) => {
    const { page: existing } = findPageByParam(req.params.id);
    if (!existing) return res.redirect("/wiki");
    const id = existing.id;

    // Mode traduction EN : sauvegarde uniquement les champs traduits.
    if (req.body._editLang === "en") {
      setTranslation("wiki", id, "title", "en", String(req.body.title || "").trim());
      setTranslation("wiki", id, "content", "en", String(req.body.content || "").trim());
      setTranslation("wiki", id, "meta_scenario", "en", String(req.body.meta_scenario || "").trim());
      setTranslation("wiki", id, "meta_orce_content", "en", String(req.body.meta_orce_content || "").trim());
      setTranslation("wiki", id, "meta_infos_utiles", "en", String(req.body.meta_infos_utiles || "").trim());
      return res.redirect(`/wiki/${existing.slug || id}`);
    }

    const title    = String(req.body.title || "").trim() || existing.title;
    const category = normalizeCategory(req.body.category);
    const content  = String(req.body.content || "").trim();
    let tags       = parseTags(req.body.tags);
    const owned    = req.body.owned === "on";

    const files = req.files || [];
    files.forEach((f) => generateThumb(`/uploads/wiki/${f.filename}`));
    const newImgFiles = files.filter((f) => f.fieldname === "images");
    const bodyWithVarianteImgs = injectVarianteImages(req.body, files);
    const meta = parseMeta(category, bodyWithVarianteImgs);
    const { imagePaths, secondary_image_paths, positional_images, sfwImagePaths } =
      parseImagesMeta(req.body, existing.imagePaths, newImgFiles);
    meta.secondary_image_paths = secondary_image_paths;
    meta.positional_images     = positional_images;
    meta.secondary_configured  = true;
    const scenImgFile = files.find((f) => f.fieldname === "scenario_image");
    if (scenImgFile) meta.scenario_image = `/uploads/wiki/${scenImgFile.filename}`;
    if (meta.orce_name) tags = [...new Set([...tags, meta.orce_name])];
    const extraCategories = arr(req.body.extra_categories).filter((k) => CATEGORY_KEYS.includes(k) && k !== category);
    const enrichedTags = autoEnrichTags(tags, title, meta.termes_derives || []);
    const parody = normalizeParody(String(req.body.parody || ""));
    const subParody = normalizeParody(String(req.body.sub_parody || ""));
    const cardSummary = req.body.card_summary !== undefined ? String(req.body.card_summary || '').trim() : undefined;
    const stage = ['published', 'draft', 'scheduled'].includes(req.body.stage) ? req.body.stage : undefined;
    const _rawPat2 = String(req.body.publish_at || '').trim();
    const publishAt = stage === 'scheduled' ? parisLocalToUtcIso(_rawPat2) : (stage ? null : undefined);
    updateWikiPage(id, { title, category, content, tags: enrichedTags, imagePaths, sfwImagePaths, owned, meta, extraCategories, parody, subParody, cardSummary: cardSummary || null, stage, publishAt });
    if (req.body.parent_ids !== undefined) {
      const parentIds = String(req.body.parent_ids || '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0).slice(0, 3);
      setWikiParents(id, parentIds);
    }
    invalidateSfwSet();
    invalidateWikiCache();
    syncPageGalleryImages(id, title, imagePaths, meta, existing.title.trim().toLowerCase());
    // Update slug if provided and different from current
    let finalSlug = existing.slug;
    if (req.body.meta_slug && req.body.meta_slug.trim() !== existing.slug) {
      const newSlug = updateWikiPageSlug(id, req.body.meta_slug.trim());
      if (newSlug) finalSlug = newSlug;
    }
    if (req.headers['x-save-fetch'] === '1') {
      const finalStage = stage || existing.stage || 'published';
      return res.json({ ok: true, slug: finalSlug || String(id), stage: finalStage, publishAt: publishAt !== undefined ? publishAt : existing.publishAt });
    }
    res.redirect(safeReturnTo(req.body._returnTo, `/wiki/${finalSlug || id}`));
  });

  // ── Liens entre pages wiki ─────────────────────────
  router.get("/:id/page-links", (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.json({ links: [], backlinks: [] });
    res.json({ links: getWikiPageLinks(id), backlinks: getWikiBacklinks(id) });
  });

  router.post("/:id/page-links", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const linked = Number(req.body.linked_page_id);
    if (!Number.isInteger(id) || !Number.isInteger(linked)) return res.status(400).json({ ok: false });
    addWikiPageLink(id, linked);
    res.json({ ok: true });
  });

  router.delete("/:id/page-links", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const linked = Number(req.body.linked_page_id);
    if (!Number.isInteger(id) || !Number.isInteger(linked)) return res.status(400).json({ ok: false });
    removeWikiPageLink(id, linked);
    res.json({ ok: true });
  });

  // ── Wishlist d'achat ────────────────────────────────
  router.get("/:id/wishlist", requireUser, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.json({ urls: [] });
    res.json({ urls: getWishlistForPage(req.user.id, id) });
  });

  router.post("/:id/wishlist", requireUser, (req, res) => {
    const id = Number(req.params.id);
    const url = String(req.body.link_url || "").trim();
    if (!Number.isInteger(id) || !url) return res.status(400).json({ ok: false });
    addWishlistItem(req.user.id, id, url);
    res.json({ ok: true });
  });

  router.delete("/:id/wishlist", requireUser, (req, res) => {
    const id = Number(req.params.id);
    const url = String(req.body.link_url || "").trim();
    if (!Number.isInteger(id) || !url) return res.status(400).json({ ok: false });
    removeWishlistItem(req.user.id, id, url);
    res.json({ ok: true });
  });

  // ── Statut achat par carte (possède / souhaite) ─────────
  router.get("/:id/buy-status", requireUser, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.json({ statuses: {} });
    res.json({ statuses: getBuyStatuses(req.user.id, id) });
  });

  router.post("/:id/buy-status", requireUser, (req, res) => {
    const id = Number(req.params.id);
    const url = String(req.body.link_url || "__unlisted__").trim();
    const status = String(req.body.status || "").trim();
    if (!Number.isInteger(id) || !['possede','souhaite'].includes(status)) return res.status(400).json({ ok: false });
    setBuyStatus(req.user.id, id, url, status);
    res.json({ ok: true });
  });

  router.delete("/:id/buy-status", requireUser, (req, res) => {
    const id = Number(req.params.id);
    const url = String(req.body.link_url || "__unlisted__").trim();
    if (!Number.isInteger(id)) return res.status(400).json({ ok: false });
    clearBuyStatus(req.user.id, id, url);
    res.json({ ok: true });
  });

  // ── Associations questions ──────────────────────────
  // Sens inverse : depuis une question du quizz, quelles pages wiki y sont
  // déjà liées (utilisé par le bouton "?" sur les questions).
  router.get("/question-links/lookup", requireAdmin, (req, res) => {
    const sectionKey = String(req.query.section_key || "");
    const questionId = String(req.query.question_id || "");
    if (!sectionKey || !questionId) return res.json([]);
    const pages = getPagesForQuestion(sectionKey, questionId);
    res.json(pages.map((p) => ({ id: p.id, title: p.title, category: p.category })));
  });

  router.get("/:id/question-links", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.json([]);
    const links = getWikiQuestionLinks(id);
    const enriched = links.map((l) => {
      const found = ALL_QUESTIONS.find((x) => x.section_key === l.section_key && x.question_id === l.question_id);
      return {
        section_key:    l.section_key,
        section_index:  config.sections.findIndex((s) => s.key === l.section_key),
        section_title:  found ? found.section_title  : l.section_key,
        question_id:    l.question_id,
        question_text:  found ? found.question_text  : l.question_id,
      };
    });
    res.json(enriched);
  });

  router.post("/:id/question-links", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ ok: false });
    const section_key = String(req.body.section_key || "");
    const question_id = String(req.body.question_id || "");
    if (!section_key || !question_id) return res.status(400).json({ ok: false });
    if (!ALL_QUESTIONS.some((q) => q.section_key === section_key && q.question_id === question_id)) {
      return res.status(400).json({ ok: false });
    }
    addWikiQuestionLink(id, section_key, question_id);
    res.json({ ok: true });
  });

  router.delete("/:id/question-links", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ ok: false });
    const section_key = String(req.body.section_key || "");
    const question_id = String(req.body.question_id || "");
    if (!section_key || !question_id) return res.status(400).json({ ok: false });
    if (!ALL_QUESTIONS.some((q) => q.section_key === section_key && q.question_id === question_id)) {
      return res.status(400).json({ ok: false });
    }
    removeWikiQuestionLink(id, section_key, question_id);
    res.json({ ok: true });
  });

  router.post("/:id/react", requireUserJson, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ ok: false });
    if (!userActionAllowed(req.user.id)) return res.status(429).json({ ok: false, error: "rate_limited" });
    const rawRating = req.body.rating;
    const rating = rawRating !== undefined ? Math.max(0, Math.min(5, Math.round(Number(rawRating)))) : undefined;
    if (rawRating !== undefined && isNaN(Number(rawRating))) return res.status(400).json({ ok: false });
    const { flame, interested, readLater, hidden, practiced } = req.body;
    reactWikiPage(id, req.user.id, { rating, flame, interested, readLater, hidden, practiced });
    // J'adore = favori : synchro avec la table favorites
    if (flame) addFavorite(req.user.id, "wiki", id);
    else removeFavorite(req.user.id, "wiki", id);
    // Lootbox : toutes les 5 notes (wiki + galerie + bd confondus) + paliers
    if (rating !== undefined) {
      const total = countUserRatingsTotal(req.user.id);
      checkAndGrantActionLootbox(req.user.id, "notes", total, 5);
      checkAndGrantNoteMilestones(req.user.id, total);
    }
    res.json({ ok: true });
  })

  router.post("/:id/status", requireUserJson, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ ok: false });
    const status = String(req.body.status || '');
    if (status && status !== 'posséde' && status !== 'souhaite') return res.status(400).json({ ok: false });
    setUserWikiStatus(req.user.id, id, status);
    res.json({ ok: true, status: status || null });
  });;

  // Toggle SFW sur une image : ajoute/retire le chemin de sfw_image_paths
  router.post("/:id/sfw-image", requireAdmin, express.json(), (req, res) => {
    const { page } = findPageByParam(req.params.id);
    if (!page) return res.status(404).json({ ok: false });
    const src = String(req.body.src || "").trim();
    if (!src || !page.imagePaths.includes(src)) return res.status(400).json({ ok: false });
    const sfw = new Set(page.sfwImagePaths || []);
    const isSfw = sfw.has(src);
    if (isSfw) sfw.delete(src); else sfw.add(src);
    const newSfwPaths = Array.from(sfw);
    setWikiPageSfwPaths(page.id, newSfwPaths);
    // Sync ↔ gallery : mettre à jour la colonne safe de l'entrée gallery_images correspondante
    const galImg = listGalleryImages().find((g) => g.imagePaths.includes(src));
    if (galImg) updateGalleryImage(galImg.id, { safe: !isSfw });
    res.json({ ok: true, sfw: !isSfw });
  });

  router.post("/:id/maturity", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ ok: false });
    const level = Math.max(0, Math.min(5, Math.round(Number(req.body.level))));
    setWikiPageMaturity(id, level);
    res.json({ ok: true, maturity: level });
  });

  router.post("/:id/note", requireUserJson, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ ok: false });
    if (!userActionAllowed(req.user.id)) return res.status(429).json({ ok: false, error: "rate_limited" });
    const content = String(req.body.content || "").slice(0, 10000);
    setUserNote(id, req.user.id, content);
    res.json({ ok: true });
  });

  router.post("/:id/delete", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    let cat = "";
    if (Number.isInteger(id)) {
      const page = getWikiPage(id);
      cat = page ? page.category : "";
      deleteWikiPage(id);
      invalidateWikiCache();
    }
    res.redirect(cat ? `/wiki/categorie/${cat}` : "/wiki");
  });

  router.use((err, req, res, next) => {
    if (!err) return next();
    console.error("[wiki] erreur route", req.method, req.originalUrl, err.stack || err.message || err);
    if (req.headers['x-save-fetch'] === '1') {
      return res.status(500).json({ ok: false, error: err.message || String(err) });
    }
    res.redirect("/wiki");
  });

  return router;
}

buildWikiRouter.CATEGORIES = CATEGORIES;
buildWikiRouter.invalidateWikiCache = invalidateWikiCache;
module.exports = buildWikiRouter;
