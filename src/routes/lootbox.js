const express = require("express");
const db = require("../db");
const { requireUser } = require("../auth");
const { thumbUrl } = require("../thumbs");
const { touchLastActive } = require("../db");

function buildLootboxRouter(config) {
  const router = express.Router();
  router.use(requireUser);

  // ── Statut combiné (lootboxes + pièces) — pour polling léger ───────────────
  router.get("/status", (req, res) => {
    const counts = db.getLootboxCountByType(req.user.id);
    const user = db.getUserById(req.user.id);
    res.json({ lootboxCount: counts.total, coins: user ? (user.coins || 0) : 0 });
  });

  // ── Ouverture ──────────────────────────────────────────────────────────────
  router.post("/open", express.json(), (req, res) => {
    console.log("[lootbox/open] user:", req.user.id, "start");
    let result;
    try {
      result = db.openLootbox(req.user.id);
    } catch (err) {
      console.error("[lootbox/open] openLootbox error:", err);
      return res.json({ ok: false, error: "internal" });
    }
    console.log("[lootbox/open] openLootbox result:", result ? JSON.stringify({ type: result.isChoice ? 'choice' : result.rewards ? result.rewards.map(r => r.isCharm ? 'charm' : r.isTheme ? 'theme' : r.isCoins ? 'coins' : r.isJoker ? 'joker' : r.isCard ? 'card' : 'image') : 'null' }) : 'null');

    // Fallback : lootbox bannière (exclue du pool standard par le SQL)
    if (!result) {
      let bannerRes;
      try {
        bannerRes = db.openBannerLootbox(req.user.id);
      } catch (err) {
        console.error("[lootbox/open] openBannerLootbox error:", err);
        return res.json({ ok: false, error: "internal" });
      }
      if (!bannerRes || !bannerRes.ok) return res.json({ ok: false, error: "no_lootbox" });
      touchLastActive(req.user.id);
      if (bannerRes.isDuplicate) {
        return res.json({ ok: true, rewards: [{ isCoins: true, coins: bannerRes.coins || 0, rarity: 'rare' }] });
      }
      const b = bannerRes.banner;
      return res.json({
        ok: true,
        rewards: [{ imageId: b.id, title: b.title || '', rarity: b.rarity || 'common', thumb: b.imagePath ? thumbUrl(b.imagePath) : null, panX: b.panX || 0.5, panY: b.panY || 0.5, isDuplicate: false, isBanner: true }],
      });
    }

    touchLastActive(req.user.id);

    try {
      if (result.isChoice) {
        return res.json({
          ok: true, isChoice: true,
          sessionId: result.sessionId,
          options: (result.options || []).map(o => ({
            imageId: o.imageId, title: o.title, rarity: o.rarity,
            thumb: o.thumb ? thumbUrl(o.thumb) : null,
          })),
        });
      }

      if (!result.rewards || !Array.isArray(result.rewards)) {
        console.error("[lootbox/open] result.rewards absent:", result);
        return res.json({ ok: false, error: "internal" });
      }

      // Tableau de récompenses — chaque élément peut être image, charm, thème, joker, etc.
      res.json({
        ok: true,
        isGift: !!result.isGift,
        rewards: result.rewards.map(r => {
          if (r.isJoker) return { isJoker: true, jokerType: r.jokerType, rarity: r.rarity, isDuplicate: !!r.isDuplicate };
          if (r.isCharm) return { isCharm: true, charmKey: r.charmKey || null, label: r.label || null, symbol: r.symbol || null, rarity: r.rarity || 'legendary', isDuplicate: !!r.isDuplicate, coins: r.coins || 0 };
          if (r.isCoins) return { isCoins: true, coins: r.coins || 0, rarity: r.rarity || 'common' };
          if (r.isTheme) return { isTheme: true, themeKey: r.themeKey || null, label: r.label || null, rarity: r.rarity || 'rare', isDuplicate: !!r.isDuplicate, coins: r.coins || 0 };
          if (r.isCard) return { isCard: true, wikiPageId: r.wikiPageId, variantId: r.variantId || null, title: r.title, category: r.category, rarity: r.rarity || 'rare', thumb: r.thumb ? thumbUrl(r.thumb) : null, cardSummary: r.cardSummary || null };
          if (r.isPersonnageCard) return { isPersonnageCard: true, protagonisteId: r.protagonisteId, title: r.title, description: r.description || '', gender: r.gender || '', nature: r.nature || '', parody: r.parody || '', rarity: r.rarity || 'rare', thumb: r.thumb ? thumbUrl(r.thumb) : null };
          return { imageId: r.imageId, title: r.title || '', rarity: r.rarity || 'common', thumb: r.thumb ? thumbUrl(r.thumb) : null, isDuplicate: false };
        }),
      });
    } catch (err) {
      console.error("[lootbox/open] serialization error:", err);
      if (!res.headersSent) return res.json({ ok: false, error: "internal" });
    }
  });

  // ── Sélection du choix — l'utilisateur choisit 3 parmi 9 ──────────────────
  router.post("/pick-choice", express.json(), (req, res) => {
    const sessionId = parseInt(req.body.sessionId, 10);
    const optionIdxs = req.body.optionIdxs;
    if (isNaN(sessionId) || !Array.isArray(optionIdxs) || optionIdxs.length !== 3) return res.json({ ok: false });
    const idxs = optionIdxs.map(i => parseInt(i, 10));
    if (idxs.some(isNaN)) return res.json({ ok: false });
    const rewards = db.pickChoiceReward(req.user.id, sessionId, idxs);
    if (!rewards) return res.json({ ok: false, error: "invalid_session" });
    res.json({
      ok: true,
      rewards: rewards.map(r => {
        if (r.isCoins) return { isCoins: true, coins: r.coins || 0, rarity: r.rarity || 'common' };
        return { imageId: r.imageId, title: r.title, rarity: r.rarity, thumb: r.thumb ? thumbUrl(r.thumb) : null, isDuplicate: false };
      }),
    });
  });

  // ── Charmes ────────────────────────────────────────────────────────────────
  router.post("/set-charm", express.json(), (req, res) => {
    res.json(db.setUserCharm(req.user.id, String(req.body.charmKey || '')));
  });

  // ── Jokers : picker data ───────────────────────────────────────────────────
  router.get("/joker-picker", (req, res) => {
    const type = req.query.type;
    if (type === 'charm') {
      return res.json({ charms: db.getUserUnlockedCharms(req.user.id) });
    }
    if (type === 'image') {
      const images = db.listUnownedImages(req.user.id, 48).map(r => ({
        ...r, thumb: r.thumb ? thumbUrl(r.thumb) : null,
      }));
      return res.json({ images });
    }
    res.json({ ok: false });
  });

  // ── Jokers : utilisation ──────────────────────────────────────────────────
  router.post("/use-joker", express.json(), (req, res) => {
    const type = String(req.body.type || '');
    if (type === 'image') {
      const imageId = parseInt(req.body.imageId, 10);
      if (isNaN(imageId)) return res.json({ ok: false });
      const result = db.useJokerImage(req.user.id, imageId);
      if (!result.ok) return res.json(result);
      return res.json({ ...result, thumb: result.thumb ? thumbUrl(result.thumb) : null });
    }
    if (type === 'charm') {
      return res.json(db.useJokerCharm(req.user.id, String(req.body.charmKey || '')));
    }
    res.json({ ok: false, error: 'invalid_type' });
  });

  // ── Profil ─────────────────────────────────────────────────────────────────
  router.post("/set-profile-image", express.json(), (req, res) => {
    const raw = req.body.imageId;
    const imageId = raw === null || raw === undefined ? null : parseInt(raw, 10);
    res.json({ ok: db.setProfileImageId(req.user.id, isNaN(imageId) ? null : imageId) });
  });

  // ── Paramètres filtres ────────────────────────────────────────────────────
  router.post("/settings", express.json(), (req, res) => {
    const allowUltra      = req.body.allowUltra      !== undefined ? !!req.body.allowUltra      : undefined;
    const allowIrrealiste = req.body.allowIrrealiste !== undefined ? !!req.body.allowIrrealiste : undefined;
    db.setLootboxFilters(req.user.id, { allowUltra, allowIrrealiste });
    res.json({ ok: true });
  });

  return router;
}

module.exports = buildLootboxRouter;
