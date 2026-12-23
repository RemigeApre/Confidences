/**
 * src/config/categories.js
 * ─────────────────────────────────────────────────────────────────────────────
 * SOURCE UNIQUE DE VÉRITÉ pour les catégories du Codex et leurs hues CSS.
 *
 * Pour changer la couleur d'une catégorie sur tout le site :
 *   → modifier le champ `hue` ici. C'est tout.
 *
 * Pour ajouter une catégorie :
 *   → l'ajouter dans WIKI_CATEGORIES (et dans la DB si besoin).
 *
 * Les champs desc / seoTitle / seoDesc sont utilisés uniquement par wiki.js
 * (pages codex). Les autres modules (galerie, couple, favoris) ignorent ces
 * champs : ils ne consomment que key, label, hue.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const WIKI_CATEGORIES = [
  {
    key: "position", label: "Positions", hue: 318,
    desc: "Postures, Kama-sutra et toutes leurs variantes.",
    seoTitle: "Positions sexuelles illustrées : toutes les variantes — Codex",
    seoDesc:  "Découvrez les positions sexuelles illustrées du Codex Confidence : missionnaire, levrette, 69, Kama-sutra et bien d'autres variantes expliquées.",
  },
  {
    key: "lieux", label: "Lieux", hue: 108,
    desc: "Endroits, contextes et ambiances où se déroule l\u2019action.",
    seoTitle: "Lieux et contextes érotiques : où faire l'amour — Codex",
    seoDesc:  "Explorez les lieux et contextes érotiques du Codex Confidence : en voiture, en plein air, en public et tous les endroits qui pimentent les relations.",
  },
  {
    key: "partenaires", label: "Partenaires", hue: 212,
    desc: "Nature et nombre de partenaires : solo, duo, trio\u2026",
    seoTitle: "Dynamiques sexuelles : solo, duo, trio et plus — Codex",
    seoDesc:  "Toutes les dynamiques de couple et de groupe en sexualité : solos, duos, trios et configurations plus larges, illustrées et expliquées sans jugement.",
  },
  {
    key: "jeu_de_role", label: "Scénarios", hue: 52,
    desc: "Jeux de rôle, scénarios joués, personnages et ambiances.",
    seoTitle: "Jeux de rôle et scénarios érotiques : idées et guides — Codex",
    seoDesc:  "Explorez les jeux de rôle et scénarios érotiques illustrés du Codex Confidence : infirmière, prof, uniforme, fantaisie et bien d'autres idées.",
  },
  {
    key: "tenues", label: "Tenues", hue: 168,
    desc: "Lingerie, costumes et tout ce qui se porte.",
    seoTitle: "Lingerie et tenues érotiques : idées et guides — Codex",
    seoDesc:  "Toutes les tenues érotiques du Codex Confidence : lingerie, bas et collants, costumes et accessoires pour pimenter la vie intime, illustrés et expliqués.",
  },
  {
    key: "objets", label: "Objets", hue: 26,
    desc: "Sex-toys, godes, liens et accessoires hors tenues.",
    seoTitle: "Sex-toys et objets érotiques : guide illustré complet — Codex",
    seoDesc:  "Guide complet des sex-toys et objets érotiques du Codex Confidence : vibromasseurs, godes, menottes, BDSM et accessoires illustrés avec conseils d'utilisation.",
  },
  {
    key: "pratique", label: "Pratiques", hue: 358,
    desc: "Domination, BDSM, Bondage et pratiques sexuelles.",
    seoTitle: "Pratiques sexuelles illustrées : guide complet — Codex",
    seoDesc:  "Toutes les pratiques sexuelles du Codex Confidence : fellation, cunnilingus, BDSM, bondage, anilingus et bien d'autres, illustrées et expliquées sans tabou.",
  },
  {
    key: "fantasmes", label: "Fantasmes", hue: 280,
    desc: "Tout ce qui ne trouve pas de catégorie spécifique — le reste.",
    seoTitle: "Fantasmes érotiques : explorer et comprendre ses désirs — Codex",
    seoDesc:  "Explorez les fantasmes érotiques du Codex Confidence : exhibitionnisme, voyeurisme, domination, soumission et tous les désirs illustrés sans jugement.",
  },
  {
    key: "biologie", label: "Biologie", hue: 240,
    desc: "Biologie reproductive humaine \u2014 anatomie, physiologie et cycles.",
    seoTitle: "Biologie sexuelle humaine : anatomie et physiologie — Codex",
    seoDesc:  "Encyclopédie de biologie sexuelle du Codex Confidence : anatomie des organes génitaux, cycles hormonaux, physiologie du plaisir et de la reproduction.",
  },
];

// Catégorie générique présente dans galerie/couple/favoris mais pas dans le codex
const CAT_AUTRE = { key: "autre", label: "Autre", hue: 220 };

// Catégories pour la galerie, les couples et les favoris
// (identiques au codex sauf : pas de "biologie", ajout de "autre")
const GALLERY_CATEGORIES = [
  ...WIKI_CATEGORIES.filter(c => c.key !== "biologie"),
  CAT_AUTRE,
];

// Maps clé→catégorie pour lookup O(1)
const WIKI_CAT_MAP     = Object.fromEntries(WIKI_CATEGORIES.map(c => [c.key, c]));
const GALLERY_CAT_MAP  = Object.fromEntries(GALLERY_CATEGORIES.map(c => [c.key, c]));

module.exports = {
  WIKI_CATEGORIES,
  GALLERY_CATEGORIES,
  WIKI_CAT_MAP,
  GALLERY_CAT_MAP,
  CAT_AUTRE,
};
