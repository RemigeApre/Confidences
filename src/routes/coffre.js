const express = require("express");
const {
  getUserUnlocks,
  getUserJokers,
  getUserUnlockedCharms,
  getShopItems,
  getLootboxConfig,
  getUserThemes,
  getUserCards,
  getUserPersonnageCards,
  getFriends,
  getExchangesReceived,
  getExchangesSent,
  getMyMarketplaceListings,
  countNewGiftedItems,
  getLootboxCountByType,
  RARITY_BUY_PRICE,
} = require("../db");
const { requireUser } = require("../auth");

function roleHue(user) {
  if (user.isAdmin) return 262;
  if (user.isTest) return 32;
  return 217;
}

function buildCoffreRouter(config) {
  const router = express.Router();

  router.get("/", requireUser, (req, res) => {
    const view = ['images', 'charms', 'themes', 'cartes', 'personnages'].includes(req.query.view) ? req.query.view : null;
    const unlocks   = getUserUnlocks(req.user.id);
    const charms    = getUserUnlockedCharms(req.user.id);
    const userThemes = getUserThemes(req.user.id);
    const shopItems = view === 'images' ? getShopItems(req.user.id) : [];
    const cfg       = getLootboxConfig();
    const cfgBuy    = cfg.buyPrices;
    const userCards = getUserCards(req.user.id);
    const userPersonnageCards = getUserPersonnageCards(req.user.id);
    const coffreUnlocks = unlocks.length;
    const coffreCharms  = charms.filter(c => c.owned).length;
    const coffreThemes  = userThemes.filter(t => t.owned).length;
    res.render("profil-coffre", {
      config,
      roleHue: roleHue(req.user),
      unlocks,
      userJokers: getUserJokers(req.user.id),
      charms,
      shopItems,
      view,
      RARITY_BUY_PRICE,
      RARITY_SELL_PRICE: cfg.sellPrices,
      CHARM_BUY_PRICE: cfgBuy,
      THEME_BUY_PRICE: cfgBuy,
      userThemes,
      userCards,
      userPersonnageCards,
      coffreUnlocks,
      coffreCharms,
      coffreThemes,
      coffreTotal: coffreUnlocks + coffreCharms + coffreThemes,
      friends: getFriends(req.user.id),
      exchangesReceived: getExchangesReceived(req.user.id),
      exchangesSent: getExchangesSent(req.user.id),
      myListings: getMyMarketplaceListings(req.user.id),
      newGiftCount: countNewGiftedItems(req.user.id),
      lootboxCounts: getLootboxCountByType(req.user.id),
    });
  });

  return router;
}

module.exports = buildCoffreRouter;
