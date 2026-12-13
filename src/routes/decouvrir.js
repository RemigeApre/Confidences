const express = require("express");
const { requireUser } = require("../auth");
const {
  getDiscoverMembers,
  getGalleryImage,
  getFriendshipBetween,
  THEME_DEFINITIONS,
} = require("../db");
const { thumbUrl } = require("../thumbs");

const ORIENTATION_LABEL = { hetero: "Hétéro", gay: "Gay", bi: "Bi" };
const SEXE_LABEL        = { femme: "Femme", homme: "Homme", autre: "Autre" };
const SEXE_SYMBOL       = { femme: "♀", homme: "♂", autre: "⚧" };
const SEXE_COLOR        = { femme: "#e0699f", homme: "#4a90d9", autre: "#9b59b6" };

module.exports = function buildDecouvrirRouter(config) {
  const router = express.Router();

  router.get("/", requireUser, (req, res) => {
    try {
      const sexeFilter        = ["femme","homme","autre"].includes(req.query.sexe) ? req.query.sexe : "";
      const orientationFilter = ["hetero","gay","bi"].includes(req.query.orientation) ? req.query.orientation : "";
      const page    = Math.max(1, parseInt(req.query.page, 10) || 1);
      const perPage = 20;

      const { members, total } = getDiscoverMembers(req.user.id, {
        sexe: sexeFilter,
        orientation: orientationFilter,
        page,
        perPage,
      });

      // Enrichir chaque membre avec son avatar thumb
      const enriched = members.map(m => {
        let avatarThumb = null;
        if (m.profile_image_id) {
          const img = getGalleryImage(m.profile_image_id);
          if (img && img.imagePaths && img.imagePaths[0]) avatarThumb = thumbUrl(img.imagePaths[0]);
        }

        // Première image en vedette
        let featuredThumb = null;
        try {
          const ids = JSON.parse(m.featured_image_ids || "[]");
          if (ids.length) {
            const img = getGalleryImage(ids[0]);
            if (img && img.imagePaths && img.imagePaths[0]) featuredThumb = thumbUrl(img.imagePaths[0]);
          }
        } catch (_) {}

        // Crop avatar
        let crop = null;
        try { crop = JSON.parse(m.profile_image_crop || "null"); } catch (_) {}
        const cx = crop && crop.x != null ? crop.x : 50;
        const cy = crop && crop.y != null ? crop.y : 50;
        const cs = crop && crop.scale >= 1 ? crop.scale : 1;

        // Présence
        let presence = "";
        if (m.last_active_at) {
          const iso = String(m.last_active_at).replace(" ", "T");
          const diff = Date.now() - new Date(iso).getTime();
          if (diff < 2 * 60 * 1000) presence = "online";
          else if (diff < 20 * 60 * 1000) presence = "away";
        }

        // Thème
        const themeDef = THEME_DEFINITIONS ? THEME_DEFINITIONS.find(t => t.key === (m.active_theme || "default")) : null;
        const themeHue = themeDef ? themeDef.hue : null;
        const themeSat = (themeDef && themeDef.sat) || 55;

        // Lien ami
        const friendship = getFriendshipBetween(req.user.id, m.id);
        const isFriend   = !!(friendship && friendship.status === "accepted");
        const isPending  = !!(friendship && friendship.status === "pending");

        return {
          id: m.id,
          displayName: m.display_name,
          friendCode: m.friend_code || "",
          profileColor: m.profile_color,
          sexe: m.show_sexe ? m.sexe : "",
          orientation: m.show_orientation ? m.orientation : "",
          avatarThumb,
          featuredThumb,
          avatarStyle: `object-position:${cx}% ${cy}%;transform:scale(${cs});transform-origin:${cx}% ${cy}%;`,
          presence,
          themeHue,
          themeSat,
          isFriend,
          isPending,
        };
      });

      const totalPages = Math.ceil(total / perPage);

      res.render("decouvrir", {
        config,
        currentUser: req.user,
        members: enriched,
        total,
        page,
        totalPages,
        perPage,
        sexeFilter,
        orientationFilter,
        SEXE_LABEL,
        SEXE_SYMBOL,
        SEXE_COLOR,
        ORIENTATION_LABEL,
      });
    } catch (err) {
      console.error("[decouvrir]", err);
      res.status(500).end();
    }
  });

  return router;
};
