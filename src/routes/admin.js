const express = require("express");
const path = require("path");
const fs = require("fs");
const dns = require("dns").promises;
const geoip = require("geoip-lite");
const {
  listSubmissions,
  getSubmission,
  getAttempt,
  listWikiPages,
  setWikiPageFeatured,
  getWikiPage,
  listUsers,
  getUserByUsername,
  getUserById,
  createUser,
  updateUser,
  updateOwnProfile,
  updateUserSettings,
  updateUserPassword,
  listGalleryImages,
  getGalleryImage,
  setGalleryImageFeatured,
  deleteUser,
  getUserFavoritesWithDetails,
  logConnection,
  logSecurityEvent,
  listConnectionLogs,
  getAnonStats,
  getUserDetail,
  mergeUserReactions,
  touchLastLogin,
  getUserReactionStats,
  listBdBooks,
  listFavoriteRows,
  listConnectionLogsForUser,
  listActivitySessions,
  listPagePingsForUser,
  getRecentActivity,
  setCouplePartners,
  clearCouplePartner,
  grantLootbox,
  getLootboxCount,
  resetUserLootboxProgress,
  listCollections,
  getCollection,
  getCollectionImages,
  listAiProfiles,
  createAiProfile,
  updateAiProfile,
  deleteAiProfile,
  getLootboxConfig,
  setLootboxConfigKey,
  setImageRarity,
  setImageTitle,
  setImageLootboxExcluded,
  setCharmRarity,
  grantGiftLootbox,
  grantSpecificImageToUser,
  getUserOwnedImageIds,
  getCodexFeatured,
  addCodexFeatured,
  removeCodexFeatured,
  listCharms,
  THEME_DEFINITIONS,
  setThemeRarity,
  listAllSiteTags,
  listProtagonistes,
  setWikiCardRarity,
  updateWikiCardSummary,
  getCardStats,
  listWikiPagesForCards,
  getUserPersonnageCards,
  listProtagonistesForCards,
  setPersonnageDescription,
  setPersonnageCardStats,
  setPersonnageFlags,
  PASSIFS,
  ACTION_EFFETS,
  listClasseurs,
  getClasseur,
  createClasseur,
  updateClasseur,
  deleteClasseur,
  setWikiCardClasseur,
  setPersonnageClasseur,
  listRaces, getRace, createRace, updateRace, deleteRace,
  listClansForRace, createClan, updateClan, deleteClan,
  createCardVariant,
  updateCardVariantRarity,
  updateCardVariantSummary,
  updateCardVariantTitle,
  deleteCardVariant,
  listAllParodies,
  deleteGalleryImage,
  deleteCharmById,
  countCompletedQuizzes,
  countUserNotes,
  setUserAccountStatus,
  setAdminTag,
  recordLoginFailure,
  getLoginFailureCount,
  resetLoginFailures,
  getVisitorProfile,
  getAnonVisitorList,
  getIpSummary,
  getIpTypeCounts,
  getIpWeeklyChart,
  getIpDetail,
  getIpMeta,
  setIpMeta,
  getIpDevices,
  getIpNotes,
  addIpNote,
  deleteIpNote,
  isBlacklisted,
  addToBlacklist,
  removeFromBlacklist,
  listBlacklist,
  recordFormInput,
  getFormInputsForIp,
  listCodexAuthors,
  getCodexAuthorBySlug,
  createCodexAuthor,
  updateCodexAuthor,
  deleteCodexAuthor,
  getUserByEmail,
  createPasswordReset,
  getPasswordReset,
  countRecentPasswordResets,
  invalidateAllPasswordResets,
  destroyAllSessionsForUser,
  getTotpSetup,
  enableTotp,
  disableTotp,
  getEmailOtpSetup,
  enableEmailOtp,
  disableEmailOtp,
  createEmailOtp,
  verifyEmailOtp,
  addTempBlock,
  createAccountRequest,
  listAccountRequests,
  setAccountRequestContacted,
  countPendingAccountRequests,
  listChangelogs,
  getChangelog,
  createChangelog,
  updateChangelog,
  deleteChangelog,
  listRoadmapAdmin,
  createRoadmapItem,
  updateRoadmapItem,
  deleteRoadmapItem,
  logAdminAudit,
  listAdminAudit,
  getUserInviteStats,
  listNewsletterSubscribers,
  getOrCreateNewsletterToken,
  listUserWikiNotes,
  getAllUserCoffreAdmin,
  getAllCustomQuizAnswersForUser,
  listWikiPagesLight,
  listUnreadAdminNotifs,
  markAdminNotifsRead,
  listAdminUsers,
  setAdminContactVisible,
  setGalleryImageBanner,
  insertProfileBanner,
  listProfileBanners,
  getProfileBanner,
  setProfileBannerRarity,
  setProfileBannerTitle,
  setProfileBannerHeight,
  setProfileBannerPan,
  getProfileBannerByGalleryImageId,
  deleteProfileBannerByGalleryImageId,
  setProfileBannerLootboxExcluded,
  deleteProfileBannerById,
  db: _db,
} = require("../db");
const { verifyLogin, requireAdmin, tokenForUser } = require("../auth");
const { hashPassword } = require("../passwords");
const { sendMail, emailHtml } = require("../mailer");
const { createThrottle } = require("../loginThrottle");
const crypto = require("crypto");
const { slugify, computeScores, flattenItemsRaw } = require("../scoring");
const multer = require("multer");
const os = require("os");
const { sanitizeUpload } = require("../strip-exif");
const { generateThumb } = require("../thumbs");
const { generateSecret, totpVerify, totpUri } = require("../totp");
const { execFile } = require("child_process");

// IP réelle du visiteur (CF-Connecting-IP quand derrière Cloudflare, req.ip sinon)
function getClientIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return cf.split(',')[0].trim();
  return (req.ip || '').replace(/^::ffff:/, '');
}

const zipUpload = multer({
  storage: multer.diskStorage({
    destination: os.tmpdir(),
    filename: (_req, file, cb) => {
      const ext = file.originalname.toLowerCase().endsWith(".rar") ? ".rar" : ".zip";
      cb(null, `game-upload-${Date.now()}${ext}`);
    },
  }),
  limits: { fileSize: 600 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const name = file.originalname.toLowerCase();
    const ok = name.endsWith(".zip") || name.endsWith(".rar")
      || file.mimetype === "application/zip"
      || file.mimetype === "application/x-rar-compressed"
      || file.mimetype === "application/vnd.rar";
    cb(null, ok);
  },
});

const coverUpload = multer({
  storage: multer.diskStorage({
    destination: (req, _file, cb) => {
      const coversDir = path.join(path.join(__dirname, "..", "..", "games"), "covers");
      fs.mkdirSync(coversDir, { recursive: true });
      cb(null, coversDir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase() || ".jpg";
      cb(null, `_tmp_${Date.now()}${ext}`);
    },
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    cb(null, /image\/(jpeg|png|gif|webp)/.test(file.mimetype));
  },
});

const bannersDir = path.join(__dirname, "..", "..", "data", "uploads", "banners");
fs.mkdirSync(bannersDir, { recursive: true });

const bannerUpload = multer({
  storage: multer.diskStorage({
    destination: bannersDir,
    filename: (_req, file, cb) => {
      const ext = { "image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif", "image/webp": ".webp" }[file.mimetype] || ".jpg";
      cb(null, `banner-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
    },
  }),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    cb(null, /image\/(jpeg|png|gif|webp)/.test(file.mimetype));
  },
});

const loginThrottle = createThrottle(_db, 'login');
const signupThrottle = createThrottle(_db, 'signup');
const accountRequestThrottle = createThrottle(_db, 'account_request');
const SEXE_VALUES = ["", "femme", "homme", "autre"];


function normalizeTag(t) {
  return String(t).toLowerCase().trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}
function tagKey(t) { return normalizeTag(t).replace(/-/g, ''); }

function safeNext(next) {
  if (typeof next !== "string") return null;
  if (!next.startsWith("/") || next.startsWith("//")) return null;
  return next;
}

function buildAdminRouter(config) {
  const router = express.Router();

  // Génère un token CSRF en session s'il n'existe pas encore
  function ensureCsrf(req) {
    if (!req.session.csrfToken) {
      req.session.csrfToken = crypto.randomBytes(24).toString("hex");
    }
    return req.session.csrfToken;
  }

  // À appeler après TOUT changement effectif de mot de passe (self-service,
  // reset par mail, ou admin qui force un nouveau mot de passe) : coupe les
  // sessions restées ouvertes ailleurs avec l'ancien mot de passe, et
  // prévient le profil par mail si une adresse est renseignée — pour qu'il
  // le sache si ce n'est pas lui qui a fait le changement. exceptSid : la
  // session en cours (si on change son propre mot de passe) n'est jamais
  // coupée.
  function afterPasswordChange(userId, req, exceptSid) {
    destroyAllSessionsForUser(userId, exceptSid);
    logSecurityEvent(userId, "password_changed", req.ip, req.headers["user-agent"] || "");
    const u = getUserById(userId);
    if (u && u.email) {
      const siteUrl = (req.secure ? "https" : "http") + "://" + req.get("host");
      sendMail({
        to: u.email,
        subject: "Mot de passe modifié — Confidences",
        text: "Bonjour " + u.displayName + ",\n\nVotre mot de passe vient d'être modifié.\nSi ce n'est pas vous, contactez la personne qui gère le site au plus vite.",
        html: emailHtml({
          title: "Mot de passe modifié",
          body: "<p>Bonjour <strong>" + u.displayName + "</strong>,</p><p>Votre mot de passe vient d&rsquo;&ecirc;tre modifi&eacute;.</p><p style=\"color:#6b7280\">Si ce n&rsquo;est pas vous, contactez la personne qui g&egrave;re le site au plus vite.</p>",
          siteUrl,
        }),
      });
    }
  }

  // Génère un nouveau loginJsc, le stocke en session, le retourne.
  // À appeler sur tout rendu de la page login (GET et re-renders d'erreur)
  // pour qu'un challenge JS frais soit toujours disponible.
  function freshLoginJsc(req) {
    const jsc = crypto.randomBytes(16).toString('hex');
    req.session.loginJsc = jsc;
    return jsc;
  }

  router.get("/85zapnte", (req, res) => {
    if (req.user) return res.redirect(req.user.isAdmin ? "/ponhgup" : "/favoris");
    const csrfToken = ensureCsrf(req);
    // no-store : CSRF + JS challenge sont à usage unique — jamais cacher (Cloudflare inclus)
    res.set('Cache-Control', 'no-store');
    res.render("admin-login", { error: null, next: safeNext(req.query.next) || "", csrfToken, loginJsc: freshLoginJsc(req) });
  });

  router.post("/85zapnte", (req, res) => {
    const next = safeNext(req.body.next);

    // ── CSRF ──────────────────────────────────────────────────────────────
    const sessionToken = req.session && req.session.csrfToken;
    const bodyToken    = req.body._csrf;
    if (!sessionToken || !bodyToken || sessionToken !== bodyToken) {
      return res.status(403).render("admin-login", { error: "Requête invalide.", next: next || "", csrfToken: ensureCsrf(req), loginJsc: freshLoginJsc(req) });
    }

    // ── Challenge JS (anti-bot) ────────────────────────────────────────────
    // Le JS du formulaire doit avoir rempli _jsc avec jsc + ":ok".
    // Un bot qui ne fait pas tourner JS laisse le champ vide → blocage progressif.
    {
      const expectedJsc = req.session.loginJsc;
      const submittedJsc = String(req.body._jsc || '');
      req.session.loginJsc = null; // consommer le challenge
      if (!expectedJsc || submittedJsc !== expectedJsc + ':ok') {
        const jscIp = getClientIp(req);
        loginThrottle.recordFailure(jscIp);
        if (loginThrottle.secondsToWait(jscIp) > 60) {
          addTempBlock(jscIp, 'js_challenge_fail', 3600);
        }
        return res.status(403).render("admin-login", { error: "Requête invalide.", next: next || "", csrfToken: ensureCsrf(req), loginJsc: freshLoginJsc(req) });
      }
    }

    // ── Throttle par IP ───────────────────────────────────────────────────
    const key  = getClientIp(req);
    const wait = loginThrottle.secondsToWait(key);
    if (wait > 0) {
      return res.render("admin-login", { error: `Trop de tentatives. Réessaie dans ${wait}s.`, next: next || "", csrfToken: ensureCsrf(req), loginJsc: freshLoginJsc(req) });
    }

    const rawUsername = String(req.body.username || "").trim();
    const password    = String(req.body.password || "");

    const user = verifyLogin(rawUsername, password);

    if (user) {
      loginThrottle.recordSuccess(key);
      resetLoginFailures(rawUsername);
      const userId   = user.id;
      const nextUrl  = next || (user.isAdmin ? "/ponhgup" : "/favoris");

      // 2FA obligatoire pour les admins si activée
      if (user.isAdmin && getTotpSetup(userId).enabled) {
        req.session.regenerate((err) => {
          if (err) return res.redirect("/ponhgup/85zapnte");
          req.session.pendingAdminId   = userId;
          req.session.pendingAdminNext = nextUrl;
          res.redirect("/ponhgup/85zapnte/2fa");
        });
        return;
      }

      req.session.regenerate((err) => {
        if (err) return res.redirect("/ponhgup/85zapnte");
        req.session.userId = userId;
        logConnection(userId, req.ip, req.headers["user-agent"] || "");
        touchLastLogin(userId);
        return res.redirect(nextUrl);
      });
      return;
    }

    // Échec : incrémenter par IP et par username
    loginThrottle.recordFailure(key);
    recordLoginFailure(rawUsername);
    // Log du username tenté (jamais le mot de passe)
    recordFormInput((req.ip || '').replace(/^::ffff:/, ''), 'login', rawUsername, '/ponhgup/85zapnte');

    // Escalade du statut selon le nombre d'échecs sur ce username
    const targetUser = getUserByUsername(rawUsername);
    if (targetUser) {
      logSecurityEvent(targetUser.id, "login_failed", req.ip, req.headers["user-agent"] || "");
    }
    if (targetUser && !targetUser.isAdmin) {
      const failures = getLoginFailureCount(rawUsername);
      const currentStatus = targetUser.accountStatus || "actif";
      if (failures >= 10 && currentStatus !== "bloque") {
        setUserAccountStatus(targetUser.id, "bloque");
      } else if (failures >= 3 && currentStatus === "actif") {
        setUserAccountStatus(targetUser.id, "restreint");
      }
    }

    // Message identique qu'il existe ou non (anti-énumération)
    res.render("admin-login", { error: "Identifiants incorrects.", next: next || "", csrfToken: ensureCsrf(req), loginJsc: freshLoginJsc(req) });
  });

  // ── Mot de passe oublié : demande du lien de réinitialisation ─────────
  router.get("/85zapnte/oubli", (req, res) => {
    if (req.user) return res.redirect(req.user.isAdmin ? "/ponhgup" : "/favoris");
    res.render("mot-de-passe-oublie", { csrfToken: ensureCsrf(req), message: null, error: null });
  });

  router.post("/85zapnte/oubli", (req, res) => {
    const sessionToken = req.session && req.session.csrfToken;
    const bodyToken    = req.body._csrf;
    if (!sessionToken || !bodyToken || sessionToken !== bodyToken) {
      return res.status(403).render("mot-de-passe-oublie", { csrfToken: ensureCsrf(req), message: null, error: "Requête invalide." });
    }

    // Même throttle par IP que le login : évite qu'on puisse spammer l'envoi
    // de mails ou sonder des usernames en boucle.
    const key  = req.ip;
    const wait = loginThrottle.secondsToWait(key);
    if (wait > 0) {
      return res.render("mot-de-passe-oublie", { csrfToken: ensureCsrf(req), message: null, error: `Trop de tentatives. Réessaie dans ${wait}s.` });
    }
    loginThrottle.recordFailure(key);

    const username = String(req.body.username || "").trim();
    const user = username ? getUserByUsername(username) : null;

    // Même message qu'il existe ou non (anti-énumération) : seule
    // l'absence de mail renseigné change la réponse, jamais l'existence
    // du compte lui-même.
    if (!user || !user.email) {
      if (user) logSecurityEvent(user.id, "password_reset_requested", req.ip, req.headers["user-agent"] || "");
      return res.render("mot-de-passe-oublie", { csrfToken: ensureCsrf(req), error: null,
        message: "Aucun mail n'est renseigné sur ce profil. Contactez la personne qui vous a créé ce compte." });
    }

    // Limite à 2 demandes/24h par profil : si quelqu'un d'autre connaît
    // l'identifiant, il ne peut pas harceler la boîte mail de la victime.
    // Comptée par profil (pas par IP, l'IP est déjà throttle plus haut) —
    // c'est bien le compte visé qui doit être protégé, pas l'IP de qui tape.
    const recentCount = countRecentPasswordResets(user.id);
    if (recentCount >= 2) {
      return res.render("mot-de-passe-oublie", { csrfToken: ensureCsrf(req), error: null,
        message: `Attention, vous êtes à votre ${recentCount + 1}e demande, aucun mail de réinitialisation ne sera envoyé. Attendez 24 heures.` });
    }

    const token = createPasswordReset(user.id);
    logSecurityEvent(user.id, "password_reset_requested", req.ip, req.headers["user-agent"] || "");
    const resetUrl = res.locals.siteUrl + "/ponhgup/85zapnte/reinitialiser/" + token;
    sendMail({
      to: user.email,
      subject: "Réinitialisation de votre mot de passe — Confidences",
      text: "Bonjour " + user.displayName + ",\n\nCliquez sur ce lien (valable 1h) pour choisir un nouveau mot de passe :\n" + resetUrl + "\n\nSi vous n'êtes pas à l'origine de cette demande, ignorez ce message.",
      html: emailHtml({
        title: "Réinitialisation du mot de passe",
        body: "<p>Bonjour <strong>" + user.displayName + "</strong>,</p><p>Vous avez demand&eacute; &agrave; r&eacute;initialiser votre mot de passe. Ce lien est valable <strong>1&nbsp;heure</strong>.</p><p style=\"color:#6b7280\">Si vous n&rsquo;&ecirc;tes pas &agrave; l&rsquo;origine de cette demande, ignorez ce message.</p>",
        cta: "Choisir un nouveau mot de passe",
        ctaUrl: resetUrl,
        siteUrl: res.locals.siteUrl,
      }),
    });

    res.render("mot-de-passe-oublie", { csrfToken: ensureCsrf(req), error: null,
      message: "Un mail a été envoyé à votre adresse." });
  });

  // ── 2FA — saisie du code pendant la connexion admin ───────────────────
  function _render2fa(req, res, extra = {}) {
    const userId = req.session.pendingAdminId;
    const totp   = userId ? getTotpSetup(userId)       : { enabled: false };
    const email  = userId ? getEmailOtpSetup(userId)   : { enabled: false, email: '' };
    const mode   = req.session.pending2faMode || (totp.enabled ? 'totp' : 'email');
    res.render("admin-login-2fa", { csrfToken: ensureCsrf(req), error: null, totpEnabled: totp.enabled, emailOtpEnabled: email.enabled, mode, ...extra });
  }

  router.get("/85zapnte/2fa", (req, res) => {
    if (req.user) return res.redirect("/ponhgup");
    if (!req.session.pendingAdminId) return res.redirect("/ponhgup/85zapnte");
    // Si l'admin n'a que l'OTP email, envoyer le code automatiquement
    const userId   = req.session.pendingAdminId;
    const totp     = getTotpSetup(userId);
    const emailOtp = getEmailOtpSetup(userId);
    if (!totp.enabled && emailOtp.enabled && !req.session.pending2faEmailSent) {
      const code = createEmailOtp(userId);
      req.session.pending2faEmailSent = true;
      const user = require('../db').getUserById(userId);
      sendMail({ to: emailOtp.email, subject: "Code de connexion admin", text: `Code 2FA (valable 10 min) : ${code}` });
    }
    _render2fa(req, res);
  });

  // Envoyer un code par email (action du bouton "Recevoir un code par email")
  router.post("/85zapnte/2fa/email", (req, res) => {
    if (req.user) return res.redirect("/ponhgup");
    if (!req.session.pendingAdminId) return res.redirect("/ponhgup/85zapnte");
    const userId   = req.session.pendingAdminId;
    const emailOtp = getEmailOtpSetup(userId);
    if (!emailOtp.enabled || !emailOtp.email) return res.redirect("/ponhgup/85zapnte/2fa");
    const code = createEmailOtp(userId);
    req.session.pending2faMode = 'email';
    req.session.pending2faEmailSent = true;
    sendMail({ to: emailOtp.email, subject: "Code de connexion admin", text: `Code 2FA (valable 10 min) : ${code}\n\nSi vous n'êtes pas à l'origine de cette tentative de connexion, changez votre mot de passe immédiatement.` });
    _render2fa(req, res, { info: `Code envoyé à ${emailOtp.email.replace(/(.{2}).+(@.+)/, '$1***$2')}.` });
  });

  router.post("/85zapnte/2fa", (req, res) => {
    if (req.user) return res.redirect("/ponhgup");
    if (!req.session.pendingAdminId) return res.redirect("/ponhgup/85zapnte");

    const sessionToken = req.session && req.session.csrfToken;
    const bodyToken    = req.body._csrf;
    if (!sessionToken || !bodyToken || sessionToken !== bodyToken) {
      return res.status(403).render("admin-login-2fa", { error: "Requête invalide.", csrfToken: ensureCsrf(req), totpEnabled: false, emailOtpEnabled: false, mode: 'totp' });
    }

    const ipKey = req.ip;
    const wait  = loginThrottle.secondsToWait(ipKey);
    if (wait > 0) {
      return _render2fa(req, res, { error: `Trop de tentatives. Réessaie dans ${wait}s.` });
    }

    const userId  = req.session.pendingAdminId;
    const nextUrl = req.session.pendingAdminNext || "/ponhgup";
    const code    = String(req.body.code || "").trim();
    const mode    = String(req.body.mode || 'totp');

    let valid = false;
    if (mode === 'email') {
      valid = verifyEmailOtp(userId, code);
    } else {
      const { secret } = getTotpSetup(userId);
      valid = !!(secret && totpVerify(secret, code));
    }

    if (!valid) {
      loginThrottle.recordFailure(ipKey);
      return _render2fa(req, res, { error: "Code invalide." });
    }

    loginThrottle.recordSuccess(ipKey);
    req.session.regenerate((err) => {
      if (err) return res.redirect("/ponhgup/85zapnte");
      req.session.userId = userId;
      logConnection(userId, req.ip, req.headers["user-agent"] || "");
      touchLastLogin(userId);
      res.redirect(nextUrl);
    });
  });

  // ── 2FA — gestion (activation/désactivation) ──────────────────────────
  router.get("/securite-2fa", requireAdmin, (req, res) => {
    const totp      = getTotpSetup(req.user.id);
    const emailOtp  = getEmailOtpSetup(req.user.id);
    const pendingSecret = req.session.pending2faSecret || null;
    const uri = pendingSecret ? totpUri(pendingSecret, "Admin", "LeQuizz Admin") : null;
    const ok  = req.query.ok || null;
    res.render("admin-securite-2fa", { config, totpEnabled: totp.enabled, emailOtpEnabled: emailOtp.enabled, adminEmail: req.user.email, pendingSecret, uri, error: null, ok, csrfToken: ensureCsrf(req) });
  });

  router.post("/securite-2fa/start", requireAdmin, (req, res) => {
    const secret = generateSecret();
    req.session.pending2faSecret = secret;
    req.session.save(() => res.redirect("/ponhgup/securite-2fa"));
  });

  router.post("/securite-2fa/enable", requireAdmin, (req, res) => {
    const secret = req.session.pending2faSecret;
    if (!secret) return res.redirect("/ponhgup/securite-2fa");
    const code = String(req.body.code || "").trim();
    if (!totpVerify(secret, code)) {
      const uri = totpUri(secret, "Admin", "LeQuizz Admin");
      return res.render("admin-securite-2fa", { config, totpEnabled: false, emailOtpEnabled: getEmailOtpSetup(req.user.id).enabled, adminEmail: req.user.email, pendingSecret: secret, uri, error: "Code invalide. Vérifiez que l'heure de votre appareil est correcte.", ok: null, csrfToken: ensureCsrf(req) });
    }
    enableTotp(req.user.id, secret);
    req.session.pending2faSecret = null;
    req.session.save(() => res.redirect("/ponhgup/securite-2fa?ok=1"));
  });

  router.post("/securite-2fa/disable", requireAdmin, (req, res) => {
    const { secret } = getTotpSetup(req.user.id);
    const code = String(req.body.code || "").trim();
    if (!secret || !totpVerify(secret, code)) {
      return res.render("admin-securite-2fa", { config, totpEnabled: true, emailOtpEnabled: getEmailOtpSetup(req.user.id).enabled, adminEmail: req.user.email, pendingSecret: null, uri: null, error: "Code invalide.", ok: null, csrfToken: ensureCsrf(req) });
    }
    disableTotp(req.user.id);
    res.redirect("/ponhgup/securite-2fa?ok=2");
  });

  // ── OTP email — activer / désactiver ──────────────────────────────────
  router.post("/securite-2fa/email/enable", requireAdmin, (req, res) => {
    if (!req.user.email) return res.redirect("/ponhgup/securite-2fa");
    enableEmailOtp(req.user.id);
    res.redirect("/ponhgup/securite-2fa?ok=3");
  });
  router.post("/securite-2fa/email/disable", requireAdmin, (req, res) => {
    disableEmailOtp(req.user.id);
    res.redirect("/ponhgup/securite-2fa?ok=4");
  });

  // ── Réinitialisation via le lien reçu par mail ─────────────────────────
  router.get("/85zapnte/reinitialiser/:token", (req, res) => {
    const reset = getPasswordReset(req.params.token);
    res.render("reinitialiser-mot-de-passe", { csrfToken: ensureCsrf(req), token: req.params.token, valid: !!reset, error: null });
  });

  router.post("/85zapnte/reinitialiser/:token", (req, res) => {
    const token = req.params.token;
    const reset = getPasswordReset(token);
    const sessionToken = req.session && req.session.csrfToken;
    const bodyToken    = req.body._csrf;
    if (!reset || !sessionToken || !bodyToken || sessionToken !== bodyToken) {
      return res.render("reinitialiser-mot-de-passe", { csrfToken: ensureCsrf(req), token, valid: !!reset, error: "Requête invalide." });
    }

    const pwd  = String(req.body.password || "");
    const pwd2 = String(req.body.password2 || "");
    if (pwd.length < 4) {
      return res.render("reinitialiser-mot-de-passe", { csrfToken: ensureCsrf(req), token, valid: true, error: "Nouveau mot de passe trop court." });
    }
    if (pwd !== pwd2) {
      return res.render("reinitialiser-mot-de-passe", { csrfToken: ensureCsrf(req), token, valid: true, error: "Les deux mots de passe ne correspondent pas." });
    }

    updateUserPassword(reset.userId, hashPassword(pwd));
    // Invalide aussi tout autre lien de reset encore en attente pour ce
    // profil (reçu par mail plus tôt, pas encore utilisé) — personne n'est
    // connecté ici (page publique), donc aucune session à préserver.
    invalidateAllPasswordResets(reset.userId);
    afterPasswordChange(reset.userId, req);
    res.redirect("/ponhgup/85zapnte?reset=1");
  });

  // ── Inscription libre — réservée aux visiteurs hors de France ──────────
  // En France, les comptes restent créés uniquement par l'admin (voir
  // /ponhgup, onglet Utilisateurs) — en attendant le retour de l'organisme
  // français sur les règles d'accès au contenu adulte. Hors de France
  // (req.isFrenchVisitor, voir src/geo.js), inscription en libre-service.
  router.get("/inscription", (req, res) => {
    if (req.user) return res.redirect(req.user.isAdmin ? "/ponhgup" : "/favoris");
    res.render("inscription", { csrfToken: ensureCsrf(req), error: null, blocked: req.isFrenchVisitor });
  });

  router.post("/inscription", (req, res) => {
    if (req.user) return res.redirect(req.user.isAdmin ? "/ponhgup" : "/favoris");

    // Vérification serveur, jamais seulement côté vue : un visiteur français
    // ne peut pas s'inscrire même en postant directement sur cette route.
    if (req.isFrenchVisitor) {
      return res.status(403).render("inscription", { csrfToken: ensureCsrf(req), error: null, blocked: true });
    }

    const sessionToken = req.session && req.session.csrfToken;
    const bodyToken    = req.body._csrf;
    if (!sessionToken || !bodyToken || sessionToken !== bodyToken) {
      return res.status(403).render("inscription", { csrfToken: ensureCsrf(req), error: "Requête invalide.", blocked: false });
    }

    // Piège à robots : champ invisible (voir CSS), jamais rempli par un humain.
    if (String(req.body.website || "").trim()) {
      return res.status(400).render("inscription", { csrfToken: ensureCsrf(req), error: "Requête invalide.", blocked: false });
    }

    const key  = req.ip;
    const wait = signupThrottle.secondsToWait(key);
    if (wait > 0) {
      return res.render("inscription", { csrfToken: ensureCsrf(req), error: `Trop de tentatives. Réessaie dans ${wait}s.`, blocked: false });
    }

    const nom         = String(req.body.nom || "").trim().slice(0, 60);
    const username     = nom.toLowerCase();
    const displayName = nom;
    const email       = String(req.body.email || "").trim().slice(0, 254);
    const password    = String(req.body.password || "").slice(0, 1024);
    const password2   = String(req.body.password2 || "").slice(0, 1024);

    if (!nom || !email || !password) {
      signupThrottle.recordFailure(key);
      return res.render("inscription", { csrfToken: ensureCsrf(req), error: "Pseudo, mail et mot de passe sont obligatoires.", blocked: false });
    }
    if (!email.includes("@")) {
      signupThrottle.recordFailure(key);
      return res.render("inscription", { csrfToken: ensureCsrf(req), error: "Adresse mail invalide.", blocked: false });
    }
    if (password.length < 4) {
      signupThrottle.recordFailure(key);
      return res.render("inscription", { csrfToken: ensureCsrf(req), error: "Mot de passe trop court.", blocked: false });
    }
    if (password !== password2) {
      signupThrottle.recordFailure(key);
      return res.render("inscription", { csrfToken: ensureCsrf(req), error: "Les deux mots de passe ne correspondent pas.", blocked: false });
    }
    if (getUserByUsername(username) || getUserByEmail(email)) {
      signupThrottle.recordFailure(key);
      return res.render("inscription", { csrfToken: ensureCsrf(req), error: "Ce pseudo ou cette adresse mail est déjà utilisé.", blocked: false });
    }

    signupThrottle.recordSuccess(key);
    const newId = createUser({ username, displayName, passwordHash: hashPassword(password), isAdmin: false, isTest: false });
    updateOwnProfile(newId, { displayName, email, sexe: "", birthYear: null });

    req.session.regenerate((err) => {
      if (err) return res.redirect("/ponhgup/85zapnte");
      req.session.userId = newId;
      logConnection(newId, req.ip, req.headers["user-agent"] || "");
      touchLastLogin(newId);
      res.redirect("/favoris");
    });
  });

  // ── "Je souhaite un compte" (France) ────────────────────────────────────
  // Pas de création de compte automatique : juste un mail à contacter
  // manuellement après vérification de majorité, voir liste admin
  // ci-dessous. Défense anti-bot renforcée (demande explicite de
  // l'utilisateur) : piège à robots + piège à vitesse (un bot poste en
  // quelques ms, jamais un humain) + limitation par IP. Pas de CAPTCHA
  // tiers (aucun service déjà en place, et ça demanderait de créer un
  // compte chez un fournisseur) — acceptable ici car cette route n'agit
  // jamais seule : elle écrit juste une ligne qu'un humain (toi) relit
  // avant de faire quoi que ce soit.
  router.get("/demande-compte", (req, res) => {
    if (req.user) return res.redirect(req.user.isAdmin ? "/ponhgup" : "/favoris");
    res.render("demande-compte", { csrfToken: ensureCsrf(req), error: null, done: false, formToken: Date.now() });
  });

  router.post("/demande-compte", (req, res) => {
    if (req.user) return res.redirect(req.user.isAdmin ? "/ponhgup" : "/favoris");

    const sessionToken = req.session && req.session.csrfToken;
    const bodyToken    = req.body._csrf;
    if (!sessionToken || !bodyToken || sessionToken !== bodyToken) {
      return res.status(403).render("demande-compte", { csrfToken: ensureCsrf(req), error: "Requête invalide.", done: false, formToken: Date.now() });
    }
    // Piège à robots : champ invisible (voir CSS), jamais rempli par un humain.
    if (String(req.body.website || "").trim()) {
      return res.status(400).render("demande-compte", { csrfToken: ensureCsrf(req), error: "Requête invalide.", done: false, formToken: Date.now() });
    }
    // Piège à vitesse : le formulaire porte l'horodatage de son propre
    // affichage (champ caché "ft") ; un humain met toujours plusieurs
    // secondes à lire et taper son mail, un bot soumet quasi instantanément.
    const formToken = Number(req.body.ft || 0);
    if (!formToken || Date.now() - formToken < 3000) {
      return res.status(400).render("demande-compte", { csrfToken: ensureCsrf(req), error: "Requête invalide.", done: false, formToken: Date.now() });
    }

    const key  = req.ip;
    const wait = accountRequestThrottle.secondsToWait(key);
    if (wait > 0) {
      return res.render("demande-compte", { csrfToken: ensureCsrf(req), error: `Trop de tentatives. Réessaie dans ${wait}s.`, done: false, formToken: Date.now() });
    }

    const email = String(req.body.email || "").trim();
    if (!email || !email.includes("@") || email.length > 254) {
      accountRequestThrottle.recordFailure(key);
      return res.render("demande-compte", { csrfToken: ensureCsrf(req), error: "Adresse mail invalide.", done: false, formToken: Date.now() });
    }

    accountRequestThrottle.recordSuccess(key);
    createAccountRequest(email, req.ip);
    res.render("demande-compte", { csrfToken: ensureCsrf(req), error: null, done: true, formToken: Date.now() });
  });

  // Marque/démarque une demande comme contactée (liste admin, voir renderAdmin).
  router.post("/demande-compte/:id/contacted", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (Number.isInteger(id)) setAccountRequestContacted(id, req.body.contacted === "1");
    res.redirect("/ponhgup#tab-demandes-compte");
  });

  // ── Changelogs ──────────────────────────────────────────────────────────────
  router.post("/changelogs", requireAdmin, (req, res) => {
    const title      = String(req.body.title || "").trim();
    const body       = String(req.body.body  || "").trim();
    const date       = String(req.body.published_at || "").trim() || new Date().toISOString().slice(0, 10);
    const importance = Number(req.body.importance) || 0;
    const tags       = [].concat(req.body.tags || []);
    if (title) {
      createChangelog({ title, body, published_at: date, importance, tags });
      logAdminAudit(req.session?.userId, req.user?.displayName || 'admin', 'create', 'changelog', null, title);
    }
    res.redirect("/ponhgup#tab-changelog");
  });

  router.post("/changelogs/:id/edit", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.redirect("/ponhgup#tab-changelog");
    const title      = String(req.body.title || "").trim();
    const body       = String(req.body.body  || "").trim();
    const date       = String(req.body.published_at || "").trim() || new Date().toISOString().slice(0, 10);
    const importance = Number(req.body.importance) || 0;
    const tags       = [].concat(req.body.tags || []);
    updateChangelog(id, { title, body, published_at: date, importance, tags });
    res.redirect("/ponhgup#tab-changelog");
  });

  router.post("/changelogs/:id/delete", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (Number.isInteger(id)) {
      deleteChangelog(id);
      logAdminAudit(req.session?.userId, req.user?.displayName || 'admin', 'delete', 'changelog', id, '');
    }
    res.redirect("/ponhgup#tab-changelog");
  });

  // ── Roadmap ──────────────────────────────────────────────────────────────
  router.post("/roadmap", requireAdmin, (req, res) => {
    const title      = String(req.body.title || "").trim();
    const body       = String(req.body.body  || "").trim();
    const importance = Number(req.body.importance) || 0;
    const tags       = [].concat(req.body.tags || []);
    if (title) {
      createRoadmapItem({ title, body, importance, tags });
      logAdminAudit(req.session?.userId, req.user?.displayName || 'admin', 'create', 'roadmap', null, title);
    }
    res.redirect("/ponhgup#tab-roadmap");
  });

  router.post("/roadmap/:id/edit", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.redirect("/ponhgup#tab-roadmap");
    const title      = String(req.body.title || "").trim();
    const body       = String(req.body.body  || "").trim();
    const importance = Number(req.body.importance) || 0;
    const tags       = [].concat(req.body.tags || []);
    updateRoadmapItem(id, { title, body, importance, tags });
    res.redirect("/ponhgup#tab-roadmap");
  });

  router.post("/roadmap/:id/delete", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (Number.isInteger(id)) {
      deleteRoadmapItem(id);
      logAdminAudit(req.session?.userId, req.user?.displayName || 'admin', 'delete', 'roadmap', id, '');
    }
    res.redirect("/ponhgup#tab-roadmap");
  });

  router.post("/logout", (req, res) => {
    req.session.destroy(() => res.redirect("/ponhgup/85zapnte"));
  });

  router.get("/", requireAdmin, (req, res) => renderAdmin(req, res, null));

  router.get("/live/:userId", requireAdmin, (req, res) => {
    const user = listUsers().find((u) => u.id === Number(req.params.userId));
    if (!user) return res.redirect("/ponhgup");
    const attempt = getAttempt(tokenForUser(user));
    const scores = attempt ? computeScores(config, attempt.data) : computeScores(config, {});
    const submission = {
      id: "live",
      createdAt: attempt ? attempt.updatedAt : new Date().toISOString(),
      answers: attempt ? attempt.data : {},
      scores,
    };
    res.render("admin-detail", { config, submission, slugify, flattenItemsRaw, isLive: true, liveUser: user });
  });

  router.post("/wiki-featured/:id", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const page = getWikiPage(id);
    if (!page) return res.status(404).json({ ok: false });
    const newVal = !page.featured;
    setWikiPageFeatured(id, newVal);
    res.json({ ok: true, featured: newVal });
  });

  router.post("/gallery-featured/:id", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const img = getGalleryImage(id);
    if (!img) return res.status(404).json({ ok: false });
    const newVal = !img.featured;
    setGalleryImageFeatured(id, newVal);
    res.json({ ok: true, featured: newVal });
  });

  function renderAdmin(req, res, adminError) {
    const users = listUsers();
    const matrixSections = config.sections.filter((s) => s.type === "matrix");
    const userStates = users.map((u) => {
      const attempt = getAttempt(tokenForUser(u));
      const liveScores = attempt ? computeScores(config, attempt.data) : null;
      let liveRaw = 0, liveMax = 0;
      if (liveScores) {
        for (const key of Object.keys(liveScores.sections)) {
          const s = liveScores.sections[key];
          if (s.type === "matrix") { liveRaw += s.raw; liveMax += s.max; }
        }
      }
      const livePercentage = liveMax ? Math.round((liveRaw / liveMax) * 1000) / 10 : 0;
      const favorites = getUserFavoritesWithDetails(u.id);
      const reactionStats = getUserReactionStats(u.id);
      const completedQuizzes = countCompletedQuizzes(u.id);
      let profileThumb = null;
      if (u.profileImageId) {
        const img = getGalleryImage(u.profileImageId);
        if (img) {
          try {
            const paths = typeof img.imagePaths === 'string' ? JSON.parse(img.imagePaths) : (img.imagePaths || []);
            profileThumb = paths[0] || null;
          } catch (_) {}
        }
      }
      const coffreCount = getLootboxCount(u.id);
      const codexNotes = countUserNotes(u.id, 'wiki');
      const imagesNotees = countUserNotes(u.id, 'gallery');
      const bdNotees = countUserNotes(u.id, 'bd');
      const histoiresNotees = countUserNotes(u.id, 'nouvelle');
      const inviteCount = getUserInviteStats(u.id).total;
      return { user: u, attempt, liveScores, livePercentage, favorites, reactionStats, completedQuizzes, profileThumb, coffreCount, codexNotes, imagesNotees, bdNotees, histoiresNotees, inviteCount };
    });
    const allWikiPagesSorted = listWikiPages().sort((a, b) =>
      a.title.localeCompare(b.title, "fr", { sensitivity: "base" })
    );
    const galleryImages = mergeUserReactions(listGalleryImages(), req.session.userId, "gallery")
      .sort((a, b) => (b.rating - a.rating) || b.id - a.id);
    const connectionLogs = listConnectionLogs(200);
    const submissions = listSubmissions();
    const aiProfiles = listAiProfiles().map((p) => {
      let phys = {};
      try { phys = p.physical_desc ? JSON.parse(p.physical_desc) : {}; } catch(_) { phys = { extras: p.physical_desc || '' }; }
      return {
        ...p,
        fantasmes: JSON.parse(p.fantasmes || '[]'),
        physical_desc: phys,
        sex_fantasmes: p.sex_fantasmes || '',
        sex_practiced: p.sex_practiced || '',
        sex_details:   p.sex_details   || '',
      };
    });
    const fantasyWikiPages = listWikiPages()
      .sort((a, b) => a.title.localeCompare(b.title, 'fr', { sensitivity: 'base' }));
    const anonStats = getAnonStats(7, '');
    const accountRequests = listAccountRequests();
    const changelogs = listChangelogs();
    const roadmapItems = listRoadmapAdmin();
    const adminAudit = listAdminAudit(300);
    res.render("admin-dashboard", {
      config, userStates, matrixSections, submissions,
      allWikiPagesSorted, galleryImages, connectionLogs,
      aiProfiles, fantasyWikiPages,
      anonStats, accountRequests,
      changelogs, roadmapItems, adminAudit,
      adminUsers: listAdminUsers(),
      adminError: adminError || null,
    });
  }

  // ── Gestion des profils ──────────────────────────────
  router.post("/profils", requireAdmin, (req, res) => {
    const nom = String(req.body.nom || "").trim();
    const username = nom.toLowerCase();
    const displayName = nom;
    const password = String(req.body.password || "");
    const role = String(req.body.role || "normal");
    const isAdmin = role === "admin";
    const isTest = role === "test";

    if (!nom || !password) {
      return renderAdmin(req, res, "Le nom et le mot de passe sont obligatoires.");
    }
    if (getUserByUsername(username)) {
      return renderAdmin(req, res, "Ce nom d'utilisateur existe déjà.");
    }
    const email = String(req.body.email || "").trim();
    if (email && getUserByEmail(email)) {
      return renderAdmin(req, res, "Cette adresse mail est déjà utilisée par un autre profil.");
    }

    const newId = createUser({ username, displayName, passwordHash: hashPassword(password), isAdmin, isTest });

    const sexeRaw = String(req.body.sexe || "");
    const sexe = SEXE_VALUES.includes(sexeRaw) ? sexeRaw : "";
    const birthYear = req.body.birth_year ? Number(req.body.birth_year) || null : null;
    const orientation = String(req.body.orientation || "");
    if (email || sexe || birthYear || orientation) {
      updateOwnProfile(newId, { displayName, email, sexe, birthYear });
      if (orientation) updateUserSettings(newId, { orientation });
    }

    logAdminAudit(req.session?.userId, req.user?.displayName || 'admin', 'create', 'user', newId, displayName);
    res.redirect("/ponhgup#tab-utilisateurs");
  });

  // Modifie l'identite et les roles (admin/test) d'un profil existant.
  // Un admin ne peut pas se retirer lui-meme le role admin (meme risque de
  // verrouillage que pour la suppression, deja empechee plus bas).
  router.post("/profils/:id/edit", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const existing = Number.isInteger(id) ? getUserById(id) : null;
    if (!existing) return res.redirect("/ponhgup#tab-utilisateurs");

    const nom = String(req.body.nom || "").trim();
    const username = nom.toLowerCase();
    const displayName = nom;
    if (!nom) return renderAdmin(req, res, "Le nom est obligatoire.");

    const dupe = getUserByUsername(username);
    if (dupe && dupe.id !== id) {
      return renderAdmin(req, res, "Ce nom d'utilisateur existe déjà.");
    }
    const email = String(req.body.email || "").trim();
    const emailDupe = getUserByEmail(email, id);
    if (email && emailDupe) {
      return renderAdmin(req, res, "Cette adresse mail est déjà utilisée par un autre profil.");
    }

    const role = String(req.body.role || "normal");
    const isAdmin = id === req.session.userId ? true : role === "admin";
    const isTest = id !== req.session.userId && role === "test";
    const sexeRaw = String(req.body.sexe || "");
    const sexe = SEXE_VALUES.includes(sexeRaw) ? sexeRaw : "";
    const canSeeOwned = req.body.can_see_owned === "on";
    updateUser(id, { username, displayName, isAdmin, isTest, sexe, canSeeOwned });

    const birthYear = req.body.birth_year ? Number(req.body.birth_year) || null : null;
    const orientation = String(req.body.orientation || "");
    updateOwnProfile(id, { displayName, email, sexe, birthYear });
    if (orientation !== undefined) updateUserSettings(id, { orientation });

    // Mode couple : "Aucun" (champ vide) délie, sinon lie aux deux profils
    // en miroir (voir setCouplePartners, remplace toute liaison existante).
    const partnerIdRaw = String(req.body.partner_id || "");
    const partnerId = partnerIdRaw ? Number(partnerIdRaw) : null;
    if (partnerId && Number.isInteger(partnerId) && partnerId !== id) {
      setCouplePartners(id, partnerId);
    } else if (!partnerIdRaw) {
      clearCouplePartner(id);
    }

    res.redirect("/ponhgup#tab-utilisateurs");
  });

  router.post("/profils/:id/password", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const password = String(req.body.password || "");
    if (password && Number.isInteger(id)) {
      updateUserPassword(id, hashPassword(password));
      afterPasswordChange(id, req, req.sessionID);
    }
    res.redirect("/ponhgup#tab-utilisateurs");
  });

  // Attribuer des lootboxes à un utilisateur
  // Attribuer des lootboxes à un utilisateur
  router.post("/profils/:id/grant-lootbox", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const count = Math.min(20, Math.max(1, parseInt(req.body.count, 10) || 1));
    if (Number.isInteger(id)) grantLootbox(id, count);
    res.redirect(`/ponhgup/utilisateur/${id}`);
  });

  router.post("/profils/:id/reset-progress", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (Number.isInteger(id)) resetUserLootboxProgress(id);
    res.redirect(`/ponhgup/utilisateur/${id}`);
  });

  router.post("/utilisateur/:id/grant-image", requireAdmin, (req, res) => {
    const userId = Number(req.params.id);
    const imageId = Number(req.body.imageId);
    if (!Number.isInteger(userId) || !Number.isInteger(imageId) || imageId <= 0) {
      return res.redirect(`/ponhgup/utilisateur/${userId}/images`);
    }
    grantSpecificImageToUser(userId, imageId);
    res.redirect(`/ponhgup/utilisateur/${userId}/images`);
  });

  router.post("/profils/:id/delete", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (Number.isInteger(id) && id !== req.session.userId) {
      const targetUser = getUserById(id);
      const label = targetUser ? targetUser.displayName : '';
      if (targetUser && targetUser.email) {
        const siteUrl = (req.secure ? "https" : "http") + "://" + req.get("host");
        sendMail({
          to: targetUser.email,
          subject: "Votre compte a été supprimé — Confidences",
          text: `Bonjour ${targetUser.displayName},\n\nVotre compte a été supprimé par un administrateur.\nSi vous pensez qu'il s'agit d'une erreur, contactez la personne qui gère le site.`,
          html: emailHtml({
            title: "Compte supprimé",
            body: `<p>Bonjour <strong>${targetUser.displayName}</strong>,</p><p>Votre compte a &eacute;t&eacute; supprim&eacute; par un administrateur.</p><p style="color:#6b7280">Si vous pensez qu&rsquo;il s&rsquo;agit d&rsquo;une erreur, contactez la personne qui g&egrave;re le site.</p>`,
            siteUrl,
          }),
        });
      }
      deleteUser(id);
      logAdminAudit(req.session?.userId, req.user?.displayName || 'admin', 'delete', 'user', id, label);
    }
    res.redirect("/ponhgup#tab-utilisateurs");
  });

  router.post("/profils/:id/status", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    const status = String(req.body.status || '');
    if (!Number.isInteger(id) || !['actif', 'restreint', 'bloque'].includes(status)) {
      return res.status(400).json({ error: 'invalid' });
    }
    const targetUser = getUserById(id);
    setUserAccountStatus(id, status);
    logAdminAudit(req.session?.userId, req.user?.displayName || 'admin', 'status:' + status, 'user', id, '');
    // Email si restriction ou blocage
    if (targetUser && targetUser.email && status !== 'actif') {
      const siteUrl = (req.secure ? "https" : "http") + "://" + req.get("host");
      const isBloque = status === 'bloque';
      sendMail({
        to: targetUser.email,
        subject: (isBloque ? "Compte suspendu" : "Compte restreint") + " — Confidences",
        text: isBloque
          ? `Bonjour ${targetUser.displayName},\n\nVotre compte a été suspendu par un administrateur. Vous ne pouvez plus vous connecter.\nSi vous pensez qu'il s'agit d'une erreur, contactez la personne qui gère le site.`
          : `Bonjour ${targetUser.displayName},\n\nVotre compte a été restreint par un administrateur. Certaines fonctionnalités peuvent être limitées.\nSi vous pensez qu'il s'agit d'une erreur, contactez la personne qui gère le site.`,
        html: emailHtml({
          title: isBloque ? "Compte suspendu" : "Compte restreint",
          body: isBloque
            ? `<p>Bonjour <strong>${targetUser.displayName}</strong>,</p><p>Votre compte a &eacute;t&eacute; <strong>suspendu</strong> par un administrateur. Vous ne pouvez plus vous connecter.</p><p style="color:#6b7280">Si vous pensez qu&rsquo;il s&rsquo;agit d&rsquo;une erreur, contactez la personne qui g&egrave;re le site.</p>`
            : `<p>Bonjour <strong>${targetUser.displayName}</strong>,</p><p>Votre compte a &eacute;t&eacute; <strong>restreint</strong> par un administrateur. Certaines fonctionnalit&eacute;s peuvent &ecirc;tre limit&eacute;es.</p><p style="color:#6b7280">Si vous pensez qu&rsquo;il s&rsquo;agit d&rsquo;une erreur, contactez la personne qui g&egrave;re le site.</p>`,
          siteUrl,
        }),
      });
    }
    res.json({ ok: true });
  });

  router.post("/profils/:id/contact-admin-visible", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid' });
    setAdminContactVisible(id, !!req.body.visible);
    res.json({ ok: true });
  });

  router.post("/profils/:id/admin-tag", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid' });
    const { tag, note } = req.body;
    setAdminTag(id, tag, note || '');
    res.json({ ok: true });
  });

  router.get("/profils/:id/recent-activity", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid' });
    res.json(getRecentActivity(id));
  });

  router.post("/profils/:id/reset-pwd", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    const password = String(req.body.password || '').trim();
    if (!Number.isInteger(id) || password.length < 6) return res.status(400).json({ error: 'invalid' });
    updateUserPassword(id, hashPassword(password));
    afterPasswordChange(id, req, req.sessionID);
    res.json({ ok: true });
  });

  // ── Newsletter admin ──────────────────────────────────────────────────────
  router.get("/newsletter", requireAdmin, (req, res) => {
    const subscribers = listNewsletterSubscribers();
    res.render("admin-newsletter", { config, subscribers, sent: req.query.sent || null, error: null });
  });

  router.post("/newsletter", requireAdmin, express.urlencoded({ extended: false }), async (req, res) => {
    const subject = String(req.body.subject || "").trim();
    const body    = String(req.body.body || "").trim();
    if (!subject || !body) {
      return res.render("admin-newsletter", {
        config, subscribers: listNewsletterSubscribers(),
        sent: null, error: "Objet et corps sont obligatoires.",
      });
    }
    const siteUrl = (req.secure ? "https" : "http") + "://" + req.get("host");
    const subscribers = listNewsletterSubscribers();
    let ok = 0, fail = 0;
    for (const sub of subscribers) {
      const token = getOrCreateNewsletterToken(sub.id);
      const unsubscribeUrl = siteUrl + "/newsletter/unsubscribe/" + token;
      const bodyHtml = body.replace(/\n\n+/g, '</p><p>').replace(/\n/g, '<br>').replace(/^/, '<p>').replace(/$/, '</p>');
      const sent = await sendMail({
        to: sub.email,
        subject,
        text: body + "\n\n--\nSe désinscrire : " + unsubscribeUrl,
        html: emailHtml({ title: subject, body: bodyHtml, siteUrl, unsubscribeUrl }),
      });
      if (sent) ok++; else fail++;
    }
    logAdminAudit(req.session?.userId, req.user?.displayName || 'admin', 'newsletter', 'mail', 0, subject);
    res.redirect("/ponhgup/newsletter?sent=" + ok);
  });

  // Teinte du volet, même logique que src/routes/favorites.js pour le profil
  // du visiteur (admin violet, test orange, sinon bleu) — ici appliquée au
  // rôle du profil CONSULTÉ, pas de l'admin qui regarde.
  function roleHue(user) {
    if (user.isAdmin) return 262;
    if (user.isTest) return 32;
    return 217;
  }

  // Volet gauche "Activité utilisateur" (admin uniquement, voir requireAdmin
  // sur chacune de ces routes) : items notés (rating/flame) ou mis en favori
  // par ce profil, pour un type de contenu donné.
  function ratedOrFavorited(userId, itemType, listFn) {
    const withReactions = mergeUserReactions(listFn(), userId, itemType);
    const favIds = new Set(
      listFavoriteRows(userId).filter((r) => r.item_type === itemType).map((r) => r.item_id)
    );
    return withReactions.filter((it) => it.rating > 0 || it.flame || favIds.has(it.id));
  }

  // Rattache le nombre de vues (déjà calculé par getUserDetail) aux objets
  // contenu complets (image, note...), pour affichage en carte.
  function withViewCounts(viewCounts, idKey, userId, itemType, listFn) {
    const withReactions = mergeUserReactions(listFn(), userId, itemType);
    const byId = {};
    withReactions.forEach((it) => { byId[it.id] = it; });
    return viewCounts
      .map((v) => {
        const item = byId[v[idKey]];
        return item ? Object.assign({}, item, { viewCount: v.viewCount }) : null;
      })
      .filter(Boolean);
  }

  router.get("/utilisateur/:id", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const detail = Number.isInteger(id) ? getUserDetail(id) : null;
    if (!detail) return res.redirect("/ponhgup#tab-utilisateurs");
    const lootboxCount = getLootboxCount(detail.user.id);
    const inviteCount = getUserInviteStats(detail.user.id).total;
    const codexNotes = countUserNotes(detail.user.id, 'wiki');
    const imagesNotees = countUserNotes(detail.user.id, 'gallery');
    const bdNotees = countUserNotes(detail.user.id, 'bd');
    const histoiresNotees = countUserNotes(detail.user.id, 'nouvelle');
    const recentPings = listPagePingsForUser(detail.user.id, 8);
    const connectionLogs = listConnectionLogsForUser(detail.user.id, 4);
    let profileThumb = null;
    if (detail.user.profileImageId) {
      const img = getGalleryImage(detail.user.profileImageId);
      if (img) {
        try {
          const paths = typeof img.imagePaths === 'string' ? JSON.parse(img.imagePaths) : (img.imagePaths || []);
          profileThumb = paths[0] || null;
        } catch (_) {}
      }
    }
    const allUsers = listUsers().map(u => ({ id: u.id, displayName: u.display_name || u.username })).filter(u => u.id !== id);
    const currentPartner = detail.user.partnerId ? getUserById(detail.user.partnerId) : null;
    res.render("admin-user-synthese", { config, detail, lootboxCount, inviteCount, codexNotes, imagesNotees, bdNotees, histoiresNotees, recentPings, connectionLogs, profileThumb, allUsers, currentPartner, roleHue: roleHue(detail.user) });
  });

  router.post("/utilisateur/:id/couple", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.redirect("/ponhgup");
    const partnerIdRaw = String(req.body.partner_id || "").trim();
    if (partnerIdRaw === "") {
      clearCouplePartner(id);
    } else {
      const partnerId = Number(partnerIdRaw);
      if (Number.isInteger(partnerId) && partnerId !== id) {
        setCouplePartners(id, partnerId);
      }
    }
    res.redirect("/ponhgup/utilisateur/" + id);
  });

  router.post("/utilisateur/:id/set-profile-public", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.redirect("/ponhgup");
    const val = req.body.profile_public === "1" ? 1 : 0;
    _db.prepare("UPDATE users SET profile_public = ? WHERE id = ?").run(val, id);
    res.redirect("/ponhgup/utilisateur/" + id);
  });

  router.get("/utilisateur/:id/quizz", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const detail = Number.isInteger(id) ? getUserDetail(id) : null;
    if (!detail) return res.redirect("/ponhgup#tab-utilisateurs");
    const attempt = getAttempt(tokenForUser(detail.user));
    const liveScores = attempt ? computeScores(config, attempt.data) : null;
    const matrixSections = config.sections.filter((s) => s.type === "matrix");
    const lootboxCount = getLootboxCount(detail.user.id);
    const customQuizAnswers = getAllCustomQuizAnswersForUser(id);
    res.render("admin-user-detail", { config, detail, attempt, liveScores, matrixSections, lootboxCount, customQuizAnswers, roleHue: roleHue(detail.user) });
  });

  router.get("/utilisateur/:id/codex", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const detail = Number.isInteger(id) ? getUserDetail(id) : null;
    if (!detail) return res.redirect("/ponhgup#tab-utilisateurs");
    const allWikiWithReactions = mergeUserReactions(listWikiPages(), id, "wiki");
    const favIds = new Set(listFavoriteRows(id).filter(r => r.item_type === "wiki").map(r => r.item_id));
    const items     = allWikiWithReactions.filter(p => p.rating > 0 || p.flame || favIds.has(p.id));
    const readLater = allWikiWithReactions.filter(p => p.readLater);
    const interested = allWikiWithReactions.filter(p => p.interested);
    const practiced  = allWikiWithReactions.filter(p => p.practiced);
    const notes      = listUserWikiNotes(id);
    const topViews   = withViewCounts(detail.wikiViewCounts, "pageId", id, "wiki", listWikiPages);
    const featuredIds = new Set(getCodexFeatured(id));
    const allPages   = listWikiPages().sort((a, b) => a.title.localeCompare(b.title, "fr", { sensitivity: "base" }));
    res.render("admin-user-codex", { config, detail, items, topViews, readLater, interested, practiced, notes, featuredIds, allPages, roleHue: roleHue(detail.user) });
  });

  router.get("/utilisateur/:id/commentaires", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const detail = Number.isInteger(id) ? getUserDetail(id) : null;
    if (!detail) return res.redirect("/ponhgup#tab-utilisateurs");
    const notes = listUserWikiNotes(id);
    res.render("admin-user-commentaires", { config, detail, notes, roleHue: roleHue(detail.user) });
  });

  router.post("/utilisateur/:id/codex-featured/add", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const pageId = Number(req.body.pageId);
    if (Number.isInteger(id) && Number.isInteger(pageId) && pageId > 0) addCodexFeatured(id, pageId);
    res.redirect(`/ponhgup/utilisateur/${id}/codex#tab-pour-toi`);
  });

  router.post("/utilisateur/:id/codex-featured/remove", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const pageId = Number(req.body.pageId);
    if (Number.isInteger(id) && Number.isInteger(pageId)) removeCodexFeatured(id, pageId);
    res.redirect(`/ponhgup/utilisateur/${id}/codex#tab-pour-toi`);
  });

  router.get("/utilisateur/:id/images", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const detail = Number.isInteger(id) ? getUserDetail(id) : null;
    if (!detail) return res.redirect("/ponhgup#tab-utilisateurs");
    const items = ratedOrFavorited(id, "gallery", listGalleryImages);
    const topViews = withViewCounts(detail.galViewCounts, "galleryId", id, "gallery", listGalleryImages);
    const ownedImageIds = new Set(getUserOwnedImageIds(id));
    res.render("admin-user-images", { config, detail, items, topViews, ownedImageIds, roleHue: roleHue(detail.user) });
  });

  router.get("/utilisateur/:id/bd", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const detail = Number.isInteger(id) ? getUserDetail(id) : null;
    if (!detail) return res.redirect("/ponhgup#tab-utilisateurs");
    const items = ratedOrFavorited(id, "bd", listBdBooks);
    const topViews = withViewCounts(detail.bdViewCounts, "bookId", id, "bd", listBdBooks);
    res.render("admin-user-bd", { config, detail, items, topViews, roleHue: roleHue(detail.user) });
  });

  router.get("/utilisateur/:id/activite", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const detail = Number.isInteger(id) ? getUserDetail(id) : null;
    if (!detail) return res.redirect("/ponhgup#tab-utilisateurs");
    const feed = [];
    detail.recentWikiViews.forEach((v) => feed.push({ type: "wiki",    label: v.title,    at: v.createdAt,  href: "/wiki/"    + v.pageId }));
    detail.recentGalViews.forEach((v) => feed.push({ type: "gallery",  label: v.title,    at: v.createdAt,  href: null, imagePath: v.imagePath || null, galleryId: v.galleryId }));
    detail.recentBdViews.forEach((v)  => feed.push({ type: "bd",       label: v.title,    at: v.createdAt,  href: "/bd/"      + v.bookId }));
    // Pings de navigation : personnages, parodies, quiz, nouvelles, etc.
    // On exclut les chemins déjà couverts par les tables de vues dédiées,
    // les doublons fallback (Wiki /, Galerie /, Bd /) et les chemins admin.
    listPagePingsForUser(id, 200).forEach((p) => {
      const lbl = p.label || '';
      const skip = (
        lbl.startsWith('Codex :')    ||
        lbl.startsWith('BD :')       ||
        lbl.startsWith('Histoire :') ||
        lbl.startsWith('Image :')    ||
        lbl.startsWith('Wiki /')     ||
        lbl.startsWith('Galerie')    ||
        lbl.startsWith('Ponhgup')    ||
        lbl === 'Admin'
      );
      if (skip) return;
      const type = lbl.startsWith('Quiz') ? 'quiz' : 'nav';
      feed.push({ type, label: lbl, at: p.at, href: null });
    });
    feed.sort((a, b) => new Date(b.at) - new Date(a.at));
    res.render("admin-user-activite", { config, detail, feed, roleHue: roleHue(detail.user) });
  });

  router.get("/utilisateur/:id/connexions", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const detail = Number.isInteger(id) ? getUserDetail(id) : null;
    if (!detail) return res.redirect("/ponhgup#tab-utilisateurs");
    const connectionLogs = listConnectionLogsForUser(id, 30);
    const sessions = listActivitySessions(id, 30);
    res.render("admin-user-connexions", { config, detail, connectionLogs, sessions, roleHue: roleHue(detail.user) });
  });

  router.get("/utilisateur/:id/coffre", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const detail = Number.isInteger(id) ? getUserDetail(id) : null;
    if (!detail) return res.redirect("/ponhgup#tab-utilisateurs");
    const coffre = getAllUserCoffreAdmin(id);
    res.render("admin-user-coffre", { config, detail, coffre, roleHue: roleHue(detail.user) });
  });

  // ── "À lire plus tard" (Codex) d'un profil, réservé à l'admin — lecture
  // seule, même liste que /favoris/a-lire-plus-tard côté profil lui-même.
  router.get("/utilisateur/:id/a-lire-plus-tard", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const detail = Number.isInteger(id) ? getUserDetail(id) : null;
    if (!detail) return res.redirect("/ponhgup#tab-utilisateurs");
    const items = mergeUserReactions(listWikiPages(), id, "wiki").filter((p) => p.readLater);
    res.render("admin-user-lire-plus-tard", { config, detail, items, roleHue: roleHue(detail.user) });
  });

  // ── Collections (Galerie) d'un profil, réservé à l'admin — lecture seule,
  // même donnée que /favoris/collections côté profil lui-même (voir
  // listCollections/getCollection/getCollectionImages dans src/db.js).
  router.get("/utilisateur/:id/collections", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const detail = Number.isInteger(id) ? getUserDetail(id) : null;
    if (!detail) return res.redirect("/ponhgup#tab-utilisateurs");
    const collections = listCollections(id);
    res.render("admin-user-collections", { config, detail, collections, roleHue: roleHue(detail.user) });
  });

  router.get("/utilisateur/:id/collections/:cid", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const cid = Number(req.params.cid);
    const detail = Number.isInteger(id) ? getUserDetail(id) : null;
    const collection = Number.isInteger(cid) ? getCollection(cid) : null;
    if (!detail || !collection || collection.userId !== id) return res.redirect("/ponhgup/utilisateur/" + id + "/collections");
    const items = getCollectionImages(cid);
    res.render("admin-user-collection-detail", { config, detail, collection, items, roleHue: roleHue(detail.user) });
  });

  // ── Récompenses ─────────────────────────────────────────────────────────
  router.get("/recompenses", requireAdmin, (req, res) => {
    const lootboxConfig = getLootboxConfig();
    const charms = listCharms();
    const section = ['accueil', 'images', 'charms', 'themes', 'config', 'bannieres'].includes(req.query.section) ? req.query.section : 'accueil';
    const images = listGalleryImages().map(img => {
      const imagePaths = img.imagePaths || [];
      return { id: img.id, title: img.title || '', rarity: img.rarity || 'common', thumb: imagePaths[0] || null, src: imagePaths[0] || null, lootboxExcluded: img.lootboxExcluded, isBanner: img.isBanner, bannerPanX: img.bannerPanX, bannerPanY: img.bannerPanY };
    });
    const rarities = ['common','rare','epic','legendary','mythic'];
    const imageStats = Object.fromEntries(rarities.map(r => [r, images.filter(i => i.rarity === r).length]));
    const charmStats = Object.fromEntries(rarities.map(r => [r, charms.filter(c => c.rarity === r).length]));
    const themeStats = Object.fromEntries(rarities.map(r => [r, (THEME_DEFINITIONS||[]).filter(t => t.rarity === r).length]));
    const themeAlways = (THEME_DEFINITIONS||[]).filter(t => t.always).length;
    const wikiCards = listWikiPagesForCards();
    const cardStats = getCardStats();
    const cardStatsByRarity = Object.fromEntries(rarities.map(r => [r, wikiCards.filter(c => c.cardRarity === r).length]));
    const personnageCards = listProtagonistesForCards();
    const personnageCardStatsByRarity = Object.fromEntries(rarities.map(r => [r, personnageCards.filter(c => c.cardRarity === r).length]));
    const classeurs = listClasseurs();
    const banners = listProfileBanners();
    const bannerStats = Object.fromEntries(rarities.map(r => [r, banners.filter(b => b.rarity === r).length]));
    res.render("admin-recompenses", { config, lootboxConfig, charms, section, images, themeDefs: THEME_DEFINITIONS, imageStats, charmStats, themeStats, themeAlways, wikiCards, cardStats, cardStatsByRarity, personnageCards, personnageCardStatsByRarity, passifs: PASSIFS, actionEffets: ACTION_EFFETS, classeurs, banners, bannerStats });
  });

  router.post("/recompenses/config", requireAdmin, express.urlencoded({ extended: false }), (req, res) => {
    const tiers = ['common', 'rare', 'epic', 'legendary', 'mythic'];
    for (const tier of tiers) {
      if (req.body[`weight_${tier}`] !== undefined) setLootboxConfigKey(`weight_${tier}`, req.body[`weight_${tier}`]);
      if (req.body[`buy_${tier}`]    !== undefined) setLootboxConfigKey(`buy_${tier}`,    req.body[`buy_${tier}`]);
      if (req.body[`sell_${tier}`]   !== undefined) setLootboxConfigKey(`sell_${tier}`,   req.body[`sell_${tier}`]);
    }
    res.redirect("/ponhgup/recompenses?section=config");
  });

  router.post("/recompenses/charms/:id/rarity", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    const rarity = String(req.body.rarity || '');
    const ok = setCharmRarity(id, rarity);
    res.json({ ok });
  });

  router.post("/recompenses/themes/:key/rarity", requireAdmin, express.json(), (req, res) => {
    const ok = setThemeRarity(req.params.key, String(req.body.rarity || ''));
    res.json({ ok });
  });

  router.post("/recompenses/images-profil/:id/title", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    setImageTitle(id, req.body.title || '');
    res.json({ ok: true });
  });

  router.post("/recompenses/images-profil/:id/rarity", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    const rarity = String(req.body.rarity || '');
    const VALID = ['common', 'rare', 'epic', 'legendary', 'mythic'];
    if (!VALID.includes(rarity)) return res.json({ ok: false });
    setImageRarity(id, rarity);
    res.json({ ok: true, rarity });
  });

  router.post("/recompenses/images-profil/:id/banner", requireAdmin, express.json(), (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!id) return res.json({ ok: false });
    const isBanner = !!req.body.isBanner;
    const panX = typeof req.body.panX === 'number' ? req.body.panX : 0.5;
    const panY = typeof req.body.panY === 'number' ? req.body.panY : 0.5;
    setGalleryImageBanner(id, { isBanner, panX, panY });
    if (isBanner) {
      // Créer la bannière dans profile_banners si elle n'existe pas encore
      if (!getProfileBannerByGalleryImageId(id)) {
        const img = getGalleryImage(id);
        const imagePath = img && img.imagePaths && img.imagePaths[0] ? img.imagePaths[0] : '';
        const bannerId = insertProfileBanner({ title: img ? (img.title || '') : '', rarity: 'common', imagePath, galleryImageId: id });
        setProfileBannerPan(bannerId, panX, panY);
      } else {
        // Mettre à jour le pan si la bannière existe déjà
        const existing = getProfileBannerByGalleryImageId(id);
        if (existing) setProfileBannerPan(existing.id, panX, panY);
      }
    } else {
      deleteProfileBannerByGalleryImageId(id);
    }
    res.json({ ok: true });
  });

  router.post("/recompenses/images-profil/:id/lootbox-excluded", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    setImageLootboxExcluded(id, !!req.body.excluded);
    res.json({ ok: true });
  });

  // ── Liste utilisateurs pour le sélecteur de cadeau ────────────────────────
  router.get("/users-for-gift", requireAdmin, (req, res) => {
    const q = (req.query.q || '').toLowerCase().trim();
    const users = listUsers().map(u => ({ id: u.id, username: u.username, displayName: u.display_name || u.username }));
    const filtered = q ? users.filter(u => u.username.toLowerCase().includes(q) || u.displayName.toLowerCase().includes(q)) : users;
    res.json({ users: filtered.slice(0, 30) });
  });

  // ── Offrir un item (image ou charme) à un utilisateur ─────────────────────
  router.post("/recompenses/gift", requireAdmin, express.json(), (req, res) => {
    const targetUserId = parseInt(req.body.targetUserId, 10);
    if (!targetUserId) return res.json({ ok: false, error: 'params_invalides' });
    const targetUser = getUserById(targetUserId);
    if (!targetUser) return res.json({ ok: false, error: 'utilisateur_introuvable' });
    // Bulk gift: array of items
    if (Array.isArray(req.body.items)) {
      for (const item of req.body.items) {
        const itemType = String(item.type || '');
        if (!['charm', 'image', 'theme'].includes(itemType)) continue;
        if (itemType === 'theme') {
          const themeKey = String(item.id || '');
          if (!themeKey) continue;
          grantGiftLootbox(targetUserId, { type: 'theme', themeKey });
        } else {
          const itemId = parseInt(item.id, 10);
          if (isNaN(itemId)) continue;
          grantGiftLootbox(targetUserId, { type: itemType, ...(itemType === 'charm' ? { charmId: itemId } : { imageId: itemId }) });
        }
      }
      return res.json({ ok: true, username: targetUser.username || targetUser.display_name || String(targetUserId) });
    }
    // Single gift
    const itemType = String(req.body.type || '');
    const itemId   = parseInt(itemType === 'image' ? req.body.imageId : req.body.charmId, 10);
    if (!['charm', 'image'].includes(itemType) || isNaN(itemId)) {
      return res.json({ ok: false, error: 'params_invalides' });
    }
    grantGiftLootbox(targetUserId, { type: itemType, ...(itemType === 'charm' ? { charmId: itemId } : { imageId: itemId }) });
    res.json({ ok: true, username: targetUser.username || targetUser.display_name || String(targetUserId) });
  });

  router.post("/recompenses/gift-joker", requireAdmin, express.json(), (req, res) => {
    const targetUserId = parseInt(req.body.targetUserId, 10);
    const jokerType = req.body.jokerType === 'charm' ? 'charm' : 'image';
    if (!targetUserId) return res.json({ ok: false, error: 'params_invalides' });
    const user = getUserById(targetUserId);
    if (!user) return res.json({ ok: false, error: 'utilisateur_introuvable' });
    grantGiftLootbox(targetUserId, { type: 'joker', jokerType });
    res.json({ ok: true, username: user.username || user.display_name || String(targetUserId) });
  });

  router.post("/recompenses/gift-coins", requireAdmin, express.json(), (req, res) => {
    const targetUserId = parseInt(req.body.targetUserId, 10);
    const amount = parseInt(req.body.amount, 10) || 0;
    if (!targetUserId || amount <= 0) return res.json({ ok: false, error: 'params_invalides' });
    const user = getUserById(targetUserId);
    if (!user) return res.json({ ok: false, error: 'utilisateur_introuvable' });
    grantGiftLootbox(targetUserId, { type: 'coins', amount });
    res.json({ ok: true, username: user.username || user.display_name || String(targetUserId) });
  });

  // ── Bannières profil ─────────────────────────────────────────────────────
  router.post("/recompenses/banners", requireAdmin, bannerUpload.array("images", 20), async (req, res) => {
    const files = req.files || [];
    if (!files.length) return res.json({ ok: false, error: 'no_file' });
    const { title = '', rarity = 'common' } = req.body;
    const created = [];
    for (const file of files) {
      try { await sanitizeUpload(file); } catch (_) { continue; }
      const urlPath = `/uploads/banners/${file.filename}`;
      generateThumb(urlPath).catch(() => {});
      const id = insertProfileBanner({ title, rarity, imagePath: urlPath, displayHeight: 160 });
      const banner = getProfileBanner(id);
      if (banner) created.push(banner);
    }
    if (!created.length) return res.json({ ok: false, error: 'fichier_invalide' });
    res.json({ ok: true, count: created.length, banners: created });
  });

  router.post("/recompenses/banners/:id/rarity", requireAdmin, express.json(), (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { rarity } = req.body;
    const ok = setProfileBannerRarity(id, rarity);
    res.json({ ok });
  });

  router.post("/recompenses/banners/:id/title", requireAdmin, express.json(), (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { title } = req.body;
    const ok = setProfileBannerTitle(id, title);
    res.json({ ok });
  });

  router.post("/recompenses/banners/:id/height", requireAdmin, express.json(), (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { height } = req.body;
    const ok = setProfileBannerHeight(id, height);
    const banner = getProfileBanner(id);
    res.json({ ok, displayHeight: banner ? banner.displayHeight : null });
  });

  router.post("/recompenses/banners/:id/pan", requireAdmin, express.json(), (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { panX, panY } = req.body;
    const ok = setProfileBannerPan(id, panX, panY);
    res.json({ ok });
  });

  router.delete("/recompenses/banners/:id", requireAdmin, (req, res) => {
    const id = parseInt(req.params.id, 10);
    const result = deleteProfileBannerById(id);
    if (!result) return res.json({ ok: false, error: 'not_found' });
    // Delete image file + thumb
    if (result.imagePath) {
      const diskPath = path.join(__dirname, "..", "..", "data", result.imagePath.replace(/^\/+/, ''));
      try { fs.unlinkSync(diskPath); } catch (_) {}
      const thumbPath = diskPath.replace(/\.[a-zA-Z0-9]+$/, '-thumb.webp');
      try { fs.unlinkSync(thumbPath); } catch (_) {}
    }
    res.json({ ok: true });
  });

  // ── Suppression en masse images ────────────────────────────────────────────
  router.post("/recompenses/images-profil/bulk-delete", requireAdmin, express.json(), (req, res) => {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number).filter(Boolean) : [];
    if (!ids.length) return res.json({ ok: false, error: 'aucun_id' });
    for (const id of ids) { try { deleteGalleryImage(id); } catch (_) {} }
    res.json({ ok: true, deleted: ids });
  });

  // ── Suppression en masse charmes ───────────────────────────────────────────
  router.post("/recompenses/charms/bulk-delete", requireAdmin, express.json(), (req, res) => {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number).filter(Boolean) : [];
    if (!ids.length) return res.json({ ok: false, error: 'aucun_id' });
    for (const id of ids) { try { deleteCharmById(id); } catch (_) {} }
    res.json({ ok: true, deleted: ids });
  });

  // ── Cartes Codex — rareté + résumé ────────────────────────────────────────
  router.post("/recompenses/cards/:id/rarity", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    const rarity = String(req.body.rarity || '');
    const ok = setWikiCardRarity(id, rarity);
    res.json({ ok });
  });

  router.post("/recompenses/cards/:id/summary", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    const summary = String(req.body.summary || '').trim();
    updateWikiCardSummary(id, summary || null);
    res.json({ ok: true });
  });

  // ── Cartes Personnages — description ─────────────────────────────────────
  router.post("/recompenses/personnages/:id/description", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    setPersonnageDescription(id, req.body.description || '');
    res.json({ ok: true });
  });

  // ── Cartes Personnages — stats de combat ──────────────────────────────────
  router.post("/recompenses/personnages/:id/stats", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    setPersonnageCardStats(id, {
      vitesse: req.body.vitesse, defense: req.body.defense,
      domSub: req.body.domSub, orientation: req.body.orientation,
      pv: req.body.pv,
      passif: req.body.passif,
      affinites: req.body.affinites,
      actionPrelimName: req.body.actionPrelimName, actionPrelimPower: req.body.actionPrelimPower, actionPrelimEffet: req.body.actionPrelimEffet,
      actionActeName: req.body.actionActeName, actionActePower: req.body.actionActePower, actionActeEffet: req.body.actionActeEffet,
      actionFinitionName: req.body.actionFinitionName, actionFinitionPower: req.body.actionFinitionPower, actionFinitionEffet: req.body.actionFinitionEffet,
    });
    res.json({ ok: true });
  });

  // ── Cartes Personnages — classeur ─────────────────────────────────────────
  router.post("/recompenses/personnages/:id/classeur", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    const classeurId = req.body.classeurId ? Number(req.body.classeurId) : null;
    setPersonnageClasseur(id, classeurId);
    res.json({ ok: true });
  });


  // ── Cartes Codex — classeur (une carte = un seul classeur à la fois) ──────
  router.post("/recompenses/cards/:id/classeur", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    const classeurId = req.body.classeurId ? Number(req.body.classeurId) : null;
    setWikiCardClasseur(id, classeurId);
    res.json({ ok: true });
  });

  // ── Classeurs — CRUD ───────────────────────────────────────────────────────
  router.get("/recompenses/classeurs", requireAdmin, (req, res) => {
    res.json({ ok: true, classeurs: listClasseurs() });
  });

  router.post("/recompenses/classeurs", requireAdmin, express.json(), (req, res) => {
    const { name, slug, description, color, sortOrder, isPublished, special } = req.body;
    if (!name) return res.json({ ok: false, error: 'Nom requis' });
    const id = createClasseur({ name, slug: slug || name, description, color, sortOrder, isPublished: isPublished !== false, special });
    res.json({ ok: true, id, classeur: getClasseur(id) });
  });

  router.put("/recompenses/classeurs/:id", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    updateClasseur(id, req.body);
    res.json({ ok: true, classeur: getClasseur(id) });
  });

  router.delete("/recompenses/classeurs/:id", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    deleteClasseur(id);
    res.json({ ok: true });
  });

  // ── Races / Espèces ───────────────────────────────────────────────────────
  router.get("/races", requireAdmin, (req, res) => {
    res.json({ ok: true, races: listRaces() });
  });
  router.post("/races", requireAdmin, express.json(), (req, res) => {
    const { name, description, color, icon, nature, sortOrder } = req.body;
    if (!name) return res.json({ ok: false, error: 'Nom requis' });
    const id = createRace({ name, description, color, icon, nature, sortOrder });
    res.json({ ok: true, id, race: getRace(id) });
  });
  router.put("/races/:id", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    updateRace(id, req.body);
    res.json({ ok: true, race: getRace(id) });
  });
  router.delete("/races/:id", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    deleteRace(id);
    res.json({ ok: true });
  });
  router.get("/races/:id/clans", requireAdmin, (req, res) => {
    res.json({ ok: true, clans: listClansForRace(Number(req.params.id)) });
  });
  router.post("/races/:id/clans", requireAdmin, express.json(), (req, res) => {
    const raceId = Number(req.params.id);
    const { name, description, color, sortOrder } = req.body;
    if (!raceId || !name) return res.json({ ok: false, error: 'Paramètres invalides' });
    const id = createClan(raceId, { name, description, color, sortOrder });
    res.json({ ok: true, id, clan: { id, race_id: raceId, name, description: description || '', color: color || '', sort_order: sortOrder || 0 } });
  });
  router.put("/clans/:id", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    updateClan(id, req.body);
    res.json({ ok: true });
  });
  router.delete("/clans/:id", requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    deleteClan(id);
    res.json({ ok: true });
  });

  // ── Cartes Personnages — flags (deck de base / ultra) ────────────────────
  router.post("/recompenses/personnages/:id/flags", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    setPersonnageFlags(id, { isBaseDeck: req.body.isBaseDeck, isUltra: req.body.isUltra });
    res.json({ ok: true });
  });

  // ── Déclinaisons de cartes ────────────────────────────────────────────────
  router.post("/recompenses/cards/:id/variants", requireAdmin, express.json(), (req, res) => {
    const pageId = Number(req.params.id);
    const title = String(req.body.title || '').trim();
    const rarity = String(req.body.rarity || 'rare');
    const summary = String(req.body.summary || '').trim() || null;
    if (!pageId || !title) return res.json({ ok: false, error: 'params_invalides' });
    const variantId = createCardVariant(pageId, { title, cardRarity: rarity, cardSummary: summary });
    const variant = { id: variantId, title, card_rarity: rarity, card_summary: summary };
    res.json({ ok: true, variant });
  });

  router.post("/recompenses/card-variants/:id/rarity", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    const rarity = String(req.body.rarity || '');
    const ok = updateCardVariantRarity(id, rarity);
    res.json({ ok });
  });

  router.post("/recompenses/card-variants/:id/summary", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    const summary = String(req.body.summary || '').trim();
    updateCardVariantSummary(id, summary || null);
    res.json({ ok: true });
  });

  router.post("/recompenses/card-variants/:id/title", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    const title = String(req.body.title || '').trim();
    if (!title) return res.json({ ok: false, error: 'titre_vide' });
    updateCardVariantTitle(id, title);
    res.json({ ok: true });
  });

  router.post("/recompenses/card-variants/:id/delete", requireAdmin, express.json(), (req, res) => {
    const id = Number(req.params.id);
    if (!id) return res.json({ ok: false });
    deleteCardVariant(id);
    res.json({ ok: true });
  });

  // ── Gestion des jeux ─────────────────────────────────────────────────────
  const GAMES_DIR  = path.join(__dirname, "..", "..", "games");
  const GAMES_JSON = path.join(GAMES_DIR, "games.json");

  function readGames() {
    try { return JSON.parse(fs.readFileSync(GAMES_JSON, "utf8")); } catch { return []; }
  }
  function writeGames(games) {
    fs.mkdirSync(GAMES_DIR, { recursive: true });
    fs.writeFileSync(GAMES_JSON, JSON.stringify(games, null, 2));
  }
  function toSlug(str) {
    return str.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  }

  // ── Détection du répertoire racine du jeu ───────────────────────────────────
  // Les zips contiennent souvent un dossier préfixe (ex. MonJeu-v1.0/index.html).
  // On collecte TOUS les répertoires contenant l'entrypoint (en ignorant les
  // dossiers parasites : node_modules, .git, __MACOSX…), puis on choisit le
  // meilleur candidat selon un score : profondeur minimale + présence de fichiers
  // typiques d'une racine de jeu (.js, .css, assets/, img/…).
  const SKIP_DIRS = new Set(["node_modules", ".git", "__MACOSX", ".DS_Store", "locales"]);

  // Retourne { dir, entrypoint } ou null.
  // 1. Cherche le fichier d'entrée spécifié.
  // 2. Si introuvable, cherche n'importe quel .html dans l'arbre (fallback auto-détection).
  function findGameRoot(baseDir, entrypoint) {
    function scoreDir(dir, depth, entries) {
      const names = entries.map(e => e.name.toLowerCase());
      let score = -depth * 10;
      if (names.some(n => n.endsWith(".js")))  score += 5;
      if (names.some(n => n.endsWith(".css"))) score += 3;
      if (names.some(n => ["assets","img","images","audio","sounds","js","css","data","www","build"].includes(n))) score += 8;
      return score;
    }

    function walk(dir, depth, target) {
      if (depth > 12) return [];
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
      const results = [];
      if (fs.existsSync(path.join(dir, target))) {
        results.push({ dir, entrypoint: target, score: scoreDir(dir, depth, entries) });
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        results.push(...walk(path.join(dir, entry.name), depth + 1, target));
      }
      return results;
    }

    // Passe 1 : entrypoint demandé
    const pass1 = walk(baseDir, 0, entrypoint);
    if (pass1.length > 0) {
      pass1.sort((a, b) => b.score - a.score);
      return pass1[0];
    }

    // Passe 2 : fallback — cherche tout fichier .html dans l'arbre
    const htmlCandidates = [];
    function walkHtml(dir, depth) {
      if (depth > 12) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      const htmlFiles = entries.filter(e => e.isFile() && e.name.toLowerCase().endsWith(".html"));
      for (const f of htmlFiles) {
        htmlCandidates.push({ dir, entrypoint: f.name, score: scoreDir(dir, depth, entries) });
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        walkHtml(path.join(dir, entry.name), depth + 1);
      }
    }
    walkHtml(baseDir, 0);
    if (htmlCandidates.length === 0) return null;
    htmlCandidates.sort((a, b) => b.score - a.score);
    return htmlCandidates[0];
  }

  // ── Détection moteur ────────────────────────────────────────────────────────
  function detectGameEngine(gameRoot) {
    if (fs.existsSync(path.join(gameRoot, "js", "rmmz_core.js"))) return "rpgm-mz";
    if (fs.existsSync(path.join(gameRoot, "js", "rpg_core.js")))  return "rpgm-mv";
    // Godot web export : présence d'un .pck ou d'un .wasm à côté du HTML
    try {
      const files = fs.readdirSync(gameRoot);
      if (files.some(f => f.endsWith(".pck")) || files.some(f => f.endsWith(".wasm"))) return "godot";
    } catch (_) {}
    return "html5";
  }

  // Lit le titre depuis data/System.json (RPG Maker MV/MZ)
  function readRpgmTitle(gameRoot) {
    try {
      const raw = fs.readFileSync(path.join(gameRoot, "data", "System.json"), "utf8");
      const sys = JSON.parse(raw);
      return (sys.gameTitle || sys.title || "").trim() || null;
    } catch { return null; }
  }

  // ── Scan de compatibilité navigateur ────────────────────────────────────────
  // Lit le HTML d'entrée + les <script src> de premier niveau (max 20 fichiers,
  // 100 Ko par fichier) et cherche des APIs Electron/Node incompatibles avec un
  // iframe navigateur. Renvoie un tableau de { severity, message }.
  function scanGameCompat(gameDir, entrypoint) {
    // Pour RPGM MV/MZ : les fichiers framework (rpg_core.js, rmmz_core.js…)
    // contiennent du code NW.js / détection de plateforme qui génèrent de faux
    // positifs. On ne scanne que js/plugins/ (code tiers potentiellement problématique).
    const engine = detectGameEngine(gameDir);
    const isRpgm = engine === "rpgm-mv" || engine === "rpgm-mz";
    const PATTERNS = [
      // require() : on cible uniquement les imports de modules Electron/Node dangereux.
      // Les librairies UMD (JSZip, jQuery…) contiennent require() dans un guard
      // "typeof module !== undefined" qui n'est jamais exécuté dans un navigateur —
      // un require() générique est donc un faux positif.
      { re: /require\s*\(\s*['"](?:electron|ipcRenderer|ipcMain|fs|path|os|child_process|net|crypto|shell|app|dialog|clipboard)['"]/,
        msg: "require() d'un module Electron/Node natif" },
      { re: /\bipcRenderer\b/,           msg: "ipcRenderer — API Electron" },
      { re: /\bipcMain\b/,               msg: "ipcMain — API Electron" },
      { re: /process\.versions\.electron/, msg: "process.versions.electron — détection Electron" },
      { re: /app\.getPath\s*\(/,         msg: "app.getPath() — API Electron" },
      { re: /shell\.openExternal/,       msg: "shell.openExternal — API Electron" },
      { re: /\bBrowserWindow\b/,         msg: "BrowserWindow — API Electron" },
      { re: /\bnativeImage\b/,           msg: "nativeImage — API Electron" },
      { re: /\bwebContents\b/,           msg: "webContents — API Electron" },
      { re: /require\s*\(\s*['"]electron['"]/,  msg: "require('electron') — API Electron" },
    ];
    const WARN_PATTERNS = [
      { re: /src=["']\/(?!games\/|static\/)[^"']+["']/,
        msg: "chemin absolu /... dans src= — peut nécessiter une route dédiée (comme /static pour THOG)" },
    ];

    const warnings = [];
    const seen = new Set();

    function checkContent(content, label) {
      const sample = content.slice(0, 100_000);
      PATTERNS.forEach(({ re, msg }) => {
        if (re.test(sample) && !warnings.some(w => w.message === msg))
          warnings.push({ severity: "error", message: msg, source: label });
      });
      WARN_PATTERNS.forEach(({ re, msg }) => {
        if (re.test(sample) && !warnings.some(w => w.message === msg))
          warnings.push({ severity: "warn", message: msg, source: label });
      });
    }

    // Lecture du HTML d'entrée
    const entryFile = path.join(gameDir, entrypoint);
    let html = "";
    try { html = fs.readFileSync(entryFile, "utf8"); }
    catch {
      return [{ severity: "error", message: `Fichier d'entrée introuvable : ${entrypoint}`, source: "—" }];
    }
    checkContent(html, entrypoint);

    // Scripts de premier niveau référencés dans le HTML
    const scriptRe = /<script[^>]+src=["']([^"']+)["']/gi;
    let m;
    const srcs = [];
    while ((m = scriptRe.exec(html)) !== null) srcs.push(m[1]);

    // Fichiers framework RPGM MV/MZ — safe, faux positifs garantis
    const RPGM_FRAMEWORK = new Set([
      "js/rpg_core.js", "js/rpg_managers.js", "js/rpg_objects.js",
      "js/rpg_scenes.js", "js/rpg_sprites.js", "js/rpg_windows.js",
      "js/rmmz_core.js", "js/rmmz_managers.js", "js/rmmz_objects.js",
      "js/rmmz_scenes.js", "js/rmmz_sprites.js", "js/rmmz_windows.js",
      "js/main.js", "js/plugins.js",
    ]);

    for (const src of srcs.slice(0, 20)) {
      if (/^https?:\/\//.test(src)) continue; // skip CDN
      // Pour RPGM : ignore les fichiers framework, scanne seulement js/plugins/
      if (isRpgm && RPGM_FRAMEWORK.has(src.replace(/^\.\//, ""))) continue;
      const rel = src.startsWith("/") ? src.slice(1) : src;
      const jsPath = path.resolve(gameDir, rel);
      // Empêche la traversée en dehors de gameDir
      if (!jsPath.startsWith(gameDir)) continue;
      if (seen.has(jsPath)) continue;
      seen.add(jsPath);
      let content = "";
      try { content = fs.readFileSync(jsPath, "utf8"); } catch { continue; }
      checkContent(content, src);
    }

    return warnings;
  }

  // ── Notifications admin ───────────────────────────────────────────────────
  router.get("/api/notifs", requireAdmin, (req, res) => {
    const notifs = listUnreadAdminNotifs();
    res.json({ notifs });
  });

  router.post("/api/notifs/read", requireAdmin, (req, res) => {
    const { ids } = req.body;
    const safeIds = Array.isArray(ids) ? ids.map(Number).filter(n => Number.isInteger(n) && n > 0) : [];
    markAdminNotifsRead(safeIds.length ? safeIds : null);
    res.json({ ok: true });
  });

  router.get("/codex", requireAdmin, (req, res) => {
    const pages = listWikiPagesLight().sort((a, b) =>
      a.title.localeCompare(b.title, "fr", { sensitivity: "base" })
    );
    const categories = res.locals.wikiCategories || [];
    res.render("admin-codex", { config, pages, categories });
  });

  router.post("/codex/bulk", requireAdmin, (req, res) => {
    const { action, ids, value } = req.body;
    const rawIds = Array.isArray(ids) ? ids : String(ids || '').split(',');
    const safeIds = rawIds.map(Number).filter(n => Number.isInteger(n) && n > 0);
    if (!safeIds.length) return res.json({ ok: false, error: 'no_ids' });

    const ph = safeIds.map(() => '?').join(',');
    const now = new Date().toISOString();

    if (action === 'publish') {
      _db.prepare(`UPDATE wiki_pages SET stage='published', publish_at=NULL, updated_at=? WHERE id IN (${ph})`).run(now, ...safeIds);
    } else if (action === 'draft') {
      _db.prepare(`UPDATE wiki_pages SET stage='draft', publish_at=NULL, updated_at=? WHERE id IN (${ph})`).run(now, ...safeIds);
    } else if (action === 'delete') {
      _db.prepare(`DELETE FROM wiki_pages WHERE id IN (${ph})`).run(...safeIds);
    } else if (action === 'move' && value) {
      _db.prepare(`UPDATE wiki_pages SET category=?, updated_at=? WHERE id IN (${ph})`).run(value, now, ...safeIds);
    } else {
      return res.json({ ok: false, error: 'unknown_action' });
    }

    // Invalider le cache wiki
    const buildWikiRouter = require('./wiki');
    if (typeof buildWikiRouter.invalidateWikiCache === 'function') buildWikiRouter.invalidateWikiCache();

    res.json({ ok: true, affected: safeIds.length });
  });

  router.get("/jeux", requireAdmin, (req, res) => {
    res.render("admin-jeux", {
      config, games: readGames(),
      allTags: listAllSiteTags(),
      allProtagonistes: listProtagonistes(),
      allParodies: listAllParodies(),
      success: req.query.success, error: req.query.error, compat_warn: req.query.compat_warn,
    });
  });

  // ── Ajouter un nouveau jeu (avec zip) ──────────────────────────────────────
  router.post("/jeux/add", requireAdmin, (req, res) => {
    zipUpload.single("zipfile")(req, res, (uploadErr) => {
      if (uploadErr) {
        const msg = uploadErr.code === "LIMIT_FILE_SIZE"
          ? "Fichier trop volumineux (max 600 Mo)"
          : "Erreur upload : " + uploadErr.message;
        return res.redirect("/ponhgup/jeux?error=" + encodeURIComponent(msg));
      }
    let title        = String(req.body.title       || "").trim();
    const description= String(req.body.description || "").trim();
    const entrypoint = String(req.body.entrypoint  || "index.html").trim();
    const onlineUrl  = String(req.body.online_url  || "").trim();
    const rawSlug    = String(req.body.slug        || "").trim();

    if (!req.file) return res.redirect("/ponhgup/jeux?error=Aucun+fichier+reçu+ou+format+invalide");

    // Extraction d'abord, puis auto-détection moteur + titre RPGM si besoin
    const tmpSlug = rawSlug ? toSlug(rawSlug) : (title ? toSlug(title) : `game-${Date.now()}`);
    const gameDir = path.join(GAMES_DIR, tmpSlug);
    fs.mkdirSync(gameDir, { recursive: true });

    const isZip = req.file.originalname.toLowerCase().endsWith(".zip");
    const extractArgs = ["x", req.file.path, `-o${gameDir}`, "-y", ...(isZip ? ["-mcp=932"] : [])];
    execFile("7z", extractArgs, (err) => {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
      if (err) return res.redirect("/ponhgup/jeux?error=" + encodeURIComponent("Échec extraction : " + err.message));

      const rootResult = findGameRoot(gameDir, entrypoint);
      if (!rootResult) return res.redirect("/ponhgup/jeux?error=" + encodeURIComponent(
        `Aucun fichier HTML trouvé dans le zip`
      ));
      let rootDir         = rootResult.dir;
      const detectedEntry = rootResult.entrypoint; // peut différer si fallback auto

      // Auto-détection moteur
      const engine = detectGameEngine(rootDir);

      // Auto-titre depuis data/System.json pour RPGM si titre non fourni
      if (!title && (engine === "rpgm-mv" || engine === "rpgm-mz")) {
        title = readRpgmTitle(rootDir) || "";
      }

      const slug = rawSlug ? toSlug(rawSlug) : (title ? toSlug(title) : tmpSlug);
      if (!slug || !title) return res.redirect("/ponhgup/jeux?error=Titre+requis+(non+d%C3%A9tect%C3%A9+automatiquement)");

      // Renomme le dossier si le slug final diffère du slug temporaire
      const finalGameDir = path.join(GAMES_DIR, slug);
      if (tmpSlug !== slug && !fs.existsSync(finalGameDir)) {
        try { fs.renameSync(gameDir, finalGameDir); } catch (_) {}
        rootDir = rootDir.replace(gameDir, finalGameDir);
      }

      const finalEntry = detectedEntry; // entrypoint effectivement trouvé
      const relDir     = path.relative(GAMES_DIR, rootDir).replace(/\\/g, "/");
      const warnings   = scanGameCompat(rootDir, finalEntry);
      const games      = readGames();
      const idx        = games.findIndex(g => g.slug === slug);
      const gameData   = { slug, title, description, engine, dir: relDir, entrypoint: finalEntry,
                           ...(onlineUrl ? { online_url: onlineUrl } : {}), warnings };
      if (idx >= 0) games[idx] = { ...games[idx], ...gameData };
      else games.push(gameData);
      writeGames(games);

      const hasErrors = warnings.some(w => w.severity === "error");
      res.redirect("/ponhgup/jeux?success=1" + (hasErrors ? "&compat_warn=" + slug : ""));
    });
    }); // fin zipUpload callback
  });

  // ── Mettre à jour les fichiers d'un jeu existant (zip uniquement) ──────────
  router.post("/jeux/:slug/upload", requireAdmin, (req, res) => {
    zipUpload.single("zipfile")(req, res, (uploadErr) => {
      if (uploadErr) {
        const msg = uploadErr.code === "LIMIT_FILE_SIZE"
          ? "Fichier trop volumineux (max 600 Mo)"
          : "Erreur upload : " + uploadErr.message;
        return res.redirect("/ponhgup/jeux?error=" + encodeURIComponent(msg));
      }
    const slug      = toSlug(req.params.slug);
    const games     = readGames();
    const existing  = games.find(g => g.slug === slug);
    if (!existing) return res.redirect("/ponhgup/jeux?error=Jeu+introuvable");
    if (!req.file)  return res.redirect("/ponhgup/jeux?error=Aucun+fichier+reçu");

    const entrypoint = String(req.body.entrypoint || existing.entrypoint || "index.html").trim();
    const gameDir    = path.join(GAMES_DIR, slug);
    fs.mkdirSync(gameDir, { recursive: true });

    const isZip2 = req.file.originalname.toLowerCase().endsWith(".zip");
    const extractArgs2 = ["x", req.file.path, `-o${gameDir}`, "-y", ...(isZip2 ? ["-mcp=932"] : [])];
    execFile("7z", extractArgs2, (err) => {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
      if (err) return res.redirect("/ponhgup/jeux?error=" + encodeURIComponent("Échec extraction : " + err.message));

      const rootResult = findGameRoot(gameDir, entrypoint);
      if (!rootResult) return res.redirect("/ponhgup/jeux?error=" + encodeURIComponent(
        `Aucun fichier HTML trouvé dans le zip`
      ));
      const rootDir      = rootResult.dir;
      const finalEntry   = rootResult.entrypoint;

      const relDir   = path.relative(GAMES_DIR, rootDir).replace(/\\/g, "/");
      const engine   = detectGameEngine(rootDir);
      const warnings = scanGameCompat(rootDir, finalEntry);
      const idx      = games.findIndex(g => g.slug === slug);
      games[idx]     = { ...existing, dir: relDir, entrypoint: finalEntry, engine, warnings };
      writeGames(games);

      const hasErrors = warnings.some(w => w.severity === "error");
      res.redirect("/ponhgup/jeux?success=1" + (hasErrors ? "&compat_warn=" + slug : ""));
    });
    }); // fin zipUpload callback
  });

  // ── Modifier les métadonnées d'un jeu (sans zip) ───────────────────────────
  router.post("/jeux/:slug/edit", requireAdmin, (req, res) => {
    const slug      = toSlug(req.params.slug);
    const games     = readGames();
    const idx       = games.findIndex(g => g.slug === slug);
    if (idx < 0) return res.redirect("/ponhgup/jeux?error=Jeu+introuvable");

    const title      = String(req.body.title       || "").trim();
    const description= String(req.body.description || "").trim();
    const entrypoint = String(req.body.entrypoint  || "index.html").trim();
    const onlineUrl  = String(req.body.online_url  || "").trim();
    const disabled   = req.body.disabled === "1";
    const parody     = String(req.body.parody      || "").trim();
    const subParody  = String(req.body.sub_parody  || "").trim();
    const tagsRaw    = String(req.body.tags        || "").trim();
    const tags       = tagsRaw ? (() => { const seen = new Set(); return tagsRaw.split(",").map(normalizeTag).filter(t => { if (!t) return false; const k = tagKey(t); if (seen.has(k)) return false; seen.add(k); return true; }); })() : [];
    const protRaw    = req.body.protagonist_ids;
    const protagonistIds = (Array.isArray(protRaw) ? protRaw : protRaw ? [protRaw] : [])
      .map(Number).filter(n => !isNaN(n) && n > 0);

    if (!title) return res.redirect("/ponhgup/jeux?error=Titre+requis");

    const updated = { ...games[idx], title, description, entrypoint, disabled, tags, protagonist_ids: protagonistIds };
    if (onlineUrl) updated.online_url = onlineUrl; else delete updated.online_url;
    if (parody)    updated.parody    = parody;    else delete updated.parody;
    if (subParody) updated.sub_parody = subParody; else delete updated.sub_parody;
    games[idx] = updated;
    writeGames(games);
    res.redirect("/ponhgup/jeux?success=1");
  });

  // ── Changer l'illustration d'un jeu ───────────────────────────────────────
  router.post("/jeux/:slug/cover", requireAdmin, (req, res) => {
    const slug = toSlug(req.params.slug);
    const games = readGames();
    const idx = games.findIndex(g => g.slug === slug);
    if (idx < 0) return res.redirect("/ponhgup/jeux?error=Jeu+introuvable");

    coverUpload.single("coverfile")(req, res, async (uploadErr) => {
      if (uploadErr) {
        return res.redirect("/ponhgup/jeux?error=" + encodeURIComponent("Erreur image : " + uploadErr.message));
      }
      if (!req.file) return res.redirect("/ponhgup/jeux?error=Aucune+image+reçue");

      try {
        await sanitizeUpload(req.file);
      } catch (_e) {
        return res.redirect("/ponhgup/jeux?error=" + encodeURIComponent("Fichier image invalide."));
      }

      const coversDir = path.join(GAMES_DIR, "covers");
      const ext = path.extname(req.file.filename);
      const finalName = slug + ext;
      const finalPath = path.join(coversDir, finalName);

      // Remove old cover files for this slug (any extension)
      try {
        fs.readdirSync(coversDir).filter(f => f.startsWith(slug + ".")).forEach(f => {
          try { fs.unlinkSync(path.join(coversDir, f)); } catch (_) {}
        });
      } catch (_) {}

      fs.renameSync(req.file.path, finalPath);
      games[idx] = { ...games[idx], cover: ext.slice(1) };
      writeGames(games);
      res.redirect("/ponhgup/jeux?success=1");
    });
  });

  // ── Supprimer un jeu de la liste ───────────────────────────────────────────
  router.post("/jeux/:slug/delete", requireAdmin, (req, res) => {
    const slug = toSlug(req.params.slug);
    writeGames(readGames().filter(g => g.slug !== slug));
    res.redirect("/ponhgup/jeux?success=1");
  });

  // ── IP Blacklist ───────────────────────────────────────────────────────────
  // Parse un texte brut contenant des IPs et/ou des CIDRs.
  // Supporte : liste séparée par espaces/virgules/point-virgules,
  //            format Spamhaus DROP ("1.2.3.0/24 ; SBL###"),
  //            CSV AbuseIPDB (IP en 1ère colonne, skip en-tête),
  //            lignes de commentaires (# ou ;).
  function _parseIpList(text) {
    const result = [];
    const _isIp4   = s => /^\d{1,3}(\.\d{1,3}){3}$/.test(s);
    const _isCidr4 = s => /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(s);
    const _isIp6   = s => /^[0-9a-fA-F:]{3,39}$/.test(s) && s.includes(':');
    const _push    = s => { if (_isIp4(s) || _isCidr4(s) || _isIp6(s)) result.push(s); };

    for (const rawLine of text.split(/[\r\n]+/)) {
      const line = rawLine.trim();
      if (!line) continue;

      // ── Format Spamhaus NDJSON : {"cidr":"1.2.3.0/24","sblid":"...","rir":"..."}
      if (line.startsWith('{')) {
        try { const obj = JSON.parse(line); if (obj.cidr) _push(obj.cidr); } catch(_) {}
        continue;
      }

      // Retire les commentaires (# et ;)
      const stripped = line.replace(/[;#].*$/, '').trim();
      if (!stripped) continue;

      // CSV / liste séparée par espaces, virgules, tabulations
      for (const token of stripped.split(/[\s,\t]+/)) { _push(token.trim()); }
    }
    return result;
  }

  router.get('/ip-blacklist', requireAdmin, (req, res) => {
    const list = listBlacklist();
    res.render('admin-ip-blacklist', { config, list });
  });

  router.post('/ip-blacklist/:ip/remove', requireAdmin, (req, res) => {
    removeFromBlacklist(decodeURIComponent(req.params.ip));
    res.redirect('/ponhgup/ip-blacklist');
  });

  // Ajout manuel (texte libre) ou CSV uploadé
  router.post('/ip-blacklist/add', requireAdmin, (req, res) => {
    const reason = String(req.body.reason || 'Ajout manuel').trim().slice(0, 200);
    const raw = String(req.body.ips || '');
    const ips = _parseIpList(raw);
    for (const ip of ips) addToBlacklist(ip, reason);
    res.redirect('/ponhgup/ip-blacklist');
  });

  // Upload CSV/TXT — supporte : IPs, CIDRs, format Spamhaus DROP, AbuseIPDB CSV
  const multer = require('multer');
  const _blUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
  router.post('/ip-blacklist/upload', requireAdmin, _blUpload.single('csv'), (req, res) => {
    if (!req.file) return res.redirect('/ponhgup/ip-blacklist');
    const reason = String(req.body.reason || 'Import CSV').trim().slice(0, 200);
    const text = req.file.buffer.toString('utf8');
    const ips = _parseIpList(text);
    for (const ip of ips) addToBlacklist(ip, reason);
    res.redirect('/ponhgup/ip-blacklist');
  });

  // ── IP Logger ──────────────────────────────────────────────────────────────
  router.get('/ip-logs', requireAdmin, (req, res) => {
    const hours = Math.min(720, Math.max(1, parseInt(req.query.h) || 48));
    const page  = Math.max(1, parseInt(req.query.page) || 1);
    const sort  = req.query.sort  || 'recent';
    const dir   = req.query.dir   || 'desc';
    // types = virgule-séparé ex. "human,confirmed" ou vide pour tout
    const typesRaw = String(req.query.types || '');
    const VALID = new Set(['confirmed','human','legit','scraper','strange']);
    const types = typesRaw.split(',').map(t => t.trim()).filter(t => VALID.has(t));
    const VALID_NAV  = new Set(['all','home','explored']);
    const VALID_FLAG = new Set(['all','review','admin-attempt','admin-access','admin-flag']);
    const nav  = VALID_NAV.has(req.query.nav)   ? req.query.nav   : 'all';
    const flag = VALID_FLAG.has(req.query.flag)  ? req.query.flag  : 'all';
    const hasFilter = nav !== 'all' || flag !== 'all';
    const { rows: logs, total, pages } = getIpSummary(hours, page, { types, sort, dir, nav, flag, noLimit: hasFilter });
    const typeCounts  = getIpTypeCounts(hours);
    const weeklyChart = getIpWeeklyChart();
    res.render('admin-ip-logs', { config, hours, logs, total, page, pages, types, sort, dir, nav, flag, typeCounts, weeklyChart });
  });

  router.get('/ip-logs/:ip', requireAdmin, (req, res) => {
    const ip        = decodeURIComponent(req.params.ip);
    const detail    = getIpDetail(ip, 300);
    const devices   = getIpDevices(ip);
    const notes     = getIpNotes(ip);
    const meta      = { ...getIpMeta(ip), is_blacklisted: isBlacklisted(ip) };
    const formInputs = getFormInputsForIp(ip);
    res.render('admin-ip-logs-detail', { config, ip, detail, devices, notes, meta, formInputs });
  });

  router.post('/ip-logs/:ip/meta', requireAdmin, (req, res) => {
    const ip         = decodeURIComponent(req.params.ip);
    const manualType = ['strange','scraper','legit','human','confirmed','ai'].includes(req.body.manual_type)
      ? req.body.manual_type : null;
    const analysed   = req.body.analysed === '1';
    const meta       = getIpMeta(ip);
    setIpMeta(ip, { manualType, analysed, needsReview: !!meta.needs_review });
    res.redirect('/ponhgup/ip-logs/' + encodeURIComponent(ip));
  });

  router.post('/ip-logs/:ip/notes', requireAdmin, (req, res) => {
    const ip        = req.params.ip;
    const note      = String(req.body.note || '').trim().slice(0, 1000);
    const deviceKey = String(req.body.device_key || '').trim().slice(0, 8);
    if (note) addIpNote(ip, deviceKey, note);
    res.redirect('/ponhgup/ip-logs/' + encodeURIComponent(ip));
  });

  router.post('/ip-logs/:ip/notes/:id/delete', requireAdmin, (req, res) => {
    deleteIpNote(Number(req.params.id));
    res.redirect('/ponhgup/ip-logs/' + encodeURIComponent(req.params.ip));
  });

  router.post('/ip-logs/:ip/blacklist', requireAdmin, (req, res) => {
    const ip     = decodeURIComponent(req.params.ip);
    const reason = String(req.body.reason || '').trim().slice(0, 200);
    addToBlacklist(ip, reason);
    res.redirect('/ponhgup/ip-logs/' + encodeURIComponent(ip));
  });

  router.post('/ip-logs/:ip/unblacklist', requireAdmin, (req, res) => {
    removeFromBlacklist(decodeURIComponent(req.params.ip));
    res.redirect('/ponhgup/ip-logs/' + encodeURIComponent(req.params.ip));
  });

  router.post('/ip-logs/:ip/review', requireAdmin, (req, res) => {
    const ip   = decodeURIComponent(req.params.ip);
    const meta = getIpMeta(ip);
    setIpMeta(ip, {
      manualType:  meta.manual_type  || null,
      analysed:    !!meta.analysed,
      needsReview: !meta.needs_review,
    });
    res.redirect('/ponhgup/ip-logs/' + encodeURIComponent(ip));
  });

  router.get("/:id(\\d+)", requireAdmin, (req, res) => {
    const submission = getSubmission(Number(req.params.id));
    if (!submission) return res.redirect("/ponhgup");
    res.render("admin-detail", { config, submission, slugify, flattenItemsRaw, isLive: false });
  });

  // ── Profils IA ────────────────────────────────────────────────────────────
  router.post("/ia/create", requireAdmin, (req, res) => {
    const name        = String(req.body.name         || "").trim();
    const description = String(req.body.description  || "").trim();
    const age         = String(req.body.age          || "").trim();
    const sexe        = String(req.body.sexe         || "").trim();
    const physical_desc  = JSON.stringify({
      skin:        String(req.body.phys_skin        || '').trim(),
      hair_color:  String(req.body.phys_hair_color  || '').trim(),
      hair_length: String(req.body.phys_hair_length || '').trim(),
      hair_style:  String(req.body.phys_hair_style  || '').trim(),
      eyes_color:  String(req.body.phys_eyes_color  || '').trim(),
      eyes_style:  String(req.body.phys_eyes_style  || '').trim(),
      height:      String(req.body.phys_height      || '').trim(),
      body:        String(req.body.phys_body        || '').trim(),
      extras:      String(req.body.phys_extras      || '').trim(),
    });
    const relation_type  = String(req.body.relation_type  || "").trim();
    const sex_fantasmes  = String(req.body.sex_fantasmes  || "").trim();
    const sex_practiced  = String(req.body.sex_practiced  || "").trim();
    const sex_details    = String(req.body.sex_details    || "").trim();
    const fantasmes   = [].concat(req.body.fantasmes || []).filter(Boolean);
    if (name) createAiProfile({ name, description, fantasmes, age, sexe, physical_desc, relation_type, sex_fantasmes, sex_practiced, sex_details });
    res.redirect("/ponhgup#tab-ia");
  });

  router.post("/ia/:id/update", requireAdmin, (req, res) => {
    const id          = Number(req.params.id);
    const name        = String(req.body.name         || "").trim();
    const description = String(req.body.description  || "").trim();
    const age         = String(req.body.age          || "").trim();
    const sexe        = String(req.body.sexe         || "").trim();
    const physical_desc  = JSON.stringify({
      skin:        String(req.body.phys_skin        || '').trim(),
      hair_color:  String(req.body.phys_hair_color  || '').trim(),
      hair_length: String(req.body.phys_hair_length || '').trim(),
      hair_style:  String(req.body.phys_hair_style  || '').trim(),
      eyes_color:  String(req.body.phys_eyes_color  || '').trim(),
      eyes_style:  String(req.body.phys_eyes_style  || '').trim(),
      height:      String(req.body.phys_height      || '').trim(),
      body:        String(req.body.phys_body        || '').trim(),
      extras:      String(req.body.phys_extras      || '').trim(),
    });
    const relation_type  = String(req.body.relation_type  || "").trim();
    const sex_fantasmes  = String(req.body.sex_fantasmes  || "").trim();
    const sex_practiced  = String(req.body.sex_practiced  || "").trim();
    const sex_details    = String(req.body.sex_details    || "").trim();
    const fantasmes   = [].concat(req.body.fantasmes || []).filter(Boolean);
    if (name) updateAiProfile(id, { name, description, fantasmes, age, sexe, physical_desc, relation_type, sex_fantasmes, sex_practiced, sex_details });
    res.redirect("/ponhgup#tab-ia");
  });

  router.post("/ia/:id/delete", requireAdmin, (req, res) => {
    deleteAiProfile(Number(req.params.id));
    res.redirect("/ponhgup#tab-ia");
  });

  // ── Checklist Codex ──────────────────────────────────────────────────────
  router.get("/codex-checklist", requireAdmin, (req, res) => {
    const pages = listWikiPages().sort((a, b) => a.title.localeCompare(b.title, "fr", { sensitivity: "base" }));
    const doneSet = new Set(
      db.db.prepare("SELECT key FROM app_meta WHERE key LIKE 'codex_done_%'").all().map(r => r.key)
    );
    const byCategory = {};
    pages.forEach(p => {
      const cat = p.category || "autre";
      if (!byCategory[cat]) byCategory[cat] = [];
      byCategory[cat].push({ id: p.id, title: p.title, done: doneSet.has("codex_done_" + p.id) });
    });
    const categories = Object.keys(byCategory).sort((a, b) => a.localeCompare(b, "fr", { sensitivity: "base" }));
    const total = pages.length;
    const done = doneSet.size;
    res.render("admin-codex-checklist", { config, byCategory, categories, total, done });
  });

  router.post("/codex-checklist/toggle", requireAdmin, express.json(), (req, res) => {
    const id = parseInt(req.body.id, 10);
    if (!id) return res.json({ ok: false });
    const key = "codex_done_" + id;
    const exists = db.db.prepare("SELECT 1 FROM app_meta WHERE key = ?").get(key);
    if (exists) {
      db.db.prepare("DELETE FROM app_meta WHERE key = ?").run(key);
      res.json({ ok: true, done: false });
    } else {
      db.db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)").run(key, new Date().toISOString());
      res.json({ ok: true, done: true });
    }
  });

  router.get("/log/anon", requireAdmin, (req, res) => {
    const days = parseInt(req.query.days) || 7;
    const pathQ = String(req.query.path || '').trim();
    res.json(getAnonStats(days, pathQ));
  });

  router.get("/log/visitor/:visitorId", requireAdmin, (req, res) => {
    const profile = getVisitorProfile(req.params.visitorId);
    res.json(profile || { error: 'not found' });
  });

  router.get("/log/visitors", requireAdmin, (req, res) => {
    const days = Math.min(365, parseInt(req.query.days) || 30);
    res.json({ visitors: getAnonVisitorList(days) });
  });

  // Géolocalisation IP (geoip-lite + reverse DNS + Spamhaus ZEN — aucun service tiers payant)
  router.get('/ip-geo', requireAdmin, async (req, res) => {
    const ip = String(req.query.ip || '').trim();
    if (!ip) return res.json({});
    if (/^(::1$|::ffff:127\.|127\.|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(ip)
        || ip === 'localhost') {
      return res.json({ country: 'Local', countryCode: '', city: 'Réseau local', isp: '' });
    }
    const cleanIp = ip.replace(/^::ffff:/, '');
    const geo = geoip.lookup(cleanIp);
    if (!geo) return res.json({ unknown: true });
    const org = geo.org || '';
    const is_datacenter = /amazon|google|microsoft|azure|digitalocean|linode|akamai|cloudflare|ovh|hetzner|vultr|contabo|leaseweb|choopa|fastly|incapsula|cogent|lumen|hurricane|he\.net|zscaler|scaleway|kimsufi|online\.net|gcore|datacamp|m247|combahton|datacent|hostin|vps|cloud|vpn|proxy|anonym|tor\b|server|dedicat/i.test(org);

    // Reverse DNS (PTR record — légal, aucun consentement requis)
    let reverseDns = '';
    try {
      const ptrs = await dns.reverse(cleanIp);
      reverseDns = ptrs[0] || '';
    } catch(_) {}

    // Spamhaus ZEN via DNS (lookup public, sans API key)
    let spamhaus = false;
    try {
      const rev = cleanIp.split('.').reverse().join('.');
      await dns.resolve4(rev + '.zen.spamhaus.org');
      spamhaus = true;
    } catch(_) {}

    res.json({
      countryCode: (geo.country || '').toLowerCase(),
      countryCodeUpper: geo.country || '',
      region: geo.region || '',
      city: geo.city || '',
      timezone: geo.timezone || '',
      lat: geo.ll ? geo.ll[0] : null,
      lon: geo.ll ? geo.ll[1] : null,
      range: geo.range ? geo.range.join(' \u2013 ') : '',
      org: org,
      is_datacenter: is_datacenter,
      reverseDns: reverseDns,
      spamhaus: spamhaus,
    });
  });

  // ── Auteurs Codex (E-E-A-T) ────────────────────────────────────────────────
  // Liste tous les auteurs
  router.get('/auteurs', requireAdmin, (req, res) => {
    const authors = listCodexAuthors();
    res.render('admin-auteurs', { config, authors });
  });

  // Créer un auteur (POST)
  router.post('/auteurs/create', requireAdmin, (req, res) => {
    const { name, slug, credentials, bio, avatar_url } = req.body;
    const cleanSlug = (slug || name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
    if (!cleanSlug || !name) return res.redirect('/ponhgup/auteurs');
    try { createCodexAuthor({ slug: cleanSlug, name: String(name).slice(0, 200).trim(), credentials: String(credentials || '').slice(0, 300).trim(), bio: String(bio || '').slice(0, 5000).trim(), avatar_url: String(avatar_url || '').slice(0, 500).trim() }); } catch (_) {}
    res.redirect('/ponhgup/auteurs');
  });

  // Modifier un auteur (POST)
  router.post('/auteurs/:slug/update', requireAdmin, (req, res) => {
    const { name, credentials, bio, avatar_url } = req.body;
    updateCodexAuthor(req.params.slug, { name: String(name || '').slice(0, 200).trim(), credentials: String(credentials || '').slice(0, 300).trim(), bio: String(bio || '').slice(0, 5000).trim(), avatar_url: String(avatar_url || '').slice(0, 500).trim() });
    res.redirect('/ponhgup/auteurs');
  });

  // Supprimer un auteur (POST)
  router.post('/auteurs/:slug/delete', requireAdmin, (req, res) => {
    deleteCodexAuthor(req.params.slug);
    res.redirect('/ponhgup/auteurs');
  });

  return router;
}

module.exports = buildAdminRouter;
