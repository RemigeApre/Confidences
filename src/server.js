require("dotenv").config();
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const https = require("https");
const express = require("express");
const session = require("express-session");
const compression = require("compression");

const buildQuizRouter = require("./routes/quiz");
const buildAdminRouter = require("./routes/admin");
const buildLinksRouter = require("./routes/links");
const buildWikiRouter = require("./routes/wiki");
const buildGalleryRouter = require("./routes/gallery");
const buildBdRouter = require("./routes/bd");
const buildFavoritesRouter = require("./routes/favorites");
const buildAccountRouter = require("./routes/account");
const buildCoupleRouter = require("./routes/couple");
const buildNouvellesRouter = require("./routes/nouvelles");
const buildProtagonistesRouter = require("./routes/protagonistes");
const buildRacesRouter = require("./routes/races");
const { buildRouter: buildMessagesRouter } = require("./routes/messages");
const { sendRecapEmails } = require("./recap");
const { sendAdminMessageAlerts } = require("./adminMsgAlert");
const { sendMail } = require("./mailer");
const { attachUser } = require("./auth");
const { isFrenchIp } = require("./geo");
const {
  db, getAllTagMeta, getAllTagCategories, getAllTagParents, getAllTagSubcategories, setTagType, setTagCategory, setTagParent, setTagSubcategory, createStandaloneTag, renameTagEverywhere,
  getAllCategories, getAllSubcategoriesList, getAllSubcategoriesByCategory, getAllCategoriesWithSubs, createCategory, updateCategory, deleteCategory, createSubcategoryEntry, updateSubcategoryEntry, deleteSubcategoryEntry,
  listWikiPages, listGalleryImages, getGalleryImage, listBdBooks, recordActivityPing, recordAnonVisit, checkAndGrantDailyLoginLootbox, publishScheduledPages, createAdminNotif,
  listBlacklistedTags, addBlacklistedTag, removeBlacklistedTag,
  listFilterProfiles, createFilterProfile, deleteFilterProfile,
  getUserById, isScanPath,
  getTranslation, getTranslationsForEntity, getFieldTranslationsByEntity,
  recordIpLog,
  recordFormInput,
  setIpPrivate,
  isBlacklisted,
  addTempBlock,
  getLootboxCount,
  getLootboxCountByType,
  listCodexAuthors,
  getCodexAuthorBySlug,
  getSfwSet,
  getOrCreateInviteToken,
  countPendingInvites,
  getPendingFriendRequestsCount,
  getUnreadCount,
  countNewGiftedItems,
  cleanupOldMessages,
  getUserByRecapUnsubToken,
  updateUserSettings,
  unsubscribeByNewsletterToken,
} = require("./db");
const { thumbUrl, backfillThumbs } = require("./thumbs");
const { buildTagRegistry } = require("./tagRegistry");

// Store de sessions SQLite : survit aux redemarrages contrairement au
// memory store par defaut. Implémenté directement avec better-sqlite3
// sans dépendance supplémentaire.
class SqliteSessionStore extends session.Store {
  constructor(database) {
    super();
    this._db = database;
    this._db.exec(`CREATE TABLE IF NOT EXISTS sessions (
      sid  TEXT PRIMARY KEY,
      sess TEXT NOT NULL,
      exp  INTEGER NOT NULL
    )`);
    // Nettoyage des sessions expirées toutes les heures
    setInterval(() => {
      this._db.prepare("DELETE FROM sessions WHERE exp < ?").run(Date.now());
    }, 60 * 60 * 1000).unref();
  }
  get(sid, cb) {
    const row = this._db.prepare("SELECT sess, exp FROM sessions WHERE sid = ?").get(sid);
    if (!row || row.exp < Date.now()) return cb(null, null);
    try { cb(null, JSON.parse(row.sess)); } catch { cb(null, null); }
  }
  set(sid, sess, cb) {
    const exp = sess.cookie && sess.cookie.expires
      ? new Date(sess.cookie.expires).getTime()
      : Date.now() + 1000 * 60 * 60 * 24 * 90;
    this._db.prepare(
      "INSERT OR REPLACE INTO sessions (sid, sess, exp) VALUES (?, ?, ?)"
    ).run(sid, JSON.stringify(sess), exp);
    if (cb) cb(null);
  }
  destroy(sid, cb) {
    this._db.prepare("DELETE FROM sessions WHERE sid = ?").run(sid);
    if (cb) cb(null);
  }
  touch(sid, sess, cb) { this.set(sid, sess, cb); }
}

const config = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "docs", "questions.json"), "utf8")
);

const app = express();
const port = process.env.PORT || 3000;

// Source unique de verite pour savoir si le site tourne en HTTPS : le
// cookie de session doit etre "secure" si et seulement si le serveur sert
// reellement du HTTPS. Aucun flag manuel a part qui pourrait se
// desynchroniser (c'est exactement ce qui causait la boucle de connexion).
const certPath = process.env.TLS_CERT_PATH;
const keyPath = process.env.TLS_KEY_PATH;
const usingHttps = Boolean(
  certPath && keyPath && fs.existsSync(certPath) && fs.existsSync(keyPath)
);

if (certPath && keyPath && !usingHttps) {
  console.warn(
    `ATTENTION: TLS_CERT_PATH/TLS_KEY_PATH sont definis dans .env mais les fichiers sont introuvables (${certPath}, ${keyPath}) -> demarrage en HTTP. Si tu comptais servir du HTTPS, regenere les certificats (voir DEPLOY.md).`
  );
}

// TRUST_PROXY=1 dans .env quand l'app est derrière un reverse proxy
// (Nginx Proxy Manager, nginx, etc.) qui pose X-Forwarded-For / X-Forwarded-Proto.
// Sans cette variable, on n'active pas trust proxy pour éviter qu'un client
// direct falsifie son IP via l'en-tête.
if (process.env.TRUST_PROXY === "1") {
  app.set("trust proxy", 1);
}

// ── Extraction IP réelle du visiteur ────────────────────────────────────────
// Quand le site est derrière Cloudflare, CF pose toujours CF-Connecting-IP
// avec l'IP réelle du visiteur — plus fiable que X-Forwarded-For qui peut
// être réécrit ou empilé par les proxys intermédiaires.
// Fallback : req.ip (géré par Express trust proxy pour Nginx seul).
// IMPORTANT : pour que CF-Connecting-IP ne soit pas falsifiable par un
// attaquant qui contournerait Cloudflare, le firewall VPS doit bloquer
// tout trafic entrant sur 443/80 hors des plages IP Cloudflare.
function getClientIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return cf.split(',')[0].trim();
  return (req.ip || '').replace(/^::ffff:/, '');
}
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "..", "views"));

// Fichiers statiques pré-compressés (.br / .gz) générés par scripts/build.js.
// Ce middleware est placé AVANT compression() pour court-circuiter la
// compression dynamique (plus lente) quand une version pré-compressée existe.
// codex-sw.js exclu : il est servi no-cache par une route dédiée plus bas.
const _STATIC_DIR   = path.join(__dirname, "..", "public");
const _COMPRESS_EXT = new Set([".js", ".css"]);
app.use(function servePrecompressed(req, res, next) {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  if (req.path === "/codex-sw.js") return next();
  const ext = path.extname(req.path);
  if (!_COMPRESS_EXT.has(ext)) return next();

  const ae   = req.headers["accept-encoding"] || "";
  const base = path.join(_STATIC_DIR, req.path);
  let file = null, enc = null;

  if (ae.includes("br") && fs.existsSync(base + ".br")) {
    file = base + ".br"; enc = "br";
  } else if (ae.includes("gzip") && fs.existsSync(base + ".gz")) {
    file = base + ".gz"; enc = "gzip";
  }
  if (!file) return next();

  res.set("Content-Encoding", enc);
  res.set("Content-Type", ext === ".js"
    ? "application/javascript; charset=utf-8"
    : "text/css; charset=utf-8");
  res.set("Cache-Control", "public, max-age=31536000, immutable");
  res.set("Vary", "Accept-Encoding");
  res.sendFile(file);
});

// Compression gzip/brotli des reponses texte (HTML/CSS/JS/JSON) : aucune
// compression n'etait active avant (ni ici, ni dans le nginx.example.conf
// fourni), donc tout partait "brut" sur le reseau.
// SSE (text/event-stream) doit être exclu : compression() bufferize les
// réponses avant de les envoyer, ce qui retarde chaque événement SSE de
// plusieurs secondes (délai observé : 7-15 s entre envoi et réception).
app.use(compression({
  filter: function (req, res) {
    if (res.getHeader('Content-Type') === 'text/event-stream') return false;
    return compression.filter(req, res);
  },
}));

app.use(express.urlencoded({ extended: false, limit: '2mb' }));
app.use(express.json({ limit: '2mb' }));

// Version des assets = hash du contenu reel de public/, calcule une seule
// fois au demarrage. Avant, c'etait `Date.now()` : ca cassait le cache a
// CHAQUE redemarrage/redeploiement, meme quand style.css/*.js n'avaient pas
// change. Avec un hash de contenu, le cache navigateur (1 an, voir maxAge
// ci-dessous) ne saute que quand un fichier a reellement change.
function computeAssetVersion(dir) {
  try {
    const hash = crypto.createHash("sha1");
    fs.readdirSync(dir).sort().forEach((f) => {
      const full = path.join(dir, f);
      if (fs.statSync(full).isFile()) hash.update(fs.readFileSync(full));
    });
    return hash.digest("hex").slice(0, 10);
  } catch (_) {
    return String(Date.now());
  }
}
const ASSET_VERSION = computeAssetVersion(path.join(__dirname, "..", "public"));
const PAGE_HUES = require("./config/page-hues");
app.use((req, res, next) => {
  res.locals.assetVersion = ASSET_VERSION;
  res.locals.pageHues = PAGE_HUES;
  next();
});

// Le service worker (mode hors-ligne du Codex, voir public/codex-sw.js) ne
// doit jamais être mis en cache longtemps par le navigateur, sinon ses
// futures mises à jour ne seraient jamais prises en compte — contrairement
// au reste de /public (1 an, immuable, invalidé via ?v=assetVersion).
// Route dédiée déclarée avant le static générique pour l'emporter sur lui.
app.get("/codex-sw.js", (req, res) => {
  res.set("Cache-Control", "no-cache");
  res.sendFile(path.join(__dirname, "..", "public", "codex-sw.js"));
});

// robots.txt servi dynamiquement pour injecter l'URL absolue du Sitemap
// (les directives Sitemap: nécessitent une URL absolue).
app.get("/robots.txt", (req, res) => {
  const siteUrl = (req.secure ? "https" : "http") + "://" + req.get("host");
  const fs = require("fs");
  const base = fs.readFileSync(path.join(__dirname, "..", "public", "robots.txt"), "utf8");
  const withSitemap = base.trimEnd() + `\n\nSitemap: ${siteUrl}/sitemap.xml\n`;
  res.set("Content-Type", "text/plain");
  res.set("Cache-Control", "public, max-age=3600");
  res.send(withSitemap);
});

app.use(express.static(path.join(__dirname, "..", "public"), { maxAge: "1y", immutable: true }));

// Indexation moteurs de recherche :
//   /wiki/*      → index, follow  (Codex public — Google, Bing, Ecosia l'indexent)
//   /            → index, follow  (page d'accueil publique)
//   /auteurs/*   → index, follow  (pages auteurs publiques)
//   autres       → noindex, nofollow, noarchive  (contenu privé)
// Les crawlers IA (GPTBot, ClaudeBot…) ont accès via robots.txt et bénéficient
// aussi des endpoints dédiés (/llms-full.txt, /api/wiki/index.json, /wiki/:id.md).
app.use((req, res, next) => {
  const isWikiPublic = req.path === "/" || req.path === "/wiki" || req.path.startsWith("/wiki/") || req.path.startsWith("/auteurs/");
  // Fichiers de vérification Google/Bing/moteurs : aucun X-Robots-Tag, servis bruts
  const isVerification = /^\/google[a-f0-9]+\.html$/.test(req.path)
    || /^\/bing[a-zA-Z0-9_-]+\.xml$/.test(req.path)
    || /^\/yandex_[a-f0-9]+\.html$/.test(req.path);
  const _aiOpen = req.path === "/" || isWikiPublic || req.path.startsWith("/quizz")
    || req.path === "/sitemap.xml" || req.path === "/llms.txt"
    || req.path === "/llms-full.txt" || req.path === "/api/wiki/index.json";
  if (isVerification) {
    // Pas de X-Robots-Tag : Google doit lire ce fichier librement
    return next();
  } else if (isWikiPublic) {
    res.set("X-Robots-Tag", "index, follow");
    res.locals.allowAiIndex = true;
    res.locals.allowIndex = true;
  } else if (_aiOpen) {
    res.set("X-Robots-Tag", "noindex, follow");
    res.locals.allowAiIndex = true;
  } else {
    res.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  }
  next();
});

// ── Nonce CSP — généré par requête, injecté dans res.locals ─────────────────
// Chaque script inline ou externe doit porter cet attribut nonce pour être
// autorisé. Valeur différente à chaque requête → impossible à deviner.
app.use((req, res, next) => {
  res.locals.nonce = crypto.randomBytes(16).toString("base64");
  next();
});

// ── Headers de sécurité ──────────────────────────────────────────────────────
app.use((req, res, next) => {
  const n = res.locals.nonce;
  // /profil/:slug est chargé en iframe depuis /decouvrir — autoriser 'self'.
  const allowFrame = req.path.startsWith("/profil/");
  // CSP : seuls les scripts portant ce nonce (+ ceux qu'ils chargent dynamiquement)
  // sont autorisés. Bloque toute injection XSS n'ayant pas le bon nonce.
  // style-src unsafe-inline : les <style> inline sont nombreux dans les templates
  // et n'exécutent pas de JS — le risque est nettement moindre.
  // img-src blob: : nécessaire pour les aperçus d'upload (URL.createObjectURL).
  res.set("Content-Security-Policy",
    `default-src 'self'; ` +
    `script-src 'nonce-${n}' 'strict-dynamic'; ` +
    `style-src 'self' 'unsafe-inline'; ` +
    `img-src 'self' data: blob: https://flagcdn.com; ` +
    `font-src 'self'; ` +
    `connect-src 'self'; ` +
    `media-src 'self'; ` +
    `object-src 'none'; ` +
    `base-uri 'self'; ` +
    `frame-ancestors ${allowFrame ? "'self'" : "'none'"};`
  );
  res.set("X-Frame-Options", allowFrame ? "SAMEORIGIN" : "DENY");
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Referrer-Policy", "no-referrer-when-downgrade");
  res.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  if (req.secure) res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});

// ── Bloqueur de scans bots ───────────────────────────────────────────────────
// Avant la session : les scanners ne méritent pas qu'on parse leurs cookies.
// 404 silencieux, pas de redirect, pas de corps : ne leur confirme rien.
// Chemins légitimes à exclure du scan blocker (faux positifs du pattern .xml)
const _SCAN_WHITELIST = new Set(["/sitemap.xml"]);
// Les chemins .well-known légitimes (robots, IA) doivent passer même si le
// pattern générique \.well-known est dans SCAN_PATH_PATTERNS.
const _SCAN_WELLKNOWN_OK = new Set([
  "/.well-known/ai-instructions.txt",
  "/.well-known/security.txt",
]);
app.use((req, res, next) => {
  if (_SCAN_WHITELIST.has(req.path)) return next();
  if (_SCAN_WELLKNOWN_OK.has(req.path)) return next();
  if (isScanPath(req.path)) return res.status(404).end();
  next();
});

// ── Blacklist IP ─────────────────────────────────────────────────────────────
app.use((req, res, next) => {
  const ip = getClientIp(req);
  if (isBlacklisted(ip)) return res.status(403).end();
  next();
});

// ── Honeypot : chemins de scan courants → blocage 1h immédiat ─────────────────
// Aucun humain légitime ne devrait accéder à ces URLs — c'est forcément un
// scanner automatisé. On répond 404 (ne révèle pas le piège) et on bloque l'IP.
const _HONEYPOT_RE = new RegExp(
  '^(/.env(\\..*)?'
  + '|/.git(/.*)?'
  + '|/.ssh(/.*)?'
  + '|/.aws(/.*)?'
  + '|/.htaccess'
  + '|/wp-admin(/.*)?'
  + '|/wp-login\\.php'
  + '|/wordpress(/.*)?'
  + '|/phpinfo\\.php'
  + '|/phpmyadmin(/.*)?'
  + '|/admin\\.php'
  + '|/config\\.php'
  + '|/xmlrpc\\.php'
  + '|/etc(/passwd|/shadow)?'
  + '|/proc(/self(/environ)?)?'
  + '|/actuator(/.*)?'          // Spring Boot recon
  + '|/api/v1/pods'             // K8s recon
  + ')$', 'i'
);
app.use((req, res, next) => {
  if (!_HONEYPOT_RE.test(req.path)) return next();
  const ip = getClientIp(req);
  if (ip) addTempBlock(ip, 'honeypot:' + req.path.slice(0, 60), 3600); // 1h
  res.status(404).end();
});

app.use(
  session({
    store: new SqliteSessionStore(db),
    secret: process.env.SESSION_SECRET || "change_me",
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      // Statique : en prod le proxy (Nginx PM) termine toujours le TLS,
      // donc secure:true quand TRUST_PROXY=1, false sinon.
      // NE PAS muter ce flag par requête : une valeur oscillante entre true/false
      // (proxy qui n'envoie pas toujours X-Forwarded-Proto) fait disparaître le
      // cookie côté navigateur → boucle de redirection infinie sur mobile.
      secure: process.env.TRUST_PROXY === "1",
      maxAge: 1000 * 60 * 60 * 24 * 90,
    },
  })
);

app.use(attachUser);

// Visiteur français ? (restriction géo du contenu NSFW, voir src/geo.js) —
// calculé une fois par requête, réutilisé par le mur d'authentification,
// par la galerie/BD/nouvelles plus bas, et par les vues EJS (res.locals,
// même mécanisme que res.locals.currentUser) pour les images du Codex.
app.use((req, res, next) => {
  req.isFrenchVisitor = isFrenchIp(req.ip);
  res.locals.isFrenchVisitor = req.isFrenchVisitor;
  next();
});

// ── IP Logger : enregistre chaque requête GET non-statique ───────────────────
app.use((req, res, next) => {
  if (req.method === 'GET') {
    const p = req.path;
    const skip = /\.(js|css|ico|png|jpg|jpeg|webp|svg|woff2?|ttf|map|gz|br)$/.test(p)
      || p.startsWith('/uploads/')
      || p.startsWith('/api/')
      || p === '/messages/events'
      || p.startsWith('/messages/load-more/')
      || p.startsWith('/messages/ref-card/')
      || isScanPath(p);
    if (!skip) {
      const ip  = getClientIp(req);
      const ua  = req.headers['user-agent'] || '';
      const ref = req.headers['referer'] || req.headers['origin'] || '';
      const al  = req.headers['accept-language'] || '';
      const chu  = req.headers['sec-ch-ua'] || '';
      const chp  = req.headers['sec-ch-ua-platform'] || '';
      const chm  = req.headers['sec-ch-ua-mobile'] || '';
      const chpv = req.headers['sec-ch-ua-platform-version'] || '';
      const uid  = req.user ? req.user.id : null;
      res.on('finish', () => {
        recordIpLog(ip, p, ua, uid, ref, al, chu, chp, res.statusCode, chm, chpv);
      });
    }
  }
  next();
});

// Détection mode navigation privée : POST depuis le client, sans auth requise
app.post('/ip-private', (req, res) => {
  const ip = getClientIp(req);
  if (ip) setIpPrivate(ip);
  res.json({ ok: true });
});

// Compte les lootboxes en attente une seule fois par requête GET et l'injecte
// dans res.locals pour que head.ejs puisse écrire window.PENDING_LOOTBOXES.
// Permet à foot.ejs de charger lootbox.js de façon paresseuse (seulement si
// count > 0 ou si la page contient un bouton déclencheur).
app.use((req, res, next) => {
  if (req.user && req.method === "GET") {
    try {
      res.locals.pendingLootboxes = getLootboxCount(req.user.id);
      const _lbCounts = getLootboxCountByType(req.user.id);
      const _tierOrder = ['mythic', 'legendary', 'epic', 'rare', 'standard'];
      res.locals.topLootboxType = _tierOrder.find(t => _lbCounts[t] > 0)
        || (_lbCounts.charm > 0 ? 'charm' : _lbCounts.theme > 0 ? 'theme' : _lbCounts.banner > 0 ? 'banner' : _lbCounts.image > 0 ? 'image' : 'standard');
    } catch (_) { res.locals.pendingLootboxes = 0; res.locals.topLootboxType = 'standard'; }
  } else {
    res.locals.pendingLootboxes = 0;
    res.locals.topLootboxType = 'standard';
  }
  next();
});

// ── Mur d'authentification global ───────────────────────────────────────────
// Seules routes accessibles sans être connecté :
//   - la page de login et logout
//   - le Codex (wiki) — texte uniquement, pas les uploads (déjà protégés)
//   - la page d'accueil et les quizz
//   - les assets statiques (déjà servis par express.static avant ce middleware)
// Tout le reste → redirect vers login pour les humains (GET),
//                 403 pour les appels API/POST sans session.
const _AUTH_PUBLIC = [
  /^\/ponhgup\/(login|logout|85zapnte|inscription|demande-compte)(\/.*)?$/,
  /^\/wiki(\/.*)?$/,
  /^\/auteurs(\/.*)?$/,
  /^\/quizz(\/.*)?$/,
  /^\/galerie$/,
  /^\/uploads\//,
  /^\/$/,
  /^\/api\/search$/,
  /^\/api\/tags\/results$/,
  /^\/sitemap\.xml$/,
  /^\/llms-full\.txt$/,
  /^\/api\/wiki(\/.*)?$/,
  /^\/rejoindre\/.+$/,
  /^\/invitation-attente$/,
  /^\/newsletter\/unsubscribe\/.+$/,
];
// Contenu NSFW (galerie/BD/nouvelles) : en France, compte obligatoire comme
// avant ; hors France (voir req.isFrenchVisitor, src/geo.js), laissé passer
// ici — les routes d'écriture/admin restent protégées par leurs propres
// requireAdmin/requireUserJson à l'intérieur de chaque routeur, geo ou pas.
const _NSFW_VIEW_PREFIXES = [/^\/galerie(\/.*)?$/, /^\/bd(\/.*)?$/, /^\/histoires(\/.*)?$/];
app.use((req, res, next) => {
  if (req.user) return next();
  if (_AUTH_PUBLIC.some(re => re.test(req.path))) return next();
  if (!req.isFrenchVisitor && _NSFW_VIEW_PREFIXES.some(re => re.test(req.path))) return next();
  if (req.method === 'GET') {
    return res.redirect(302, '/ponhgup/85zapnte?next=' + encodeURIComponent(req.originalUrl));
  }
  return res.status(403).end();
});

// Ping de présence discret (throttlé, voir recordActivityPing dans db.js) :
// contrairement à connection_logs (uniquement à la saisie du mot de passe),
// permet de savoir quand un profil est simplement en train de naviguer.
app.use((req, res, next) => {
  if (req.user) {
    // Pings uniquement sur GET et pour les vraies pages (pas les assets statiques)
    if (req.method === 'GET' && !/^\/uploads\/|^\/(public|game-covers)\//i.test(req.path)) {
      recordActivityPing(req.user.id, req.path);
    }
    checkAndGrantDailyLoginLootbox(req.user.id);
  }
  next();
});

// ── Sliding-window rate limiter (anti-DDoS) ──────────────────────────────────
// Fenêtre de 60s, max 300 requêtes par IP (utilisateur actif + assets).
// Les assets statiques et les routes internes admin sont exemptés.
// Les IPs localhost sont toujours exemptées.
// RL_EXEMPT_IPS : liste d'IPs de confiance séparées par des virgules (ex. .env)
const _RL_WINDOW_MS = 60 * 1000;
const _RL_MAX = 300;
const _RL_STATIC_EXT = /\.(js|css|ico|png|jpg|jpeg|webp|svg|woff2?|ttf|map|gz|br)$/i;
const _RL_EXEMPT = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
if (process.env.RL_EXEMPT_IPS) {
  for (const ip of process.env.RL_EXEMPT_IPS.split(',')) {
    const t = ip.trim();
    if (t) _RL_EXEMPT.add(t);
  }
}
const _rlMap = new Map(); // ip -> { count, windowStart }
setInterval(() => {
  const cutoff = Date.now() - _RL_WINDOW_MS;
  for (const [ip, entry] of _rlMap) {
    if (entry.windowStart < cutoff) _rlMap.delete(ip);
  }
}, 5 * 60 * 1000).unref();

app.use((req, res, next) => {
  // Exclure assets statiques (extensions) et uploads
  if (_RL_STATIC_EXT.test(req.path) || req.path.startsWith('/uploads/')) return next();
  const ip = getClientIp(req);
  if (_RL_EXEMPT.has(ip)) return next();
  const now = Date.now();
  let entry = _rlMap.get(ip);
  if (!entry || now - entry.windowStart >= _RL_WINDOW_MS) {
    entry = { count: 1, windowStart: now };
    _rlMap.set(ip, entry);
  } else {
    entry.count += 1;
  }
  if (entry.count > _RL_MAX) {
    console.warn('[rate-limit] 429 pour IP', ip, '—', entry.count, 'req/60s');
    return res.status(429).end('Too Many Requests');
  }
  next();
});

// Suivi des visites anonymes (non connectés) — throttlé à 1/IP/path/10min
const ANON_SKIP = ['/uploads', '/css', '/js', '/favicon', '/api', '/ponhgup', '/login', '/logout'];
app.use((req, res, next) => {
  if (!req.user && req.method === 'GET') {
    const skip = ANON_SKIP.some(p => req.path.startsWith(p));
    if (!skip && req.path !== '/') {
      recordAnonVisit(req.path, getClientIp(req), req.headers['user-agent'] || '');
    }
  }
  next();
});

// Enforcement du statut de compte.
// bloqué  → page de blocage sur toutes les routes (sauf /ponhgup et login)
// restreint → bloque galerie, BD, nouvelles, et uploads (contenu adulte/privé)
// inactif est informatif uniquement (calculé, jamais stocké).
const RESTRICTED_PREFIXES = ['/galerie', '/bd', '/histoires', '/lootbox'];
app.use((req, res, next) => {
  if (!req.user) return next();
  const status = req.user.accountStatus || 'actif';
  if (status === 'bloque') {
    // Les admins ne peuvent pas se bloquer eux-mêmes
    if (req.user.isAdmin) return next();
    if (req.path.startsWith('/ponhgup') || req.path === '/login' || req.path === '/logout') return next();
    return res.status(403).render('blocked', { user: req.user });
  }
  if (status === 'restreint') {
    const blocked = RESTRICTED_PREFIXES.some(p => req.path.startsWith(p));
    if (blocked) return res.status(403).render('blocked-restricted', { user: req.user });
  }
  next();
});

// ── Blocage pending_invite ────────────────────────────────────────────────────
// Un compte en attente d'approbation par l'inviteur ne peut pas naviguer :
// seules la page d'attente et le logout sont accessibles.
app.use((req, res, next) => {
  if (!req.user) return next();
  if (req.user.accountStatus !== 'pending_invite') return next();
  const allowedPaths = ['/invitation-attente', '/ponhgup/logout', '/ponhgup/85zapnte'];
  if (allowedPaths.some(p => req.path.startsWith(p))) return next();
  return res.redirect('/invitation-attente');
});

// ── Code invité + compteurs amis — injectés dans res.locals pour profil-nav.ejs ──
app.use((req, res, next) => {
  res.locals.inviteToken = null;
  res.locals.pendingInvitesCount = 0;
  res.locals.pendingFriendRequestsCount = 0;
  res.locals.unreadMessagesCount = 0;
  res.locals.newGiftCount = 0;
  res.locals.friendCode = null;
  if (req.user && req.method === 'GET') {
    try {
      res.locals.inviteToken = getOrCreateInviteToken(req.user.id);
      res.locals.pendingInvitesCount = countPendingInvites(req.user.id);
      res.locals.pendingFriendRequestsCount = getPendingFriendRequestsCount(req.user.id);
      res.locals.unreadMessagesCount = getUnreadCount(req.user.id);
      res.locals.newGiftCount = countNewGiftedItems(req.user.id);
      res.locals.friendCode = req.user.friendCode || null;
    } catch (_) {}
  }
  next();
});

// Expose le chemin courant pour que le lien "Se connecter" dans la nav
// puisse y revenir après connexion (paramètre ?next=).
// Expose aussi les catégories wiki pour le menu déroulant desktop.
// siteUrl : URL absolue du site, utilisée par les JSON-LD des pages wiki.
app.use((req, res, next) => {
  res.locals.currentPath = req.originalUrl;
  res.locals.wikiCategories = buildWikiRouter.CATEGORIES || [];
  res.locals.siteUrl = (req.secure ? "https" : "http") + "://" + req.get("host");
  next();
});

// Le wiki (texte) est desormais public : plus de portail de mot de passe
// unique devant tout le site. Les images, elles, restent un contenu prive
// (wiki/galerie/BD) : jamais servies sans etre connecte a un profil.
const uploadsDir = path.join(__dirname, "..", "data", "uploads");
fs.mkdirSync(uploadsDir, { recursive: true });
// Chaque fichier uploade a un nom unique (horodatage + aleatoire, voir les
// routes wiki/galerie/BD) et n'est jamais modifie sur place : un cache tres
// long est donc sans risque (une URL donnee sert toujours le meme contenu).
const RESTRICTED_IMAGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48">
  <rect width="48" height="48" rx="4" fill="#1a1208"/>
  <polygon points="24,10 6,38 42,38" fill="none" stroke="#c8880a" stroke-width="2.5" stroke-linejoin="round"/>
  <line x1="24" y1="20" x2="24" y2="30" stroke="#c8880a" stroke-width="2.2" stroke-linecap="round"/>
  <circle cx="24" cy="34.5" r="1.4" fill="#c8880a"/>
</svg>`;

app.use(
  "/uploads",
  (req, res, next) => {
    // Images marquées SFW par l'admin : accessibles sans compte, où que ce
    // soit. Hors de France, tout le reste aussi (voir req.isFrenchVisitor,
    // src/geo.js) — en France, inchangé : SFW uniquement sans compte.
    if (!req.user && getSfwSet().has('/uploads' + req.path)) return next();
    if (!req.user && !req.isFrenchVisitor) return next();
    if (!req.user) return res.status(403).end();
    const status = req.user.accountStatus || 'actif';
    if (status === 'restreint' && !req.user.isAdmin) {
      res.set('Content-Type', 'image/svg+xml');
      res.set('Cache-Control', 'no-store');
      return res.send(RESTRICTED_IMAGE_SVG);
    }
    next();
  },
  express.static(uploadsDir, { maxAge: "1y", immutable: true })
);

// Jeux statiques (HTML5) : servis dynamiquement selon games/games.json.
// Chaque jeu a un slug (ex. "thog") et un répertoire relatif dans games/.
// maxAge court (1j) car les assets peuvent changer entre updates.
const GAMES_DIR = path.join(__dirname, "..", "games");
const GAMES_JSON = path.join(GAMES_DIR, "games.json");

function readGamesJson() {
  try { return JSON.parse(fs.readFileSync(GAMES_JSON, "utf8")); } catch { return []; }
}

// ── Injection dans les pages HTML des jeux ───────────────────────────────────
// Toutes les pages .html d'un jeu (entry + pages internes comme gloryhole.html)
// sont servies dynamiquement avec deux scripts injectés :
//   1. Wrapper localStorage → isole les saves par utilisateur (préfixe u<id>_)
//   2. Shim Electron → remplace ipcRenderer / fs par des équivalents navigateur
//      (openOffline/openOnline, saveGame/getSavedGame, saveGallery/getGallerySave)

function buildGameInject(userId, game, nonce) {
  const prefix = "u" + userId + "_";
  const slug   = game.slug;
  const onlineUrl = game.online_url ? JSON.stringify(game.online_url) : "null";

  return (
    `<script nonce="${nonce}">(function(){` +
    // ── 1. Wrapper localStorage ──────────────────────────────────────────────
    `var p=${JSON.stringify(prefix)},_s=window.localStorage;` +
    `function NS(){` +
      `this.getItem=function(k){return _s.getItem(p+k)};` +
      `this.setItem=function(k,v){return _s.setItem(p+k,v)};` +
      `this.removeItem=function(k){return _s.removeItem(p+k)};` +
      `this.clear=function(){var r=[];for(var i=0;i<_s.length;i++){var k=_s.key(i);if(k&&k.indexOf(p)===0)r.push(k);}r.forEach(function(k){_s.removeItem(k)})};` +
      `this.key=function(n){var c=0;for(var i=0;i<_s.length;i++){var k=_s.key(i);if(k&&k.indexOf(p)===0){if(c===n)return k.slice(p.length);c++;}}return null};` +
      `Object.defineProperty(this,"length",{get:function(){var c=0;for(var i=0;i<_s.length;i++){var k=_s.key(i);if(k&&k.indexOf(p)===0)c++;}return c}});` +
    `}` +
    `var _ns=new NS();` +
    `try{Object.defineProperty(window,"localStorage",{get:function(){return _ns}})}catch(e){}` +
    // ── 2. Shim Electron ────────────────────────────────────────────────────
    // Navigation entre pages du jeu
    `window.openOffline=window.openOffline||function(){location.href="gloryhole.html"};` +
    `window.openOnline=window.openOnline||function(){var u=${onlineUrl};if(u)window.open(u,"_blank")};` +
    // Saves via localStorage (remplace fs.writeFileSync du preload Electron)
    `window.saveGame=window.saveGame||function(c){try{localStorage.setItem("save",c)}catch(e){}};` +
    `window.getSavedGame=window.getSavedGame||function(){` +
      `var d=localStorage.getItem("save");if(!d)throw new Error("No save");return JSON.parse(d)};` +
    `window.saveGallery=window.saveGallery||function(c){try{localStorage.setItem("gallery",c)}catch(e){}};` +
    `window.getGallerySave=window.getGallerySave||function(){` +
      `var d=localStorage.getItem("gallery");if(!d)throw new Error("No gallery");return JSON.parse(d)};` +
    // getContent lit un fichier JSON via XHR synchrone (héritage Electron/fs)
    `window.getContent=window.getContent||function(){` +
      `var x=new XMLHttpRequest();x.open("GET","static/json/v5_1.json",false);x.send();` +
      `return JSON.parse(x.responseText)};` +
    // Contrôle volume depuis le parent via postMessage
    `window.addEventListener("message",function(e){` +
      `if(!e.data||e.data.type!=="gh_setVolume")return;` +
      `var v=Math.max(0,Math.min(1,Number(e.data.volume)||0));` +
      `document.querySelectorAll("audio,video").forEach(function(a){a.volume=v;a.muted=v===0;});` +
    `});` +
    `}());</script>`
  );
}

function serveGameHtml(req, res, next, game, filePath) {
  let html;
  try { html = fs.readFileSync(filePath, "utf8"); }
  catch { return next(); }
  // Nonce dédié pour cette page de jeu
  const gameNonce = crypto.randomBytes(16).toString("base64");
  // Les jeux HTML ont leurs propres scripts internes sans nonce : on autorise
  // 'unsafe-inline' uniquement sur les pages /games/* et nulle part ailleurs.
  res.setHeader("Content-Security-Policy",
    `default-src 'self'; ` +
    `script-src 'nonce-${gameNonce}' 'unsafe-inline' 'self'; ` +
    `style-src 'self' 'unsafe-inline'; ` +
    `img-src 'self' data: blob: https://flagcdn.com; ` +
    `connect-src 'self'; ` +
    `media-src 'self'; ` +
    `object-src 'none'; ` +
    `base-uri 'self'; ` +
    `frame-ancestors 'self';`
  );
  const inject = buildGameInject(req.user.id, game, gameNonce);
  if (html.includes("<head>")) html = html.replace("<head>", "<head>" + inject);
  else if (/<html/i.test(html)) html = html.replace(/(<html[^>]*>)/i, "$1" + inject);
  else html = inject + html;
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.send(html);
}

// /play → page d'entrée du jeu (URL propre exposée aux utilisateurs)
app.get("/games/:slug/play", (req, res, next) => {
  if (!req.user) return res.status(403).end();
  const game = readGamesJson().find(g => g.slug === req.params.slug);
  if (!game) return res.status(404).end();
  if (game.disabled) return res.status(403).send("Ce jeu est temporairement indisponible.");
  if (game.adminOnly && !req.user.isAdmin) return res.status(403).end();
  serveGameHtml(req, res, next, game, path.join(GAMES_DIR, game.dir, game.entrypoint));
});

// *.html internes → permet la navigation entre pages du jeu (ex. onlineoffline → gloryhole)
app.get("/games/:slug/*.html", (req, res, next) => {
  if (!req.user) return res.status(403).end();
  const game = readGamesJson().find(g => g.slug === req.params.slug);
  if (!game) return res.status(404).end();
  if (game.disabled) return res.status(403).send("Ce jeu est temporairement indisponible.");
  if (game.adminOnly && !req.user.isAdmin) return res.status(403).end();
  const gameDir  = path.resolve(GAMES_DIR, game.dir);
  const filePath = path.resolve(gameDir, req.params[0] + ".html");
  if (!filePath.startsWith(gameDir + path.sep) && filePath !== gameDir) return res.status(403).end();
  serveGameHtml(req, res, next, game, filePath);
});

// Illustrations des jeux (pas d'auth requise — images publiques)
app.use("/game-covers", express.static(path.join(GAMES_DIR, "covers"), { maxAge: "7d" }));

// Assets statiques des jeux (JS, CSS, images…)
// Godot exige Content-Type: application/wasm pour les .wasm, sinon le navigateur refuse
app.use("/games/:slug", (req, res, next) => {
  if (!req.user) return res.status(403).end();
  const game = readGamesJson().find(g => g.slug === req.params.slug);
  if (!game) return res.status(404).end();
  if (game.adminOnly && !req.user.isAdmin) return res.status(403).end();
  if (req.path.endsWith(".wasm")) res.setHeader("Content-Type", "application/wasm");
  express.static(path.join(GAMES_DIR, game.dir), { maxAge: "1d" })(req, res, next);
});

// THOG référence ses assets avec des chemins absolus /static/... (héritage Electron).
app.use(
  "/static",
  (req, res, next) => (req.user ? next() : res.status(403).end()),
  express.static(path.join(GAMES_DIR, "mjlc", "resources", "app", "static"), { maxAge: "1d" })
);

// Genere en tache de fond les vignettes manquantes pour les images deja
// uploadees avant l'ajout de cette fonctionnalite (voir src/thumbs.js).
// Volontairement non attendu : ne doit jamais retarder le demarrage.
backfillThumbs("wiki");
backfillThumbs("gallery");
backfillThumbs("bd");

app.use((req, res, next) => {
  res.locals.thumbUrl = thumbUrl;
  // Vignette de l'avatar de profil : pré-calculée ici pour que la nav
  // l'ait sans requête supplémentaire dans le partial profile-avatar.
  if (req.user && req.user.profileImageId) {
    const img = getGalleryImage(req.user.profileImageId);
    if (img) {
      const firstPath = (img.imagePaths && img.imagePaths[0]) || img.filename || null;
      res.locals.profileAvatarThumb = firstPath ? thumbUrl(firstPath) : null;
      res.locals.profileImageCrop = req.user.profileImageCrop || null;
    }
  }
  next();
});

// Blacklist personnelle de tags (voir /tags/masques) : exposee au client
// (window.TAG_BLACKLIST, voir partials/head.ejs) pour masquer partout tout
// contenu portant un de ces tags. Toujours calculee (pas de raccourci
// /favoris comme tagRegistry ci-dessous) car les sous-pages notes en ont
// aussi besoin pour filtrer leurs propres cartes.
app.use((req, res, next) => {
  res.locals.tagBlacklist = req.user ? listBlacklistedTags(req.user.id).map((r) => r.tag) : [];
  next();
});

// Mode couple (lié par l'admin, voir /ponhgup) : expose le/la partenaire pour
// le lien dans le menu profil (voir partials/top-nav.ejs). Toujours
// calculé (une seule lecture par PK, négligeable) plutôt que scopé à
// certaines pages, pour que le lien apparaisse dans le header partout.
app.use((req, res, next) => {
  // Seuls les champs nécessaires à la nav sont exposés — jamais l'objet complet
  // (email, birthYear, coins, orientation, lastPath, etc. sont privés).
  const _pRaw = (req.user && req.user.partnerId) ? getUserById(req.user.partnerId) : null;
  // Vérification bidirectionnelle : le partenaire doit aussi pointer vers moi.
  const _pValid = _pRaw && _pRaw.partnerId === req.user.id;
  res.locals.partnerUser = _pValid
    ? { id: _pRaw.id, displayName: _pRaw.displayName, profileColor: _pRaw.profileColor, profileImageId: _pRaw.profileImageId, profileImageCrop: _pRaw.profileImageCrop }
    : null;
  next();
});

// ── Langue active ────────────────────────────────────────────────────────────
// Langue : session.lang (choix explicite) ou 'fr' par défaut.
app.use((req, res, next) => {
  const lang = (req.session && req.session.lang === "en") ? "en" : "fr";
  res.locals.lang = lang;
  // Helper dans les vues : t(fallbackFr, entityType, id, field)
  // Retourne la traduction EN si dispo, sinon le texte FR fourni.
  res.locals.t = function(fallback, entity, id, field) {
    if (lang === "fr" || !entity) return fallback;
    const tr = getTranslation(entity, id, field, lang);
    return (tr !== null && tr !== "") ? tr : fallback;
  };
  next();
});

// Route POST /set-lang : change la langue en session, répond 204 (appelé en fetch).
app.post("/set-lang", (req, res) => {
  const lang = req.body && req.body.lang === "en" ? "en" : "fr";
  if (req.session) {
    req.session.lang = lang;
    req.session.save(() => res.sendStatus(204));
  } else {
    res.sendStatus(204);
  }
});

// Profils de recherche personnels (voir "Enregistrer le filtre" dans les
// volets Codex/Galerie) : calculés seulement sur les pages où le bloc
// "Profils de recherche" peut apparaître, pour ne pas ajouter une requête
// inutile ailleurs. Strictement privés (filtrés par user_id), jamais
// visibles par un autre profil — même portée que tagBlacklist ci-dessus.
app.use((req, res, next) => {
  res.locals.wikiFilterProfiles = (req.user && req.path.indexOf("/wiki") === 0)
    ? listFilterProfiles(req.user.id, "wiki") : [];
  res.locals.galleryFilterProfiles = (req.user && req.path.indexOf("/galerie") === 0)
    ? listFilterProfiles(req.user.id, "gallery") : [];
  next();
});

// Badges "EN" pour l'admin : ensembles des IDs ayant une traduction anglaise,
// exposés en res.locals pour wiki-card.ejs et protagonistes.ejs.
app.use((req, res, next) => {
  if (req.user && req.user.isAdmin && req.method === "GET") {
    try {
      const wikiEn = getFieldTranslationsByEntity("wiki", "title", "en");
      res.locals.wikiEnIds = new Set(Object.keys(wikiEn).map(Number));
      const protEn = getFieldTranslationsByEntity("protagoniste", "description", "en");
      res.locals.protEnIds = new Set(Object.keys(protEn).map(Number));
    } catch (_) {
      res.locals.wikiEnIds = new Set();
      res.locals.protEnIds = new Set();
    }
  }
  next();
});

// Classification de chaque tag (couleur/comportement du badge, voir
// src/tagRegistry.js) : calculee une fois par requete, exposee a toutes les
// vues (utilisee par tags.ejs/wiki-detail.ejs) et au client (window.TAG_REGISTRY,
// voir partials/head.ejs) pour colorer les badges construits en JS
// (galerie/BD). Le contenu prive (galerie/BD) n'entre dans le calcul que
// pour un visiteur connecte, coherent avec le reste du site.
app.use((req, res, next) => {
  // Le profil (/favoris et ses sous-pages) n'affiche jamais de badge de tag :
  // pas la peine de scanner wiki/galerie/BD à chaque chargement pour rien.
  // head.ejs retombe déjà sur {} si tagRegistry n'est pas défini.
  if (req.path === "/favoris" || req.path.startsWith("/favoris/")) {
    return next();
  }
  try {
    res.locals.tagRegistry = buildTagRegistry({
      wikiPages: listWikiPages(),
      galleryImages: req.user ? listGalleryImages() : [],
      bdBooks: req.user ? listBdBooks() : [],
      tagMeta: getAllTagMeta(),
      tagParents: getAllTagParents(),
      tagCategories: getAllTagCategories(),
      tagSubcategories: getAllTagSubcategories(),
    });
  } catch (_) {
    res.locals.tagRegistry = {};
  }
  // Libellés des catégories (clé → nom affiché), pour que le JS client
  // (galerie/BD) puisse regrouper les tags par catégorie dans les volets de
  // détail, sans round-trip réseau. Voir window.TAG_CATEGORIES (head.ejs).
  try {
    res.locals.tagCategoryLabels = {};
    getAllCategories().forEach((c) => { res.locals.tagCategoryLabels[c.key] = c.label; });
  } catch (_) {
    res.locals.tagCategoryLabels = {};
  }
  next();
});

// ── Rate limit spécifique /api/search (20 req/60s par IP) ───────────────────
// La recherche est coûteuse (5 requêtes SQL full-scan). La limite globale
// (300/60s) est trop laxiste pour cet endpoint : 20/60s est suffisant pour
// un usage humain et coupe court à tout abus automatisé.
const _searchRl = new Map();
setInterval(() => {
  const cutoff = Date.now() - _RL_WINDOW_MS;
  for (const [ip, e] of _searchRl) if (e.windowStart < cutoff) _searchRl.delete(ip);
}, 5 * 60 * 1000).unref();

// ── Recherche globale multi-section ─────────────────────────────────────────
app.get("/api/search", function (req, res) {
  const _sip = getClientIp(req);
  if (!_RL_EXEMPT.has(_sip)) {
    const _now = Date.now(); let _se = _searchRl.get(_sip);
    if (!_se || _now - _se.windowStart >= _RL_WINDOW_MS) { _se = { count: 1, windowStart: _now }; _searchRl.set(_sip, _se); }
    else _se.count++;
    if (_se.count > 20) return res.status(429).json({ results: {} });
  }
  var q = String(req.query.q || "").trim();
  if (q.length < 2) return res.json({ results: {} });
  // Log la requête de recherche pour l'IP (détection de prompt injection, enum)
  var _searchIp = (req.ip || '').replace(/^::ffff:/, '');
  if (_searchIp) recordFormInput(_searchIp, 'search', q, '/api/search');
  var ql = q.toLowerCase();
  var pat = "%" + ql + "%";
  var results = {};
  // Sentinelle : ne correspond à aucun user_id réel, évite de brancher la
  // requête selon connecté/non connecté pour exclure le contenu masqué
  // (voir bouton "Masquer" et content_reactions.hidden).
  var uid = req.user ? req.user.id : -1;

  // Wiki — public (texte accessible sans connexion)
  try {
    var wikiRows = db
      .prepare(
        "SELECT id, title, slug FROM wiki_pages WHERE (lower(title) LIKE ? OR lower(content) LIKE ? OR lower(tags) LIKE ? OR lower(meta) LIKE ?) " +
        "AND id NOT IN (SELECT item_id FROM content_reactions WHERE user_id = ? AND item_type = 'wiki' AND hidden = 1) LIMIT 6"
      )
      .all(pat, pat, pat, pat, uid);
    if (wikiRows.length)
      results.wiki = wikiRows.map(function (r) {
        return { title: r.title, url: "/wiki/" + (r.slug || r.id) };
      });
  } catch (_) {}

  // Contenus privés — connexion requise
  if (req.user) {
    try {
      var galRows = db
        .prepare(
          "SELECT id, title FROM gallery_images WHERE (lower(title) LIKE ? OR lower(notes) LIKE ? OR lower(tags) LIKE ?) " +
          "AND id NOT IN (SELECT item_id FROM content_reactions WHERE user_id = ? AND item_type = 'gallery' AND hidden = 1) LIMIT 5"
        )
        .all(pat, pat, pat, uid);
      if (galRows.length)
        results.galerie = galRows.map(function (r) {
          return { title: r.title || "Image #" + r.id, url: "/galerie" };
        });
    } catch (_) {}

    try {
      var bdRows = db
        .prepare(
          "SELECT id, title FROM bd_books WHERE (lower(title) LIKE ? OR lower(description) LIKE ? OR lower(tags) LIKE ?) " +
          "AND id NOT IN (SELECT item_id FROM content_reactions WHERE user_id = ? AND item_type = 'bd' AND hidden = 1) LIMIT 5"
        )
        .all(pat, pat, pat, uid);
      if (bdRows.length)
        results.bd = bdRows.map(function (r) {
          return { title: r.title, url: "/bd" };
        });
    } catch (_) {}

    try {
      var linkRows = db
        .prepare(
          "SELECT id, title FROM links WHERE lower(title) LIKE ? OR lower(description) LIKE ? LIMIT 5"
        )
        .all(pat, pat);
      if (linkRows.length)
        results.liens = linkRows.map(function (r) {
          return { title: r.title, url: "/liens" };
        });
    } catch (_) {}

    try {
      var quizzResults = [];
      (config.sections || []).forEach(function (s, si) {
        (s.questions || []).forEach(function (qq) {
          if (quizzResults.length >= 5) return;
          if ((qq.question || "").toLowerCase().indexOf(ql) !== -1)
            quizzResults.push({ title: qq.question, url: "/section/" + si });
        });
      });
      if (quizzResults.length) results.quizz = quizzResults;
    } catch (_) {}
  }

  res.json({ results: results });
});

// ── Page /tags : tous les tags de tous les contenus ────────────────────────
function parseTags(raw) {
  try { return JSON.parse(raw || "[]"); } catch (_) { return []; }
}

// Détermine le type d'un tag : priorité au tag_meta, puis détection automatique
// par le nom ("ultra" et "irréaliste" sont des types spéciaux).
var AUTO_TYPES = { ultra: "ultra", "irréaliste": "irrealiste", fantaisie: "irrealiste" };
function resolveTagType(tagName, metaMap) {
  if (metaMap && metaMap[tagName]) return metaMap[tagName];
  return AUTO_TYPES[tagName] || "normal";
}

app.get("/tags", function (req, res) {
  var wiki = {}, galerie = {}, bd = {};
  function fill(rows, target) {
    rows.forEach(function (r) {
      parseTags(r.tags).forEach(function (t) {
        var k = String(t).toLowerCase().trim();
        if (k) target[k] = (target[k] || 0) + 1;
      });
    });
  }
  try { fill(db.prepare("SELECT tags FROM wiki_pages").all(), wiki); } catch (_) {}
  if (req.user) {
    try { fill(db.prepare("SELECT tags FROM gallery_images").all(), galerie); } catch (_) {}
    try { fill(db.prepare("SELECT tags FROM bd_books").all(), bd); } catch (_) {}
  }
  var metaMap = {};
  try { metaMap = getAllTagMeta(); } catch (_) {}
  var categoryMap = {};
  try { categoryMap = getAllTagCategories(); } catch (_) {}

  // Tags venant du contenu
  var allKeys = new Set(Object.keys(wiki).concat(Object.keys(galerie)).concat(Object.keys(bd)));
  // Tags standalone (dans tag_meta mais pas dans le contenu)
  Object.keys(metaMap).forEach(function (t) { allKeys.add(t); });
  // Tags masqués (voir /tags/masques) : invisibles sur cette page, comme
  // partout ailleurs sur le site pour ce profil.
  if (req.user) {
    try { listBlacklistedTags(req.user.id).forEach(function (r) { allKeys.delete(r.tag); }); } catch (_) {}
  }

  var parentMap = {};
  try { parentMap = getAllTagParents(); } catch (_) {}
  var subcategoryMap = {};
  try { subcategoryMap = getAllTagSubcategories(); } catch (_) {}
  var rowidMap = {};
  try { db.prepare("SELECT tag, rowid FROM tag_meta").all().forEach(function (r) { rowidMap[r.tag] = r.rowid; }); } catch (_) {}

  var tags = Array.from(allKeys).map(function (t) {
    return {
      tag:         t,
      count:       (wiki[t] || 0) + (galerie[t] || 0) + (bd[t] || 0),
      breakdown:   { wiki: wiki[t] || 0, galerie: galerie[t] || 0, bd: bd[t] || 0 },
      type:        resolveTagType(t, metaMap),
      category:    categoryMap[t] || "autre",
      parent:      parentMap[t] || "",
      subcategory: subcategoryMap[t] || "",
      rowid:       rowidMap[t] || 0,
    };
  }).sort(function (a, b) {
    var d = b.count - a.count;
    return d !== 0 ? d : a.tag.localeCompare(b.tag, "fr");
  });

  // Gradient basé sur le count réel (pas le rang) : même count → même couleur
  var maxCount = tags.length > 0 ? tags[0].count : 1;
  var minCount = tags.length > 0 ? tags[tags.length - 1].count : 0;
  var range = maxCount - minCount;
  tags = tags.map(function (item) {
    var pct = range > 0 ? (maxCount - item.count) / range : 0;
    return Object.assign({}, item, { pct: parseFloat(pct.toFixed(3)) });
  });

  var wikiPageByTitle = {};
  try {
    db.prepare("SELECT id, title FROM wiki_pages").all().forEach(function (p) {
      wikiPageByTitle[p.title.toLowerCase().trim()] = p.id;
    });
  } catch (_) {}

  var dynamicCategoriesWithSubs = [];
  try { dynamicCategoriesWithSubs = getAllCategoriesWithSubs(); } catch (_) {}
  res.render("tags", { config, tags, wikiPageByTitle, currentUser: req.user || null, dynamicCategoriesWithSubs });
});

// ── API admin : créer un tag standalone ────────────────────────────────────
app.post("/api/tags/create", function (req, res) {
  if (!req.user || !req.user.isAdmin) return res.status(403).json({ ok: false, error: "Interdit" });
  var tag      = String(req.body.tag      || "").toLowerCase().trim();
  var category = String(req.body.category || "autre").toLowerCase().trim();
  if (!tag) return res.status(400).json({ ok: false, error: "Tag vide" });
  createStandaloneTag(tag, category);
  if (category && category !== "autre") setTagCategory(tag, category);
  res.json({ ok: true, tag, category });
});

// ── API admin : changer la catégorie d'un tag ──────────────────────────────
app.put("/api/tags/category", function (req, res) {
  if (!req.user || !req.user.isAdmin) return res.status(403).json({ ok: false, error: "Interdit" });
  var tag      = String(req.body.tag      || "").toLowerCase().trim();
  var category = String(req.body.category || "autre").toLowerCase().trim();
  if (!tag) return res.status(400).json({ ok: false, error: "Tag vide" });
  setTagCategory(tag, category);
  res.json({ ok: true });
});

// ── API admin : définir le tag principal (agrégation) ─────────────────────
app.put("/api/tags/parent", function (req, res) {
  if (!req.user || !req.user.isAdmin) return res.status(403).json({ ok: false, error: "Interdit" });
  var tag    = String(req.body.tag    || "").toLowerCase().trim();
  var parent = String(req.body.parent || "").toLowerCase().trim();
  if (!tag) return res.status(400).json({ ok: false, error: "Tag vide" });
  // Un tag ne peut pas être sa propre déclinaison
  if (tag === parent) return res.json({ ok: false, error: "Circulaire" });
  setTagParent(tag, parent);
  res.json({ ok: true });
});

// ── API admin : définir la sous-catégorie d'un tag ────────────────────────
app.put("/api/tags/subcategory", function (req, res) {
  if (!req.user || !req.user.isAdmin) return res.status(403).json({ ok: false, error: "Interdit" });
  var tag         = String(req.body.tag         || "").toLowerCase().trim();
  var subcategory = String(req.body.subcategory || "").toLowerCase().trim();
  var category    = req.body.category != null ? String(req.body.category).toLowerCase().trim() : null;
  if (!tag) return res.status(400).json({ ok: false, error: "Tag vide" });
  setTagSubcategory(tag, subcategory, category);
  res.json({ ok: true });
});

// ── API admin : renommer un tag partout ────────────────────────────────────
app.put("/api/tags/rename", function (req, res) {
  if (!req.user || !req.user.isAdmin) return res.status(403).json({ ok: false, error: "Interdit" });
  var oldTag = String(req.body.oldTag || "").toLowerCase().trim();
  var newTag = String(req.body.newTag || "").toLowerCase().trim();
  if (!oldTag || !newTag) return res.status(400).json({ ok: false, error: "Tags invalides" });
  if (oldTag === newTag) return res.json({ ok: true });
  // Vérification de doublon : le nouveau tag ne doit pas déjà exister dans le contenu
  try {
    var exists = false;
    [
      "SELECT tags FROM wiki_pages",
      "SELECT tags FROM gallery_images",
      "SELECT tags FROM bd_books",
    ].forEach(function (q) {
      if (exists) return;
      db.prepare(q).all().forEach(function (r) {
        if (exists) return;
        try {
          if (JSON.parse(r.tags || "[]").some(function (t) {
            return String(t).toLowerCase().trim() === newTag;
          })) exists = true;
        } catch (_) {}
      });
    });
    if (exists) return res.status(409).json({ ok: false, error: "Ce tag existe déjà" });
    renameTagEverywhere(oldTag, newTag);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e.message) });
  }
});

// ── API admin : gestion catégories ────────────────────────────────────────
app.get("/api/tag-categories", function (req, res) {
  if (!req.user || !req.user.isAdmin) return res.status(403).json({ ok: false });
  var cats = [];
  try { cats = getAllCategoriesWithSubs(); } catch (_) {}
  res.json({ ok: true, categories: cats });
});

app.post("/api/tag-categories", function (req, res) {
  if (!req.user || !req.user.isAdmin) return res.status(403).json({ ok: false });
  var label      = String(req.body.label      || "").trim();
  var key        = String(req.body.key        || "").trim() || label.toLowerCase().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  var has_subcats = req.body.has_subcats ? 1 : 0;
  if (!label) return res.status(400).json({ ok: false, error: "Label requis" });
  var k = createCategory(key, label, has_subcats);
  if (!k) return res.status(409).json({ ok: false, error: "Clé déjà utilisée" });
  res.json({ ok: true, key: k });
});

app.put("/api/tag-categories/:key", function (req, res) {
  if (!req.user || !req.user.isAdmin) return res.status(403).json({ ok: false });
  var key        = String(req.params.key || "");
  var label      = String(req.body.label || "").trim();
  var has_subcats = req.body.has_subcats ? 1 : 0;
  if (!label) return res.status(400).json({ ok: false, error: "Label requis" });
  updateCategory(key, label, has_subcats);
  res.json({ ok: true });
});

app.delete("/api/tag-categories/:key", function (req, res) {
  if (!req.user || !req.user.isAdmin) return res.status(403).json({ ok: false });
  var key = String(req.params.key || "");
  var ok = deleteCategory(key);
  if (!ok) return res.status(409).json({ ok: false, error: "Catégorie utilisée ou protégée" });
  res.json({ ok: true });
});

// ── API admin : gestion sous-catégories ───────────────────────────────────
app.post("/api/tag-subcategories", function (req, res) {
  if (!req.user || !req.user.isAdmin) return res.status(403).json({ ok: false });
  var label       = String(req.body.label        || "").trim();
  var categoryKey = String(req.body.category_key || "").trim();
  var key         = String(req.body.key          || "").trim() || label.toLowerCase().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!label || !categoryKey) return res.status(400).json({ ok: false, error: "Label et catégorie requis" });
  var k = createSubcategoryEntry(key, label, categoryKey);
  if (!k) return res.status(409).json({ ok: false, error: "Clé déjà utilisée pour cette catégorie" });
  res.json({ ok: true, key: k });
});

app.put("/api/tag-subcategories/:categoryKey/:key", function (req, res) {
  if (!req.user || !req.user.isAdmin) return res.status(403).json({ ok: false });
  var key         = String(req.params.key         || "");
  var categoryKey = String(req.params.categoryKey || "");
  var label       = String(req.body.label         || "").trim();
  if (!label) return res.status(400).json({ ok: false, error: "Label requis" });
  updateSubcategoryEntry(key, categoryKey, label);
  res.json({ ok: true });
});

app.delete("/api/tag-subcategories/:categoryKey/:key", function (req, res) {
  if (!req.user || !req.user.isAdmin) return res.status(403).json({ ok: false });
  var key         = String(req.params.key         || "");
  var categoryKey = String(req.params.categoryKey || "");
  var ok = deleteSubcategoryEntry(key, categoryKey);
  if (!ok) return res.status(409).json({ ok: false, error: "Sous-catégorie utilisée par des tags" });
  res.json({ ok: true });
});

// ── API admin : changer le type d'un tag ───────────────────────────────────
app.put("/api/tags/type", function (req, res) {
  if (!req.user || !req.user.isAdmin) return res.status(403).json({ ok: false, error: "Interdit" });
  var tag  = String(req.body.tag  || "").toLowerCase().trim();
  var type = String(req.body.type || "normal");
  if (!tag) return res.status(400).json({ ok: false, error: "Tag vide" });
  setTagType(tag, type);
  res.json({ ok: true });
});

// ── API : résultats pour un tag donné ──────────────────────────────────────
app.get("/api/tags/results", function (req, res) {
  var tag = String(req.query.tag || "").toLowerCase().trim();
  if (!tag) return res.json({ wiki: [], galerie: [], bd: [], type: "normal" });
  var metaMap = {};
  try { metaMap = getAllTagMeta(); } catch (_) {}
  var type = resolveTagType(tag, metaMap);
  var result = { wiki: [], galerie: [], bd: [], nouvelles: [], type: type };
  function hasTag(raw) {
    return parseTags(raw).some(function (t) { return String(t).toLowerCase().trim() === tag; });
  }
  try {
    db.prepare("SELECT id, title, tags FROM wiki_pages").all().forEach(function (r) {
      if (hasTag(r.tags)) result.wiki.push({ id: r.id, title: r.title });
    });
  } catch (_) {}
  if (req.user) {
    try {
      db.prepare("SELECT id, title, tags FROM gallery_images").all().forEach(function (r) {
        if (hasTag(r.tags)) result.galerie.push({ id: r.id, title: r.title || "Image #" + r.id });
      });
    } catch (_) {}
    try {
      db.prepare("SELECT id, title, tags FROM bd_books").all().forEach(function (r) {
        if (hasTag(r.tags)) result.bd.push({ id: r.id, title: r.title });
      });
    } catch (_) {}
    try {
      var isAdminUser = !!req.user.isAdmin;
      db.prepare("SELECT id, title, tags, stage, hidden FROM nouvelles").all().forEach(function (r) {
        if (!isAdminUser && (r.stage === "brouillon" || r.hidden)) return;
        if (hasTag(r.tags)) result.nouvelles.push({ id: r.id, title: r.title });
      });
    } catch (_) {}
  }
  res.json(result);
});

// ── Blacklist personnelle de tags ("Masquer le tag" dans la popup tag) ─────
app.post("/api/tags/blacklist", function (req, res) {
  if (!req.user) return res.status(403).json({ ok: false, error: "Interdit" });
  var tag = String(req.body.tag || "").toLowerCase().trim();
  if (!tag) return res.status(400).json({ ok: false, error: "Tag vide" });
  addBlacklistedTag(req.user.id, tag);
  res.json({ ok: true });
});

app.delete("/api/tags/blacklist", function (req, res) {
  if (!req.user) return res.status(403).json({ ok: false, error: "Interdit" });
  var tag = String(req.body.tag || "").toLowerCase().trim();
  removeBlacklistedTag(req.user.id, tag);
  res.json({ ok: true });
});

// ── Sous-page dédiée : gérer la blacklist (retrait uniquement, l'ajout se
// fait depuis la popup tag partagée, voir partials/tag-popup.ejs) ──────────
app.get("/tags/masques", function (req, res) {
  if (!req.user) return res.redirect("/ponhgup/85zapnte?next=" + encodeURIComponent("/tags/masques"));
  res.render("tags-masques", { config, blacklist: listBlacklistedTags(req.user.id) });
});

// ── Profils de recherche personnels (Codex/Galerie) ─────────────────────────
// "state" est un blob opaque construit par public/wiki.js ou
// public/gallery.js (jamais interprété ici) : voir listFilterProfiles/
// createFilterProfile dans db.js.
var FILTER_PROFILE_SECTIONS = ["wiki", "gallery"];
app.post("/api/filter-profils", function (req, res) {
  if (!req.user) return res.status(403).json({ ok: false, error: "Interdit" });
  var section = String(req.body.section || "");
  var name = String(req.body.name || "").trim().slice(0, 60);
  if (FILTER_PROFILE_SECTIONS.indexOf(section) === -1) return res.status(400).json({ ok: false, error: "Section invalide" });
  if (!name) return res.status(400).json({ ok: false, error: "Nom vide" });
  var id = createFilterProfile(req.user.id, section, name, req.body.state || {});
  res.json({ ok: true, id: id });
});

app.delete("/api/filter-profils/:id", function (req, res) {
  if (!req.user) return res.status(403).json({ ok: false, error: "Interdit" });
  var id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ ok: false });
  deleteFilterProfile(req.user.id, id);
  res.json({ ok: true });
});

// Page menu mobile (accessible uniquement via la tabbar, mais pas de restriction
// technique : fonctionne aussi sur desktop pour ne pas bloquer un lien partagé)
app.get("/mobile-menu", (req, res) => {
  res.render("mobile-menu", { config, currentUser: req.user || null });
});

const buildCustomQuizRouter = require("./routes/custom-quiz");
const buildProfilQuizRouter = require("./routes/profil-quiz");
const buildParodiesRouter = require("./routes/parodies");
const buildLootboxRouter = require("./routes/lootbox");
const buildCoffreRouter = require("./routes/coffre");
const buildJeuRouter = require("./routes/jeu");
const buildArcadeRouter = require("./routes/arcade");
const buildProfilRouter = require("./routes/profil");
const buildInviteRouter  = require("./routes/invite");
const buildDecouvrirRouter = require("./routes/decouvrir");
const buildApiWikiRouter = require("./routes/api-wiki");
app.use("/api/wiki", buildApiWikiRouter());
app.use("/quizz/profil", buildProfilQuizRouter(config));
app.use("/quizz", buildCustomQuizRouter(config));
app.use("/", buildQuizRouter(config));
app.use("/ponhgup", buildAdminRouter(config));
app.use("/liens", buildLinksRouter(config));
app.use("/wiki", buildWikiRouter(config));
app.use("/galerie", buildGalleryRouter(config));
app.use("/bd", buildBdRouter(config));
app.use("/favoris", buildFavoritesRouter(config));
app.use("/coffre", buildCoffreRouter(config));
app.use("/compte", buildAccountRouter(config));
app.use("/couple", buildCoupleRouter(config));
app.use("/histoires", buildNouvellesRouter(config));
app.use("/personnages", buildProtagonistesRouter(config));
app.use("/races", buildRacesRouter(config));
app.use("/parodies", buildParodiesRouter(config));
app.use("/lootbox", buildLootboxRouter(config));
app.use("/jeux", buildJeuRouter(config));
app.use("/arcade", buildArcadeRouter(config));
app.use("/profil", buildProfilRouter(config));
app.use("/rejoindre", buildInviteRouter(config));
app.use("/membres", buildDecouvrirRouter(config));
app.use("/messages", buildMessagesRouter(config));

// Désinscription newsletter (lien public, sans connexion requise)
app.get("/newsletter/unsubscribe/:token", (req, res) => {
  const ok = unsubscribeByNewsletterToken(req.params.token);
  res.render("newsletter-unsubscribe", { ok });
});

// Page d'attente pour les comptes FR en attente de validation par l'inviteur
app.get("/invitation-attente", (req, res) => {
  res.render("invitation-attente", {});
});

// ── Pages auteurs publiques (E-E-A-T) ────────────────────────────────────────
// /auteurs/:slug — biographie de l'auteur, liste de ses articles Codex.
// Accessible sans auth (le Codex est public).
app.get("/auteurs/:slug", (req, res) => {
  const author = getCodexAuthorBySlug(req.params.slug);
  if (!author) return res.status(404).render("404", { config });
  const pages = listWikiPages().filter((p) => {
    const m = p.meta || {};
    return m.author_main === author.slug ||
      (Array.isArray(m.authors_secondary) && m.authors_secondary.some((a) => a.slug === author.slug));
  });
  res.render("auteur-detail", { config, author, pages });
});

// ── Index JSON léger du Codex (crawlers IA, outils tiers) ───────────────────
// Annuaire public de toutes les fiches Codex : id, titre, catégorie, résumé
// court (200 chars de texte brut), tags, date de mise à jour, URLs.
// Plus léger que llms-full.txt — idéal pour les outils qui veulent indexer
// sans télécharger tout le contenu. Accessible sans auth (voir _AUTH_PUBLIC).
function _stripMd(text) {
  return (text || "")
    .replace(/^#+\s+/gm, "").replace(/\*\*?|__?/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\n+/g, " ").trim();
}
const _IDX_CAT_EN = {
  position: "Positions", lieux: "Places", partenaires: "Partners",
  jeu_de_role: "Scenarios", tenues: "Outfits", objets: "Objects",
  pratique: "Practices", fantasmes: "Fantasies", biologie: "Biology",
};
app.get("/api/wiki/index.json", (req, res) => {
  try {
    const siteUrl = (req.secure ? "https" : "http") + "://" + req.get("host");
    const WIKI_CATS = buildWikiRouter.CATEGORIES || [];
    const catMap = {};
    WIKI_CATS.forEach((c) => { catMap[c.key] = c.label; });

    const pages = listWikiPages().map((p) => ({
      id:           p.id,
      title:        p.title,
      category:     p.category,
      category_fr:  catMap[p.category] || p.category,
      category_en:  _IDX_CAT_EN[p.category] || p.category,
      summary:      _stripMd(p.content).slice(0, 200),
      tags:         p.tags,
      updated:      p.updatedAt ? p.updatedAt.slice(0, 10) : (p.createdAt ? p.createdAt.slice(0, 10) : null),
      url:          `${siteUrl}/wiki/${p.slug || p.id}`,
      markdown_url: `${siteUrl}/wiki/${p.slug || p.id}.md`,
      same_as:      (p.meta && p.meta.wikipedia_url) || null,
    }));

    res.set("Content-Type", "application/json; charset=utf-8");
    res.set("Cache-Control", "public, max-age=3600");
    res.json(pages);
  } catch (e) {
    res.status(500).json({ error: "Internal error" });
  }
});

// ── Sitemap XML dynamique (pages Codex publiques) ────────────────────────────
// Accessible sans authentification (voir _AUTH_PUBLIC). Liste les articles
// individuels ET les pages de catégories pour faciliter la découverte par
// les crawlers IA. Mis en cache 1h côté client/proxy.
app.get("/sitemap.xml", (req, res) => {
  const siteUrl = (req.secure ? "https" : "http") + "://" + req.get("host");
  try {
    const pages = listWikiPages().filter((p) => p.stage === "published");
    const WIKI_CATS = buildWikiRouter.CATEGORIES || [];

    // Pages de catégories (1 URL par catégorie)
    const catUrls = WIKI_CATS.map((c) =>
      "  <url>\n" +
      `    <loc>${siteUrl}/wiki/categorie/${c.key}</loc>\n` +
      "    <changefreq>weekly</changefreq>\n" +
      "    <priority>0.7</priority>\n" +
      "  </url>"
    );

    // Articles individuels — uniquement les pages publiées
    const pageUrls = pages.map((p) => {
      const lastmod = p.updatedAt ? p.updatedAt.slice(0, 10) : (p.createdAt ? p.createdAt.slice(0, 10) : "");
      return (
        "  <url>\n" +
        `    <loc>${siteUrl}/wiki/${p.slug || p.id}</loc>\n` +
        (lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : "") +
        "    <changefreq>weekly</changefreq>\n" +
        "    <priority>0.9</priority>\n" +
        "  </url>"
      );
    });

    const allUrls = [
      // Index du Codex
      `  <url>\n    <loc>${siteUrl}/wiki</loc>\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>`,
      ...catUrls,
      ...pageUrls,
    ].join("\n");

    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      allUrls + "\n</urlset>";
    res.set("Content-Type", "application/xml; charset=utf-8");
    res.set("Cache-Control", "public, max-age=3600");
    res.send(xml);
  } catch (e) {
    res.status(500).end();
  }
});

// ── llms-full.txt — contenu complet du Codex en markdown ─────────────────────
// Version longue de llms.txt : chaque article du Codex en markdown brut.
// Destinée aux modèles de langage capables d'ingérer de grands contextes.
// Accessible sans authentification (voir _AUTH_PUBLIC).
const _LLMS_CAT_EN = {
  position: "Positions", lieux: "Places", partenaires: "Partners",
  jeu_de_role: "Scenarios", tenues: "Outfits", objets: "Objects",
  pratique: "Practices", fantasmes: "Fantasies", biologie: "Biology",
};
app.get("/llms-full.txt", (req, res) => {
  const siteUrl = (req.secure ? "https" : "http") + "://" + req.get("host");
  try {
    const pages = listWikiPages();
    const WIKI_CATS = buildWikiRouter.CATEGORIES || [];
    const catMap = {};
    WIKI_CATS.forEach((c) => { catMap[c.key] = c.label; });

    const header = [
      "# Confidence — Codex (full content / contenu complet)",
      "",
      `> Index: ${siteUrl}/llms.txt`,
      `> Date: ${new Date().toISOString().slice(0, 10)}`,
      `> Articles: ${pages.length}`,
      "",
      "---",
      "",
    ].join("\n");

    const body = pages.map((p) => {
      const catFr = catMap[p.category] || p.category;
      const catEn = _LLMS_CAT_EN[p.category] || p.category;
      const tagLine = p.tags.length ? `Tags: ${p.tags.join(", ")}` : "";
      return [
        `## ${p.title}`,
        "",
        `- URL: ${siteUrl}/wiki/${p.slug || p.id}`,
        `- Markdown: ${siteUrl}/wiki/${p.slug || p.id}.md`,
        `- Catégorie / Category: ${catFr} / ${catEn}`,
        tagLine || null,
        p.updatedAt ? `- Mise à jour / Updated: ${p.updatedAt.slice(0, 10)}` : null,
        "",
        p.content || "",
        "",
        "---",
        "",
      ].filter((l) => l !== null).join("\n");
    }).join("\n");

    res.type("text/plain; charset=utf-8");
    res.set("Cache-Control", "public, max-age=3600");
    res.send(header + body);
  } catch (e) {
    res.status(500).end();
  }
});

// Nettoyage nocturne des messages > 3 mois (toutes les 24h)
setInterval(() => { try { cleanupOldMessages(); } catch (_) {} }, 24 * 60 * 60 * 1000);

// Publication automatique des articles codex programmés (toutes les minutes)
setInterval(() => {
  try {
    const published = publishScheduledPages();
    if (published.length) {
      buildWikiRouter.invalidateWikiCache();
      const titles = published.map(p => p.title).join(', ');
      createAdminNotif('auto_publish', `${published.length} article(s) publié(s) automatiquement : ${titles}`);
    }
  } catch (_) {}
}, 60 * 1000);

// Récap mail quotidien (messages/coffres non vus depuis 24h, voir src/recap.js)
setInterval(() => { sendRecapEmails().catch(() => {}); }, 24 * 60 * 60 * 1000);

// Alerte mail message admin non lu depuis 1h (hors nuit, voir
// src/adminMsgAlert.js) — vérifié toutes les 15 min pour rester réactif par
// rapport au seuil d'1h, et lancé une première fois au démarrage.
sendAdminMessageAlerts().catch(() => {});
setInterval(() => { sendAdminMessageAlerts().catch(() => {}); }, 15 * 60 * 1000);

// ── Surveillance sécurité automatique ────────────────────────────────────────
// Toutes les 5 min : détecte les patterns suspects dans les logs (burst 404,
// hits honeypot, tentatives login) et envoie un mail d'alerte si seuil dépassé.
// Anti-spam : 1 alerte max toutes les 6h (cooldown en mémoire).
let _lastSecurityAlertAt = 0;
const _SECURITY_ALERT_COOLDOWN = 1 * 60 * 60 * 1000;
function _runSecurityWatch() {
  try {
    const dest = process.env.ADMIN_ALERT_EMAIL || process.env.SMTP_FROM;
    if (!dest) return;
    const now = Date.now();
    if (now - _lastSecurityAlertAt < _SECURITY_ALERT_COOLDOWN) return;
    const lines = [];

    // 1. IPs avec beaucoup de 404 sur les 10 dernières minutes
    try {
      const rows = db.prepare(
        `SELECT ip, COUNT(*) AS n FROM ip_logs
         WHERE status_code = 404 AND created_at >= datetime('now','-10 minutes')
         GROUP BY ip HAVING n >= 30 ORDER BY n DESC LIMIT 5`
      ).all();
      if (rows.length) {
        lines.push('404 suspects (10 min) :');
        rows.forEach(r => lines.push(`  ${r.ip} — ${r.n} requêtes`));
      }
    } catch (_) {}

    // 2. Pics de honeypot (blocs temporaires récents, reason = honeypot:*)
    try {
      const rows = db.prepare(
        `SELECT ip, reason FROM ip_blacklist
         WHERE reason LIKE 'honeypot:%' AND expires_at > datetime('now') AND expires_at <= datetime('now','+1 hour')
         ORDER BY expires_at DESC LIMIT 10`
      ).all();
      if (rows.length) {
        lines.push(`Honeypot : ${rows.length} IP(s) bloquée(s) dans la dernière heure`);
        rows.slice(0, 5).forEach(r => lines.push(`  ${r.ip} (${r.reason})`));
      }
    } catch (_) {}

    // 3. Comptes ciblés par brute-force (>= 5 échecs récents)
    try {
      const rows = db.prepare(
        `SELECT username, count FROM login_failures
         WHERE last_at >= datetime('now','-10 minutes') AND count >= 5
         ORDER BY count DESC LIMIT 5`
      ).all();
      if (rows.length) {
        lines.push('Brute-force login (10 min) :');
        rows.forEach(r => lines.push(`  ${r.username} — ${r.count} échecs`));
      }
    } catch (_) {}

    if (!lines.length) return;
    _lastSecurityAlertAt = now;
    sendMail({
      to: dest,
      subject: '[Confidences] Alerte sécurité — activité suspecte',
      text: ['Activité suspecte détectée :', '', ...lines, '', `Heure : ${new Date().toISOString()}`].join('\n'),
    }).catch(() => {});
  } catch (_) {}
}
setInterval(_runSecurityWatch, 5 * 60 * 1000).unref();

// Lien de désinscription du récap mail — pas de login requis (cliqué depuis
// un mail, potentiellement sur un autre appareil) : le token identifie le
// compte à lui seul. Réversible depuis /favoris/parametres.
app.get("/notifications/desinscription", (req, res) => {
  const token = String(req.query.token || "");
  const user = token ? getUserByRecapUnsubToken(token) : null;
  if (user) updateUserSettings(user.id, { notifyRecapEmail: false });
  res.render("notifications-desinscription", { config, ok: !!user });
});

// ── Gestionnaire d'erreur global ─────────────────────────────────────────────
// Attrape toute exception non gérée dans les routes. Pour les routes /lootbox/*,
// garantit toujours une réponse JSON {ok:false} afin que le client ne reste pas bloqué.
app.use(function (err, req, res, next) {
  console.error('[error]', req.method, req.path, err && err.message || err);
  if (res.headersSent) return;
  if (req.path.startsWith('/lootbox') || req.path.startsWith('/jeux/boutique')) {
    return res.status(500).json({ ok: false, error: 'internal' });
  }
  res.status(500).send('Erreur interne');
});

if (usingHttps) {
  https
    .createServer(
      {
        cert: fs.readFileSync(certPath),
        key: fs.readFileSync(keyPath),
      },
      app
    )
    .listen(port, () => {
      console.log(`lequizz listening on port ${port} (HTTPS)`);
    });
} else {
  app.listen(port, () => {
    console.log(`lequizz listening on port ${port} (HTTP)`);
  });
}
