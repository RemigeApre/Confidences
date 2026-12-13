const path = require("path");
const fs = require("fs");
const express = require("express");
const multer = require("multer");
const {
  listGalleryImages,
  getGalleryImage,
  insertGalleryImage,
  updateGalleryImage,
  reactGalleryImage,
  deleteGalleryImage,
  listGalleryAuthors,
  listGalleryParodies,
  updateGalleryImageMeta,
  listWikiPages,
  getWikiPage,
  listFavoriteRows,
  logGalleryView,
  mergeUserReactions,
  mergePartnerReaction,
  excludeHidden,
  getUserReaction,
  createSeries,
  deleteSeries,
  updateSeriesTitle,
  listSeries,
  getSeries,
  getSeriesImages,
  getImageSeries,
  getSeriesNav,
  addToSeries,
  removeFromSeries,
  reorderSeries,
  getSeriesMapForIds,
  listUnexploredGalleryImages,
  listBlacklistedTags,
  listAllParodies,
  listProtagonistes,
  normalizeParody,
  getGalleryLinks,
  setGalleryLinks,
  getNouvelleById,
  listNouvelles,
  checkAndGrantActionLootbox,
  checkAndGrantNoteMilestones,
  countUserRatingsTotal,
  getTranslationsForEntity,
  setTranslation,
  updateWikiPage,
  setWikiPageSfwPaths,
  invalidateSfwSet,
  getTagsGroupedByCategory,
  groupTagListByCategory,
} = require("../db");
const { requireUser, requireUserJson, requireAdmin } = require("../auth");
const { generateThumb, deleteThumb } = require("../thumbs");
const { filterOff, specialTagOf, isOffForUser } = require("../specialContent");
const { sanitizeUploadsMiddleware } = require("../strip-exif");

const CATEGORIES = [
  { key: "position",    label: "Positions",   hue: 270 },
  { key: "lieux",       label: "Lieux",       hue: 140 },
  { key: "partenaires", label: "Partenaires", hue: 210 },
  { key: "jeu_de_role", label: "Scénarios",   hue:  38 },
  { key: "tenues",      label: "Tenues",      hue: 175 },
  { key: "objets",      label: "Objets",      hue:  28 },
  { key: "pratique",    label: "Pratiques",   hue:   5 },
  { key: "fantasmes",   label: "Fantasmes",   hue: 330 },
  { key: "autre",       label: "Autre",       hue: 220 },
];
const CAT_MAP = {};
CATEGORIES.forEach((c) => { CAT_MAP[c.key] = c; });

const uploadsDir = path.join(__dirname, "..", "..", "data", "uploads", "gallery");
fs.mkdirSync(uploadsDir, { recursive: true });

const ALLOWED_EXT = { "image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif", "image/webp": ".webp" };

const upload = multer({
  storage: multer.diskStorage({
    destination: uploadsDir,
    filename(req, file, cb) {
      const ext = ALLOWED_EXT[file.mimetype] || "";
      cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
    },
  }),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter(req, file, cb) {
    cb(null, Object.prototype.hasOwnProperty.call(ALLOWED_EXT, file.mimetype));
  },
});

// Trouve l'entrée gallery_images dont image_paths contient une src donnée
function findImageBySrc(src, galleryImages) {
  return galleryImages.find(function(g) {
    return g.imagePaths && g.imagePaths.indexOf(src) !== -1;
  }) || null;
}

function normalizeTag(t) {
  return String(t).toLowerCase().trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}
function tagKey(t) { return normalizeTag(t).replace(/-/g, ''); }
function parseTags(raw) {
  const seen = new Set();
  return String(raw || "").split(/[,;]+/).map(normalizeTag).filter((t) => {
    if (!t) return false;
    const k = tagKey(t);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// La catégorie est optionnelle pour une image de galerie (contrairement au
// wiki) : une chaîne vide veut dire "pas de catégorie", pas "autre".
function normalizeCategory(value) {
  return CATEGORIES.some((c) => c.key === value) ? value : "";
}

// Fusionne la case a cocher "Marquer Ultra" du formulaire avec les tags
// tapes a la main, sans jamais faire de doublon.
function applyUltraCheckbox(tags, checked) {
  const has = tags.some((t) => t.toLowerCase() === "ultra");
  if (checked && !has) return [...tags, "ultra"];
  if (!checked && has) return tags.filter((t) => t.toLowerCase() !== "ultra");
  return tags;
}

function unlinkFiles(paths) {
  (paths || []).forEach((p) => {
    try { fs.unlinkSync(path.join(uploadsDir, path.basename(p))); } catch (_) {}
    deleteThumb(p);
  });
}

// Une page wiki avec plusieurs photos ne fait plus qu'une seule entrée
// (album) dans la galerie, au lieu d'une carte par image.
function buildItems(galleryImages, wikiPages) {
  // Pages déjà couvertes par un enregistrement gallery lié → pas de doublon
  const linkedPageIds = new Set(galleryImages.filter((g) => g.wikiPageId).map((g) => g.wikiPageId));
  // Chemins déjà couverts par une fiche gallery (même si wikiPageId est null)
  const linkedImagePaths = new Set(galleryImages.flatMap((g) => g.imagePaths));

  const wikiItems = [];
  wikiPages.forEach((page) => {
    // Images principales : une carte par image (destackées)
    if (page.imagePaths && page.imagePaths.length && !linkedPageIds.has(page.id)) {
      page.imagePaths.forEach((imgPath) => {
        if (linkedImagePaths.has(imgPath)) return; // déjà dans gallery_images
        wikiItems.push({
          type: "wiki",
          id: null,
          wikiPageId: page.id,
          imagePaths: [imgPath],
          title: page.title,
          category: page.category,
          tags: page.tags,
          notes: "",
          rating: page.rating || 0,
          flame: !!page.flame,
          interested: !!page.interested,
          date: page.updatedAt,
        });
      });
    }
    // Images de variantes/sous-variantes et de scénario : plus synthétisées
    // ici, elles ont désormais leur propre fiche gallery_images (voir
    // syncExtraGalleryImages dans routes/wiki.js), donc déjà présentes dans
    // galleryItems ci-dessous — les resynthétiser ferait un doublon.
  });

  const galleryItems = galleryImages.map((img) => ({
    type: "gallery",
    id: img.id,
    wikiPageId: img.wikiPageId,
    imagePaths: img.imagePaths,
    title: img.title,
    category: img.category,
    tags: img.tags,
    notes: img.notes,
    rating: img.rating,
    flame: img.flame,
    interested: img.interested,
    partnerReaction: img.partnerReaction || null,
    processed: !!img.processed,
    titleVisible: !!img.titleVisible,
    author: img.author || "",
    parody: img.parody || "",
    subParody: img.subParody || "",
    protagonistIds: img.protagonistIds || [],
    safe: !!img.safe,
    date: img.createdAt,
  }));

  return [...galleryItems, ...wikiItems].sort((a, b) => b.date.localeCompare(a.date));
}

function getCtx(user) {
  const userId = user ? user.id : null;
  const partnerId = user ? user.partnerId : null;
  const wikiPages = excludeHidden(mergeUserReactions(listWikiPages(), userId, "wiki"));
  const galleryImages = mergePartnerReaction(excludeHidden(mergeUserReactions(listGalleryImages(), userId, "gallery")), partnerId, "gallery");
  const items = filterOff(buildItems(galleryImages, wikiPages), user);
  const tagTotalCounts = {};
  items.forEach((item) => {
    item.tags.forEach((t) => { tagTotalCounts[t] = (tagTotalCounts[t] || 0) + 1; });
  });
  const allTags = Array.from(new Set(items.flatMap((i) => i.tags)))
    .sort((a, b) => {
      const diff = (tagTotalCounts[b] || 0) - (tagTotalCounts[a] || 0);
      return diff !== 0 ? diff : a.localeCompare(b, "fr");
    });
  return { items, allTags };
}

function buildGalleryRouter(config) {
  const router = express.Router();

  router.get("/", (req, res) => {
    // Hors de France (voir req.isFrenchVisitor, src/geo.js), un visiteur
    // anonyme voit tout comme un compte connecté ; en France, inchangé :
    // seules les images marquées "safe" sans compte.
    const canSeeAll = !!req.user || !req.isFrenchVisitor;
    const { items: rawItems, allTags: rawAllTags } = getCtx(req.user);
    const items = canSeeAll ? rawItems : rawItems.filter((i) => i.safe);
    const allTags = canSeeAll ? rawAllTags : Array.from(new Set(items.flatMap((i) => i.tags))).sort((a, b) => a.localeCompare(b, "fr"));
    const tagImageCounts = {};
    items.forEach((item) => {
      item.tags.forEach((t) => { tagImageCounts[t] = (tagImageCounts[t] || 0) + 1; });
    });
    const favoriteGalleryIds = req.user ? listFavoriteRows(req.user.id)
      .filter((r) => r.item_type === "gallery")
      .map((r) => r.item_id) : [];
    const topTags = allTags.slice(0, 20);
    const groupedTags = groupTagListByCategory(allTags);
    const galleryIds = items.filter((i) => i.id).map((i) => i.id);
    const seriesMap = galleryIds.length ? getSeriesMapForIds(galleryIds) : {};
    const allParodies = listAllParodies();
    const allProtagonists = listProtagonistes();
    res.render("gallery", { config, items, allTags, groupedTags, topTags, categories: CATEGORIES, favoriteGalleryIds, tagImageCounts, seriesMap, allParodies, allProtagonists });
  });

  // Chaque image est sa propre fiche, jamais regroupées automatiquement —
  // même en sélectionnant plusieurs fichiers d'un coup dans ce formulaire,
  // chacun devient une fiche indépendante (notable/masquable/collectionnable
  // séparément). Le seul regroupement possible reste manuel et explicite,
  // via les Séries (voir /galerie/series) — jamais automatique à l'upload.
  router.post("/", requireAdmin, upload.array("images", 30), sanitizeUploadsMiddleware, (req, res) => {
    const files = req.files || [];
    if (!files.length) return res.redirect("/galerie");
    const title = String(req.body.title || "").trim();
    const category = normalizeCategory(req.body.category);
    const tags = parseTags(req.body.tags);
    const notes = String(req.body.notes || "").trim();
    const author = String(req.body.author || "").trim();
    const parody = normalizeParody(String(req.body.parody || ""));
    const subParody = normalizeParody(String(req.body.sub_parody || ""));
    const protagonistIds = [].concat(req.body.protagonist_ids || []).map(Number).filter(Number.isInteger);
    files.forEach((f) => {
      const p = `/uploads/gallery/${f.filename}`;
      generateThumb(p);
      insertGalleryImage({ imagePaths: [p], title, tags, notes, category, author, parody, subParody, protagonistIds });
    });
    res.redirect("/galerie");
  });

  // ── Actions groupées : sélectionner plusieurs cartes de galerie
  // (jamais les images issues du wiki) pour les taguer/supprimer d'un coup.
  // Placé avant "/:id" pour ne pas être confondu avec un identifiant.
  router.post("/bulk", requireAdmin, (req, res) => {
    const ids = [].concat(req.body.ids || []).map(Number).filter(Number.isInteger);
    const action = String(req.body.action || "");
    if (!ids.length) return res.json({ ok: false });

    if (action === "delete") {
      ids.forEach((id) => {
        const image = getGalleryImage(id);
        if (!image) return;
        unlinkFiles(image.imagePaths);
        deleteGalleryImage(id);
      });
    } else if (action === "ultra-on" || action === "ultra-off") {
      ids.forEach((id) => {
        const image = getGalleryImage(id);
        if (!image) return;
        const tags = applyUltraCheckbox(image.tags, action === "ultra-on");
        updateGalleryImage(id, {
          title: image.title,
          category: image.category,
          tags,
          notes: image.notes,
          imagePaths: image.imagePaths,
          wikiPageId: image.wikiPageId,
        });
      });
    } else {
      return res.json({ ok: false });
    }
    res.json({ ok: true });
  });

  // Métadonnées d'une image galerie par son src (pour le lightbox)
  router.get("/image-meta", function(req, res) {
    var img = null;
    if (req.query.id) {
      img = getGalleryImage(Number(req.query.id));
    } else if (req.query.src) {
      img = findImageBySrc(String(req.query.src), listGalleryImages());
    }
    if (!img) return res.json(null);
    var links = getGalleryLinks(img.id).map(function(l) {
      return { type: l.link_type, id: l.linked_id, label: l.label };
    });
    res.json({ id: img.id, tags: img.tags, author: img.author, parody: img.parody, subParody: img.subParody, protagonistIds: img.protagonistIds || [], protagonistEvos: img.protagonistEvos || {}, links });
  });

  router.post("/image-meta", requireAdmin, express.json(), function(req, res) {
    var id = Number(req.body.id);
    if (!id) return res.json({ ok: false });
    var tags          = [].concat(req.body.tags || []).filter(Boolean);
    var author        = String(req.body.author || "").trim();
    var parody        = normalizeParody(String(req.body.parody || ""));
    var subParody     = normalizeParody(String(req.body.sub_parody || ""));
    var title         = req.body.title !== undefined ? String(req.body.title).trim() : undefined;
    var notes         = req.body.notes !== undefined ? String(req.body.notes).trim() : undefined;
    var protagonistIds = req.body.protagonist_ids !== undefined
      ? [].concat(req.body.protagonist_ids).map(Number).filter(Boolean)
      : undefined;
    var protagonistEvos = req.body.protagonist_evos !== undefined
      ? (typeof req.body.protagonist_evos === "object" && !Array.isArray(req.body.protagonist_evos) ? req.body.protagonist_evos : {})
      : undefined;
    var aiSuspected = req.body.ai_suspected !== undefined ? !!req.body.ai_suspected : undefined;
    updateGalleryImageMeta(id, { tags, author, parody, subParody, title, notes, protagonistIds, protagonistEvos, aiSuspected });
    if (req.body.gallery_links !== undefined) {
      var links = req.body.gallery_links;
      if (!Array.isArray(links)) { try { links = JSON.parse(links); } catch (_) { links = []; } }
      setGalleryLinks(id, links);
    }
    res.json({ ok: true });
  });

  // Autocomplete auteurs
  router.get("/autocomplete/authors", function(req, res) {
    var q = String(req.query.q || "").toLowerCase();
    var all = listGalleryAuthors();
    res.json(q ? all.filter(function(a) { return a.toLowerCase().indexOf(q) !== -1; }) : all);
  });

  // Autocomplete parodies
  router.get("/autocomplete/parodies", function(req, res) {
    var q = String(req.query.q || "").toLowerCase();
    var all = listAllParodies();
    res.json(q ? all.filter(function(a) { return a.toLowerCase().indexOf(q) !== -1; }) : all);
  });

  // ── Import groupé ─────────────────────────────────
  router.get("/batch", requireAdmin, (req, res) => {
    const { allTags } = getCtx(req.user);
    const authors  = listGalleryAuthors();
    const parodies = listGalleryParodies();
    res.render("gallery-batch", { config, allTags, authors, parodies, categories: CATEGORIES });
  });

  router.post("/batch", requireAdmin, upload.any(), sanitizeUploadsMiddleware, (req, res) => {
    const imgFiles = (req.files || []).filter((f) => f.fieldname === "images");
    if (!imgFiles.length) return res.redirect("/galerie/batch");

    const commonTags     = parseTags(req.body.common_tags);
    const commonCategory = normalizeCategory(req.body.common_category);
    const commonAuthor   = String(req.body.common_author  || "").trim();
    const commonParody   = normalizeParody(String(req.body.common_parody  || ""));
    const commonSubParody = normalizeParody(String(req.body.common_sub_parody || ""));

    let batchMeta = {};
    try { batchMeta = JSON.parse(req.body.batch_meta || "{}"); } catch {}
    const groups   = Array.isArray(batchMeta.groups)     ? batchMeta.groups     : [];
    const fileGrps = Array.isArray(batchMeta.fileGroups) ? batchMeta.fileGroups : [];

    imgFiles.forEach((file, idx) => {
      const p = `/uploads/gallery/${file.filename}`;
      generateThumb(p);

      const assignedIds = Array.isArray(fileGrps[idx]) ? fileGrps[idx] : [];
      let finalTags     = [...commonTags];
      let finalCategory = commonCategory;
      let finalAuthor   = commonAuthor;

      assignedIds.forEach((gid) => {
        const g = groups.find((gr) => gr.id === gid);
        if (!g) return;
        finalTags     = [...new Set([...finalTags, ...parseTags(g.extraTags || "")])];
        if (g.category) finalCategory = normalizeCategory(g.category);
        if (g.author)   finalAuthor   = String(g.author).trim();
      });

      insertGalleryImage({
        imagePaths: [p],
        title:       "",
        tags:        finalTags,
        notes:       "",
        category:    finalCategory,
        wikiPageId:  null,
        author:      finalAuthor,
        parody:      commonParody,
        subParody:   commonSubParody,
      });
    });

    res.redirect("/galerie");
  });

  // ── Séries d'images ──────────────────────────────
  // Navigation : retourne prev/next pour galleryId dans une série donnée
  router.get("/series-nav", (req, res) => {
    const galleryId = Number(req.query.galleryId);
    const seriesId  = Number(req.query.seriesId);
    if (!galleryId || !seriesId) return res.json(null);
    const nav = getSeriesNav(galleryId, seriesId);
    res.json(nav || null);
  });

  // Liste des séries (page admin)
  router.get("/series", requireAdmin, (req, res) => {
    const series = listSeries().map((s) => {
      const members = getSeriesImages(s.id);
      return { ...s, count: members.length };
    });
    res.render("gallery-series", { config, series });
  });

  // Créer une nouvelle série
  router.post("/series", requireAdmin, express.urlencoded({ extended: false }), (req, res) => {
    const title = String(req.body.title || "").trim();
    if (!title) return res.redirect("/galerie/series");
    createSeries(title);
    res.redirect("/galerie/series");
  });

  // Détail d'une série (membres + réordonnancement)
  router.get("/series/:sid", requireAdmin, (req, res) => {
    const sid = Number(req.params.sid);
    const series = getSeries(sid);
    if (!series) return res.redirect("/galerie/series");
    const members = getSeriesImages(sid);
    res.render("gallery-series-detail", { config, series, members });
  });

  // Renommer une série
  router.post("/series/:sid/rename", requireAdmin, express.json(), (req, res) => {
    const sid = Number(req.params.sid);
    const title = String(req.body.title || "").trim();
    if (!title || !getSeries(sid)) return res.json({ ok: false });
    updateSeriesTitle(sid, title);
    res.json({ ok: true });
  });

  // Supprimer une série
  router.post("/series/:sid/delete", requireAdmin, (req, res) => {
    const sid = Number(req.params.sid);
    if (getSeries(sid)) deleteSeries(sid);
    res.redirect("/galerie/series");
  });

  // Ajouter une image à une série
  router.post("/series/:sid/add", requireAdmin, express.json(), (req, res) => {
    const sid = Number(req.params.sid);
    const galleryId = Number(req.body.galleryId);
    if (!getSeries(sid) || !getGalleryImage(galleryId)) return res.json({ ok: false });
    const members = getSeriesImages(sid);
    const maxPos = members.reduce((m, x) => Math.max(m, x.position), -1);
    addToSeries(sid, galleryId, maxPos + 1);
    res.json({ ok: true });
  });

  // Retirer une image d'une série
  router.post("/series/:sid/remove", requireAdmin, express.json(), (req, res) => {
    const sid = Number(req.params.sid);
    const galleryId = Number(req.body.galleryId);
    removeFromSeries(sid, galleryId);
    res.json({ ok: true });
  });

  // Réordonner les membres d'une série
  router.post("/series/:sid/reorder", requireAdmin, express.json(), (req, res) => {
    const sid = Number(req.params.sid);
    const ids = [].concat(req.body.ids || []).map(Number).filter(Number.isInteger);
    if (!ids.length || !getSeries(sid)) return res.json({ ok: false });
    reorderSeries(sid, ids);
    res.json({ ok: true });
  });

  // ── "Explorer l'inconnu" : pioche une image (pas BD) jamais notée ni en
  // favori — voir gallery.ejs (le bouton) et public/gallery.js (le mode
  // exploration du lightbox, avec son historique de session). Même logique
  // que /wiki/explorer/aleatoire.
  router.get("/explorer/aleatoire", requireUser, (req, res) => {
    const excludeIds = new Set(
      String(req.query.exclude || "").split(",").map(Number).filter(Number.isInteger)
    );
    const hideUltra = req.query.hideUltra === "1";
    const hideIrrealiste = req.query.hideIrrealiste === "1";
    const blacklist = new Set(listBlacklistedTags(req.user.id).map((r) => r.tag));
    const candidates = listUnexploredGalleryImages(req.user.id).filter((img) => {
      if (excludeIds.has(img.id)) return false;
      if (isOffForUser(img.tags, req.user)) return false; // exclusion "off" : plus forte que la simple bascule, jamais proposée
      if (img.tags.some((t) => blacklist.has(String(t).toLowerCase()))) return false;
      const special = specialTagOf(img.tags);
      if (special === "ultra" && hideUltra) return false;
      if (special === "irrealiste" && hideIrrealiste) return false;
      return true;
    });
    if (!candidates.length) return res.json({ id: null });
    const pick = candidates[Math.floor(Math.random() * candidates.length)];
    res.json({ id: pick.id });
  });

  router.get("/:id/edit", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const image = Number.isInteger(id) ? getGalleryImage(id) : null;
    if (!image) return res.redirect("/galerie");
    Object.assign(image, getUserReaction(req.user.id, "gallery", id));
    const { allTags } = getCtx(req.user);
    const imageSeries = getImageSeries(id);
    const allSeries = listSeries();
    const allProtagonists = listProtagonistes();
    const rawLinks = getGalleryLinks(id);
    const existingLinks = rawLinks.map(function(l) {
      return { type: l.link_type, id: l.linked_id, label: l.label };
    });
    const editLang = req.query.editLang === "en" ? "en" : "fr";
    const translations = editLang === "en" ? getTranslationsForEntity("gallery", id, "en") : {};
    res.render("gallery-form", { config, image, allTags, categories: CATEGORIES, imageSeries, allSeries, allProtagonists, existingLinks, allAuthors: listGalleryAuthors(), editLang, translations, groups: getTagsGroupedByCategory() });
  });

  router.post("/:id/view", (req, res) => {
    const id = Number(req.params.id);
    if (Number.isInteger(id) && id > 0) {
      logGalleryView(id, req.user ? req.user.id : null);
    }
    res.json({ ok: true });
  });

  router.post("/:id/safe", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.json({ ok: false });
    const image = getGalleryImage(id);
    if (!image) return res.json({ ok: false });
    const safe = !image.safe;
    updateGalleryImage(id, { title: image.title, titleVisible: image.titleVisible, category: image.category, tags: image.tags, notes: image.notes, imagePaths: image.imagePaths, wikiPageId: image.wikiPageId, author: image.author, parody: image.parody, subParody: image.subParody, protagonistIds: image.protagonistIds, safe });
    if (image.wikiPageId) {
      const wikiPage = getWikiPage(image.wikiPageId);
      if (wikiPage) {
        const sfwSet = new Set(wikiPage.sfwImagePaths || []);
        image.imagePaths.forEach((p) => { if (safe) sfwSet.add(p); else sfwSet.delete(p); });
        setWikiPageSfwPaths(wikiPage.id, Array.from(sfwSet));
      }
    }
    invalidateSfwSet();
    res.json({ ok: true, safe });
  });

  router.post("/:id/special", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.json({ ok: false });
    const image = getGalleryImage(id);
    if (!image) return res.json({ ok: false });
    const val = String(req.body.special || "normal");
    if (!["normal", "ultra", "irrealiste"].includes(val)) return res.json({ ok: false });
    let tags = image.tags.filter((t) => t !== "ultra" && t !== "irréaliste");
    if (val === "ultra") tags = [...tags, "ultra"];
    else if (val === "irrealiste") tags = [...tags, "irréaliste"];
    updateGalleryImage(id, { title: image.title, titleVisible: image.titleVisible, category: image.category, tags, notes: image.notes, imagePaths: image.imagePaths, wikiPageId: image.wikiPageId, author: image.author, parody: image.parody, subParody: image.subParody, protagonistIds: image.protagonistIds, safe: image.safe });
    res.json({ ok: true, ultra: val === "ultra", irrealiste: val === "irrealiste" });
  });

  router.post("/:id/processed", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.json({ ok: false });
    const image = getGalleryImage(id);
    if (!image) return res.json({ ok: false });
    const processed = image.processed ? 0 : 1;
    updateGalleryImageMeta(id, { processed });
    res.json({ ok: true, processed });
  });

  // Même principe que POST / ci-dessus : on ne fusionne jamais un nouveau
  // fichier dans la fiche éditée, il devient sa propre fiche indépendante
  // (mêmes métadonnées que celle en cours d'édition). Cette fiche-ci ne
  // fait que retirer les images décochées, jamais en accueillir de nouvelles.
  router.post("/:id", requireAdmin, upload.array("images", 30), sanitizeUploadsMiddleware, (req, res) => {
    const id = Number(req.params.id);
    const image = Number.isInteger(id) ? getGalleryImage(id) : null;
    if (!image) return res.redirect("/galerie");

    if (req.body._editLang === "en") {
      setTranslation("gallery", id, "title", "en", String(req.body.title || "").trim());
      return res.redirect(`/galerie/${id}/edit?editLang=en`);
    }

    const toRemove = [].concat(req.body.remove_image || []);
    const imagePaths = image.imagePaths.filter((p) => !toRemove.includes(p));
    unlinkFiles(toRemove);

    var baseTags = applyUltraCheckbox(parseTags(req.body.tags), req.body.ultra === "on");
    var irrTag = "irr\u00e9aliste";
    var hasIrr = baseTags.some(function(t) { return t.toLowerCase() === "irr\u00e9aliste"; });
    if (req.body.irrealiste === "on" && !hasIrr) baseTags = baseTags.concat([irrTag]);
    else if (req.body.irrealiste !== "on" && hasIrr) baseTags = baseTags.filter(function(t) { return t.toLowerCase() !== "irr\u00e9aliste"; });
    const tags = baseTags;
    const category = normalizeCategory(req.body.category);
    const wikiPageId = null; // Replaced by gallery_links system
    let galleryLinksData = [];
    try { galleryLinksData = JSON.parse(req.body.gallery_links || "[]"); } catch (_) {}
    if (!Array.isArray(galleryLinksData)) galleryLinksData = [];
    const title = String(req.body.title || "").trim();
    const notes = image.notes || "";
    const author = String(req.body.author || "").trim();
    const parody = normalizeParody(String(req.body.parody || ""));
    const subParody = normalizeParody(String(req.body.sub_parody || ""));
    const protagonistIds = [].concat(req.body.protagonist_ids || []).map(Number).filter(Number.isInteger);
    const titleVisible = req.body.title_visible === "1";
    const safe = req.body.safe === "1";

    updateGalleryImage(id, { title, titleVisible, category, tags, notes, imagePaths, wikiPageId, author, parody, subParody, protagonistIds, safe });
    setGalleryLinks(id, galleryLinksData);

    // Sync safe ↔ codex : si l'image est liée à une fiche wiki, mettre à jour sfw_image_paths
    if (image.wikiPageId) {
      const wikiPage = getWikiPage(image.wikiPageId);
      if (wikiPage) {
        const sfwSet = new Set(wikiPage.sfwImagePaths || []);
        image.imagePaths.forEach((p) => { if (safe) sfwSet.add(p); else sfwSet.delete(p); });
        setWikiPageSfwPaths(wikiPage.id, Array.from(sfwSet));
        invalidateSfwSet();
      }
    }

    const added = (req.files || []).map((f) => `/uploads/gallery/${f.filename}`);
    added.forEach((p) => {
      generateThumb(p);
      insertGalleryImage({ imagePaths: [p], title, tags, notes, category, wikiPageId, author, parody, subParody, protagonistIds });
    });

    res.redirect("/galerie");
  });

  // Données d'une image par son chemin (pour le lightbox inline du Codex)
  router.get("/by-path", (req, res) => {
    const src = String(req.query.src || "").trim();
    if (!src) return res.json({ ok: false });
    const userId = req.user ? req.user.id : null;
    // Cherche dans toutes les fiches galerie celle qui contient ce chemin
    const img = listGalleryImages().find(i => (i.imagePaths || []).includes(src));
    if (!img) return res.json({ ok: false, notFound: true });
    const reaction = userId ? getUserReaction(userId, "gallery", img.id) : {};
    return res.json({
      ok: true,
      id: img.id,
      title: img.title || "",
      titleVisible: !!img.titleVisible,
      tags: img.tags || [],
      imagePaths: img.imagePaths || [],
      author: img.author || "",
      parody: img.parody || "",
      subParody: img.subParody || "",
      rarity: img.rarity || "common",
      wikiPageId: img.wikiPageId || null,
      rating: reaction.rating || 0,
      flame: !!reaction.flame,
      hidden: !!reaction.hidden,
    });
  });

  router.post("/:id/react", requireUserJson, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.json({ ok: false });
    if (!getGalleryImage(id)) return res.json({ ok: false });
    const payload = {};
    if (req.body.rating !== undefined) payload.rating = Math.max(0, Math.min(5, Number(req.body.rating) || 0));
    if (req.body.hidden !== undefined) payload.hidden = !!req.body.hidden;
    reactGalleryImage(id, req.user.id, payload);
    // Lootbox : toutes les 5 notes (wiki + galerie + bd confondus)
    if (payload.rating !== undefined) {
      const total = countUserRatingsTotal(req.user.id);
      checkAndGrantActionLootbox(req.user.id, "notes", total, 5);
      checkAndGrantNoteMilestones(req.user.id, total);
    }
    res.json({ ok: true, hidden: !!req.body.hidden });
  });

  router.post("/:id/delete", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (Number.isInteger(id)) {
      const image = getGalleryImage(id);
      if (image) {
        unlinkFiles(image.imagePaths);
        deleteGalleryImage(id);
      }
    }
    res.redirect("/galerie");
  });

  router.get("/:id", (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.redirect("/galerie");
    const img = getGalleryImage(id);
    if (!img || !img.imagePaths || !img.imagePaths[0]) return res.redirect("/galerie");
    const imgPath = img.imagePaths[0].startsWith("/") ? img.imagePaths[0] : "/" + img.imagePaths[0];
    res.redirect(imgPath);
  });

  router.use((err, req, res, next) => {
    if (!err) return next();
    res.redirect("/galerie");
  });

  return router;
}

module.exports = buildGalleryRouter;
