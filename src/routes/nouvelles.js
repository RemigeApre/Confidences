const path    = require("path");
const fs      = require("fs");
const express = require("express");
const multer  = require("multer");
const { requireUser, requireUserOrForeign, requireUserJson, requireAdmin } = require("../auth");
const db = require("../db");
const { getUserReaction, setUserReaction, normalizeParody } = db;
const { generateThumb, deleteThumb } = require("../thumbs");

const uploadsDir = path.join(__dirname, "..", "..", "data", "uploads", "histoires");
fs.mkdirSync(uploadsDir, { recursive: true });

const ALLOWED_EXT = { "image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif", "image/webp": ".webp" };
const coverUpload = multer({
  storage: multer.diskStorage({
    destination: uploadsDir,
    filename(req, file, cb) {
      const ext = ALLOWED_EXT[file.mimetype] || "";
      cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter(req, file, cb) { cb(null, Object.prototype.hasOwnProperty.call(ALLOWED_EXT, file.mimetype)); },
});

const CATEGORIES = [
  { key: "romance",    label: "Romance",     hue: 340 },
  { key: "aventure",   label: "Aventure",    hue:  28 },
  { key: "fantaisie",  label: "Fantaisie",   hue: 260 },
  { key: "bdsm",       label: "BDSM",        hue:   5 },
  { key: "jeu_role",   label: "Jeu de rôle", hue:  38 },
  { key: "autre",      label: "Autre",       hue: 220 },
];

const STAGES = [
  { key: "brouillon", label: "Brouillon", adminOnly: true  },
  { key: "stade_1",   label: "Stade 1",   adminOnly: false },
  { key: "stade_2",   label: "Stade 2",   adminOnly: false },
  { key: "stade_3",   label: "Stade 3",   adminOnly: false },
  { key: "stade_4",   label: "Stade 4",   adminOnly: false },
  { key: "stade_5",   label: "Stade 5",   adminOnly: false },
];

function isVisible(n, user) {
  if (user && user.isAdmin) return true;
  if (n.stage === "brouillon") return false;
  if (n.hidden) return false;
  return true;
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

function parseNouvelle(n) {
  try { n.tags = JSON.parse(n.tags); } catch { n.tags = []; }
  try { n.protagoniste_ids = JSON.parse(n.protagoniste_ids || "[]"); } catch { n.protagoniste_ids = []; }
  return n;
}

function renderContent(text) {
  return "<p>" + String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\n+/g, "</p><p>") + "</p>";
}

function buildNouvellesRouter(config) {
  const router = express.Router();
  // Lecture : ouverte hors de France, voir requireUserOrForeign. Les routes
  // d'écriture/admin plus bas gardent requireAdmin, inchangé quelle que soit
  // la géolocalisation ; la réaction (/:id/react) a sa propre garde stricte
  // requireUserJson ajoutée plus bas, car elle ne peut pas être anonyme.
  router.use(requireUserOrForeign);

  // Recherche de nouvelles (pour liens depuis la galerie/formulaires)
  router.get("/search", requireUser, (req, res) => {
    const q = String(req.query.q || "").toLowerCase().trim();
    const all = db.listNouvelles();
    const visible = all.filter(n => n.stage === 'publiee' || n.stage === 'publié' || n.stage !== 'brouillon');
    const results = q
      ? visible.filter(n => (n.title || "").toLowerCase().includes(q)).slice(0, 12)
      : visible.slice(0, 12);
    res.json(results.map(n => ({ id: n.id, title: n.title })));
  });

  // ── Index ──────────────────────────────────────────────────────────────────
  router.get("/", (req, res) => {
    const allRaw     = db.listNouvelles().map(parseNouvelle);
    const all        = allRaw.filter(n => isVisible(n, req.user));
    const series     = db.listNouvelleSeries();
    const featured   = all.filter(n => n.featured);
    const standalone = all.filter(n => !n.serie_id);
    // Nouveautés : les 6 plus récentes (par updated_at, déjà triées DESC)
    const recent     = all.slice(0, 6);
    const allTags    = db.listNouvellesTags();
    const allParodies = db.listAllParodies();
    res.render("nouvelles", { config, all, featured, standalone, series, recent, allTags, groupedTags: db.groupTagListByCategory(allTags), allParodies, categories: CATEGORIES, stages: STAGES });
  });

  // ── Séries ─────────────────────────────────────────────────────────────────
  router.get("/series/new", requireAdmin, (req, res) => {
    res.render("nouvelle-serie-form", { config, serie: null });
  });
  router.post("/series/new", requireAdmin, express.urlencoded({ extended: false }), (req, res) => {
    const title = String(req.body.title || "").slice(0, 300).trim();
    if (!title) return res.redirect("/histoires/series/new");
    const id = db.createNouvelleSerie({ title, description: String(req.body.description || "").slice(0, 1000) });
    res.redirect(`/histoires/series/${id}`);
  });

  router.get("/series/:id", (req, res) => {
    const serie = db.getNouvelleSerie(req.params.id);
    if (!serie) return res.redirect("/histoires");
    const allChapters = db.listNouvellesBySerie(serie.id).map(parseNouvelle);
    const chapters    = allChapters.filter(c => isVisible(c, req.user));
    const totalWords  = chapters.reduce((s, c) => s + (c.word_count || 0), 0);
    res.render("nouvelle-serie-detail", { config, serie, chapters, totalWords, categories: CATEGORIES, stages: STAGES });
  });

  router.get("/series/:id/edit", requireAdmin, (req, res) => {
    const serie = db.getNouvelleSerie(req.params.id);
    if (!serie) return res.redirect("/histoires");
    res.render("nouvelle-serie-form", { config, serie });
  });
  router.post("/series/:id/update", requireAdmin, express.urlencoded({ extended: false }), (req, res) => {
    const serie = db.getNouvelleSerie(req.params.id);
    if (!serie) return res.redirect("/histoires");
    db.updateNouvelleSerie(serie.id, {
      title:       String(req.body.title || "").slice(0, 300).trim() || serie.title,
      description: String(req.body.description || "").slice(0, 1000),
    });
    res.redirect(`/histoires/series/${serie.id}`);
  });
  router.post("/series/:id/delete", requireAdmin, (req, res) => {
    db.deleteNouvelleSerie(req.params.id);
    res.redirect("/histoires");
  });

  // ── Créer nouvelle ─────────────────────────────────────────────────────────
  router.get("/new", requireAdmin, (req, res) => {
    const series       = db.listNouvelleSeries();
    const allTags      = db.listAllSiteTags();
    const protagonistes = db.listProtagonistes();
    const preSerieId   = req.query.serie ? Number(req.query.serie) : null;
    res.render("nouvelles-form", { config, nouvelle: null, series, allTags, protagonistes, preSerieId, allParodies: db.listAllParodies(), categories: CATEGORIES, stages: STAGES, groups: db.getTagsGroupedByCategory() });
  });
  router.post("/new", requireAdmin, coverUpload.single("cover_file"), (req, res) => {
    const title = String(req.body.title || "").slice(0, 300).trim();
    if (!title) return res.redirect("/histoires/new");
    const serieId         = req.body.serie_id ? Number(req.body.serie_id) : null;
    const protagonisteIds = [].concat(req.body.protagoniste_ids || []).map(Number).filter(Boolean);
    const cover_path      = req.file ? `/uploads/histoires/${req.file.filename}` : '';
    const id = db.createNouvelle({
      title,
      content:          String(req.body.content  || ""),
      summary:          String(req.body.summary  || "").slice(0, 500),
      tags:             parseTags(req.body.tags),
      category:         String(req.body.category || ""),
      author:           String(req.body.author   || "").slice(0, 200),
      parody:           normalizeParody(String(req.body.parody   || "").slice(0, 200)),
      subParody:        normalizeParody(String(req.body.sub_parody || "").slice(0, 200)),
      featured:         req.body.featured === "1" ? 1 : 0,
      serie_id:         serieId,
      serie_order:      req.body.serie_order ? Number(req.body.serie_order) : 0,
      stage:            String(req.body.stage || "brouillon"),
      hidden:           req.body.hidden === "1" ? 1 : 0,
      protagoniste_ids: protagonisteIds,
      cover_path,
    });
    if (cover_path) try { generateThumb(cover_path); } catch (_) {}
    if (serieId) return res.redirect(`/histoires/series/${serieId}`);
    res.redirect(`/histoires/${id}`);
  });

  // ── Lire ───────────────────────────────────────────────────────────────────
  router.get("/:id", (req, res) => {
    const nouvelle = db.getNouvelleById(req.params.id);
    if (!nouvelle) return res.redirect("/histoires");
    parseNouvelle(nouvelle);
    if (!isVisible(nouvelle, req.user)) return res.redirect("/histoires");
    let serie = null, chapters = [], chapterIndex = -1, prev = null, next = null;
    if (nouvelle.serie_id) {
      serie    = db.getNouvelleSerie(nouvelle.serie_id);
      chapters = db.listNouvellesBySerie(nouvelle.serie_id).map(parseNouvelle)
                   .filter(c => isVisible(c, req.user));
      chapterIndex = chapters.findIndex(c => c.id === nouvelle.id);
      prev = chapterIndex > 0 ? chapters[chapterIndex - 1] : null;
      next = chapterIndex < chapters.length - 1 ? chapters[chapterIndex + 1] : null;
    }
    const protagonistes = nouvelle.protagoniste_ids.length
      ? nouvelle.protagoniste_ids.map(id => db.getProtagoniste(id)).filter(Boolean)
      : [];
    const userReaction  = getUserReaction(req.user ? req.user.id : null, "nouvelle", nouvelle.id);
    const lang = req.session && req.session.lang === "en" ? "en" : "fr";
    const _nTr = lang === "en" ? db.getTranslationsForEntity("nouvelle", nouvelle.id, "en") : {};
    const contentHtml = renderContent(_nTr.content || nouvelle.content);
    if (lang === "en" && _nTr.title)    nouvelle._title   = _nTr.title;
    if (lang === "en" && _nTr.summary)  nouvelle._summary = _nTr.summary;
    res.render("nouvelles-detail", { config, nouvelle, contentHtml, serie, chapters, chapterIndex, prev, next, protagonistes, userReaction, categories: CATEGORIES, stages: STAGES });
  });

  // ── Réaction (étoiles + J'adore) ──────────────────────────────────────────
  // Garde explicite (ne reposait auparavant que sur le requireUser global du
  // routeur, devenu requireUserOrForeign ci-dessus) : réagir suppose un vrai
  // profil, impossible pour un visiteur anonyme même hors de France.
  router.post("/:id/react", requireUserJson, express.json(), (req, res) => {
    const nouvelle = db.getNouvelleById(req.params.id);
    if (!nouvelle) return res.status(404).json({ ok: false });
    parseNouvelle(nouvelle);
    if (!isVisible(nouvelle, req.user)) return res.status(403).json({ ok: false });
    const rating = Math.max(0, Math.min(5, Number(req.body.rating) || 0));
    const flame  = !!req.body.flame;
    setUserReaction(req.user.id, "nouvelle", nouvelle.id, { rating, flame, interested: false, readLater: false, hidden: false, practiced: false });
    res.json({ ok: true });
  });

  // ── Éditer ─────────────────────────────────────────────────────────────────
  router.get("/:id/edit", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const nouvelle = db.getNouvelleById(id);
    if (!nouvelle) return res.redirect("/histoires");
    parseNouvelle(nouvelle);
    const series        = db.listNouvelleSeries();
    const allTags       = db.listAllSiteTags();
    const protagonistes = db.listProtagonistes();
    const editLang = req.query.editLang === "en" ? "en" : "fr";
    const translations = editLang === "en" ? db.getTranslationsForEntity("nouvelle", id, "en") : {};
    res.render("nouvelles-form", { config, nouvelle, series, allTags, protagonistes, preSerieId: null, allParodies: db.listAllParodies(), categories: CATEGORIES, stages: STAGES, editLang, translations, groups: db.getTagsGroupedByCategory() });
  });
  router.post("/:id/update", requireAdmin, coverUpload.single("cover_file"), (req, res) => {
    const nouvelle = db.getNouvelleById(req.params.id);
    if (!nouvelle) return res.redirect("/histoires");

    if (req.body._editLang === "en") {
      db.setTranslation("nouvelle", nouvelle.id, "title", "en", String(req.body.title || "").slice(0, 300).trim());
      db.setTranslation("nouvelle", nouvelle.id, "summary", "en", String(req.body.summary || "").slice(0, 500));
      db.setTranslation("nouvelle", nouvelle.id, "content", "en", String(req.body.content || ""));
      return res.redirect(`/histoires/${nouvelle.id}/edit?editLang=en`);
    }

    const serieId         = req.body.serie_id ? Number(req.body.serie_id) : null;
    const protagonisteIds = [].concat(req.body.protagoniste_ids || []).map(Number).filter(Boolean);
    const title           = String(req.body.title || "").slice(0, 300).trim();

    let cover_path;
    if (req.file) {
      // Nouvelle couverture : supprimer l'ancienne si elle existe
      if (nouvelle.cover_path) { try { deleteThumb(nouvelle.cover_path); fs.unlinkSync(path.join(uploadsDir, path.basename(nouvelle.cover_path))); } catch (_) {} }
      cover_path = `/uploads/histoires/${req.file.filename}`;
      try { generateThumb(cover_path); } catch (_) {}
    } else if (req.body.cover_remove === "1" && nouvelle.cover_path) {
      try { deleteThumb(nouvelle.cover_path); fs.unlinkSync(path.join(uploadsDir, path.basename(nouvelle.cover_path))); } catch (_) {}
      cover_path = '';
    }

    db.updateNouvelle(nouvelle.id, {
      title:            title || nouvelle.title,
      content:          String(req.body.content  || ""),
      summary:          String(req.body.summary  || "").slice(0, 500),
      tags:             parseTags(req.body.tags),
      category:         String(req.body.category || ""),
      author:           String(req.body.author   || "").slice(0, 200),
      parody:           normalizeParody(String(req.body.parody   || "").slice(0, 200)),
      subParody:        normalizeParody(String(req.body.sub_parody || "").slice(0, 200)),
      featured:         req.body.featured === "1" ? 1 : 0,
      serie_id:         serieId,
      serie_order:      req.body.serie_order ? Number(req.body.serie_order) : 0,
      stage:            String(req.body.stage || "brouillon"),
      hidden:           req.body.hidden === "1" ? 1 : 0,
      protagoniste_ids: protagonisteIds,
      cover_path,
    });
    res.redirect(`/histoires/${nouvelle.id}`);
  });

  // ── Supprimer ──────────────────────────────────────────────────────────────
  router.post("/:id/delete", requireAdmin, (req, res) => {
    const nouvelle = db.getNouvelleById(req.params.id);
    const serieId  = nouvelle ? nouvelle.serie_id : null;
    db.deleteNouvelle(req.params.id);
    if (serieId) return res.redirect(`/histoires/series/${serieId}`);
    res.redirect("/histoires");
  });

  return router;
}

module.exports = buildNouvellesRouter;
