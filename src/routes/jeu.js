const express = require("express");
const path    = require("path");
const fs      = require("fs");
const { requireUser } = require("../auth");
const {
  getUserById, getLootboxConfig, listAiProfiles, createAiProfile, updateAiProfile, deleteAiProfile,
  getBannerShopItems, buyBanner, buyBannerLootboxes, countUserBannerLootboxes, openBannerLootbox, BANNER_LOOTBOX_PRICE,
  getLootboxCountByType, buyTierLootbox, getTierAvailability, getNextLootboxType,
  buySpecialLootbox, openLootbox, SPECIAL_LOOTBOX_PRICES,
} = require("../db");

const GAMES_JSON = path.join(__dirname, "..", "..", "games", "games.json");
function readGames() {
  try { return JSON.parse(fs.readFileSync(GAMES_JSON, "utf8")); } catch { return []; }
}

function buildJeuRouter(config) {
  const router = express.Router();
  router.use(requireUser);

  router.get("/", (req, res) => {
    const partner = req.user.partnerId ? getUserById(req.user.partnerId) : null;
    const isAdmin = !!(req.user && req.user.isAdmin);
    const user = getUserById(req.user.id);
    res.render("jeu", {
      config, partner, games: readGames(), lootboxConfig: getLootboxConfig(),
      aiProfiles: listAiProfiles({ adminView: isAdmin }),
      bannerShopItems: getBannerShopItems(req.user.id),
      bannerLootboxCount: countUserBannerLootboxes(req.user.id),
      bannerLootboxPrice: BANNER_LOOTBOX_PRICE,
      lootboxCounts: getLootboxCountByType(req.user.id),
      nextLootboxType: getNextLootboxType(req.user.id),
      userCoins: user ? (user.coins || 0) : 0,
    });
  });

  router.get("/boutique", (req, res) => {
    const user = getUserById(req.user.id);
    res.render("boutique", {
      config,
      bannerShopItems: getBannerShopItems(req.user.id),
      bannerLootboxCount: countUserBannerLootboxes(req.user.id),
      bannerLootboxPrice: BANNER_LOOTBOX_PRICE,
      lootboxCounts: getLootboxCountByType(req.user.id),
      lootboxConfig: getLootboxConfig(),
      tierAvailability: getTierAvailability(req.user.id),
      specialPrices: SPECIAL_LOOTBOX_PRICES,
      userCoins: user ? (user.coins || 0) : 0,
    });
  });

  router.post("/boutique/buy-banner", express.json(), (req, res) => {
    const result = buyBanner(req.user.id, parseInt(req.body.bannerId, 10));
    res.json(result);
  });

  router.post("/boutique/buy-banner-lootbox", express.json(), (req, res) => {
    const result = buyBannerLootboxes(req.user.id, req.body.count || 1);
    res.json(result);
  });

  router.post("/boutique/buy-tier-lootbox", express.json(), (req, res) => {
    const result = buyTierLootbox(req.user.id, req.body.tier);
    res.json(result);
  });

  router.post("/boutique/open-banner-lootbox", express.json(), (req, res) => {
    const result = openBannerLootbox(req.user.id);
    res.json(result);
  });

  router.post("/boutique/buy-special-lootbox", express.json(), (req, res) => {
    const result = buySpecialLootbox(req.user.id, req.body.type);
    res.json(result);
  });

  router.post("/boutique/open-special-lootbox", express.json(), (req, res) => {
    const type = req.body.type;
    if (!['image', 'charm', 'theme'].includes(type)) return res.json({ ok: false, error: 'invalid_type' });
    const result = openLootbox(req.user.id, type);
    if (!result) return res.json({ ok: false, error: 'no_lootbox' });
    const user = getUserById(req.user.id);
    res.json({ ok: true, ...result, newBalance: user ? user.coins : 0 });
  });

  // ── Personnalités IA — lecture ─────────────────────────────────────────────
  router.get("/ia", (req, res) => {
    const isAdmin = !!(req.user && req.user.isAdmin);
    res.json(listAiProfiles({ adminView: isAdmin }));
  });

  // ── Personnalités IA — admin uniquement ────────────────────────────────────
  router.post("/ia/create", (req, res) => {
    if (!req.user.isAdmin) return res.status(403).json({ error: "Interdit" });
    const { name, description, image_path, custom_prompt, status } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: "Nom requis" });
    const id = createAiProfile({ name: name.trim(), description: description || '', image_path: image_path || '', custom_prompt: custom_prompt || '', status: status || 'invisible' });
    res.json({ ok: true, id });
  });

  router.post("/ia/:id/update", (req, res) => {
    if (!req.user.isAdmin) return res.status(403).json({ error: "Interdit" });
    const { name, description, image_path, custom_prompt, status } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: "Nom requis" });
    updateAiProfile(Number(req.params.id), { name: name.trim(), description: description || '', image_path: image_path || '', custom_prompt: custom_prompt || '', status: status || 'invisible' });
    res.json({ ok: true });
  });

  router.post("/ia/:id/delete", (req, res) => {
    if (!req.user.isAdmin) return res.status(403).json({ error: "Interdit" });
    deleteAiProfile(Number(req.params.id));
    res.json({ ok: true });
  });

  return router;
}

module.exports = buildJeuRouter;
