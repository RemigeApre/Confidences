const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const Database = require("better-sqlite3");
const { hashPassword } = require("./passwords");

const dataDir = path.join(__dirname, "..", "data");
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, "quizz.db"));
db.pragma("journal_mode = WAL");
db.pragma("cache_size = -32000");   // 32 Mo de cache pages SQLite
db.pragma("mmap_size = 134217728"); // 128 Mo mmap (lecture zero-copy)
db.pragma("synchronous = NORMAL");  // Moins de fsync, sûr avec WAL

// Normalise une parodie : Title Case + suppression des accents pour éviter
// les doublons "Evangelion" / "Évangélion" et "reine des neiges" / "Reine Des Neiges".
function normalizeParody(str) {
  if (!str || !str.trim()) return '';
  return str.trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/(?:^|\s)(\S)/g, function(m, c) { return m.replace(c, c.toUpperCase()); });
}

db.exec(`
  CREATE TABLE IF NOT EXISTS submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    answers TEXT NOT NULL,
    scores TEXT NOT NULL
  )
`);
// Multi-profil : chaque soumission appartient a un profil (avant, un seul
// jeu de reponses partage entre tout le monde).
try { db.exec("ALTER TABLE submissions ADD COLUMN user_id INTEGER"); } catch (_) {}

db.exec(`
  CREATE TABLE IF NOT EXISTS attempts (
    token TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    next_section INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL DEFAULT 'site',
    tags TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS wiki_pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'autre',
    content TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    image_path TEXT,
    owned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
`);
// Statut de compte (actif/restreint/bloque — inactif est calculé, jamais stocké)
try { db.exec("ALTER TABLE users ADD COLUMN account_status TEXT NOT NULL DEFAULT 'actif'"); } catch (_) {}
// Dernière activité réelle (login + actions fortes + visites throttlées)
try { db.exec("ALTER TABLE users ADD COLUMN last_active_at TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN last_path TEXT"); } catch (_) {}
// Dernier changement de pseudo/sexe/orientation par le profil lui-même
// (voir /favoris/identite) : limité à une fois par semaine.
try { db.exec("ALTER TABLE users ADD COLUMN identity_changed_at TEXT"); } catch (_) {}
// Récap mail (messages/coffre non vus depuis 24h) — voir sendRecapEmails().
try { db.exec("ALTER TABLE users ADD COLUMN notify_recap_email INTEGER NOT NULL DEFAULT 1"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN recap_unsub_token TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN last_recap_sent_at TEXT"); } catch (_) {}
// Alerte mail si un message envoyé par un admin reste non lu plus d'1h (hors
// nuit) — voir sendAdminMessageAlerts(), src/adminMsgAlert.js. Réutilise le
// même interrupteur que le récap (notify_recap_email) et le même lien de
// désinscription.
try { db.exec("ALTER TABLE users ADD COLUMN last_admin_msg_alert_sent_at TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN contact_admin_id INTEGER"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN is_contact_admin INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
// 2FA TOTP pour l'admin
try { db.exec("ALTER TABLE users ADD COLUMN totp_secret TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0"); } catch (_) {}

// Migrations non destructives
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN meta TEXT NOT NULL DEFAULT '{}'"); } catch (_) {}

// ── Sondages communautaires (codex pages) ──────────────────────────────────
db.exec(`CREATE TABLE IF NOT EXISTS codex_polls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page_id INTEGER NOT NULL,
  user_id INTEGER,
  sex TEXT NOT NULL DEFAULT '',
  age_range TEXT NOT NULL DEFAULT '',
  fantasme INTEGER,
  pratique INTEGER,
  pratique_recoit INTEGER,
  pratique_donne INTEGER,
  ip_hash TEXT NOT NULL DEFAULT '',
  browser_token TEXT NOT NULL DEFAULT '',
  is_anonymous INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
try { db.exec(`CREATE UNIQUE INDEX codex_polls_user ON codex_polls(page_id, user_id) WHERE user_id IS NOT NULL`); } catch (_) {}
try { db.exec(`CREATE INDEX codex_polls_ip ON codex_polls(page_id, ip_hash) WHERE ip_hash != ''`); } catch (_) {}
try { db.exec(`CREATE INDEX codex_polls_token ON codex_polls(page_id, browser_token) WHERE browser_token != ''`); } catch (_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN image_paths TEXT NOT NULL DEFAULT '[]'"); } catch (_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN rating INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN flame INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN interested INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN views INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
db.exec(`CREATE TABLE IF NOT EXISTS public_profiles (
  user_id INTEGER PRIMARY KEY,
  show_sexe INTEGER NOT NULL DEFAULT 0,
  show_wiki_favorites INTEGER NOT NULL DEFAULT 0,
  featured_image_ids TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
)`);
try { db.prepare(`CREATE TABLE IF NOT EXISTS user_wiki_status (
  user_id INTEGER NOT NULL,
  wiki_id INTEGER NOT NULL,
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, wiki_id)
)`).run(); } catch (_) {}
try { db.exec("ALTER TABLE public_profiles ADD COLUMN show_archetype INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE public_profiles ADD COLUMN show_streak INTEGER NOT NULL DEFAULT 1"); } catch (_) {}
try { db.exec("ALTER TABLE public_profiles ADD COLUMN show_coffre INTEGER NOT NULL DEFAULT 1"); } catch (_) {}
try { db.exec("ALTER TABLE public_profiles ADD COLUMN show_wiki_status INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE public_profiles ADD COLUMN show_top_ratings INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE public_profiles ADD COLUMN show_orientation INTEGER NOT NULL DEFAULT 0"); } catch (_) {}

// ── Changelogs ─────────────────────────────────────────────────────────────
db.exec(`CREATE TABLE IF NOT EXISTS changelogs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  title        TEXT NOT NULL DEFAULT '',
  body         TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL DEFAULT (datetime('now')),
  importance   INTEGER NOT NULL DEFAULT 0
)`);
try { db.exec("ALTER TABLE changelogs ADD COLUMN importance INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE changelogs ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'"); } catch (_) {}

// ── Roadmap ────────────────────────────────────────────────────────────────
db.exec(`CREATE TABLE IF NOT EXISTS roadmap (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  importance INTEGER NOT NULL DEFAULT 0,
  tags       TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec(`CREATE TABLE IF NOT EXISTS roadmap_votes (
  user_id    INTEGER NOT NULL,
  roadmap_id INTEGER NOT NULL,
  PRIMARY KEY (user_id, roadmap_id)
)`);

// ── Système d'invitation ───────────────────────────────────────────────────
// invite_tokens : un token permanent par utilisateur (son lien unique).
// invite_uses   : un enregistrement par inscription via un lien d'invitation.
//   status : 'pending' (en attente d'approbation, FR uniquement)
//            'approved' (approuvé par l'inviteur)
//            'refused'  (refusé, compte bloqué)
//            'direct'   (hors France : inscription directe, pas d'approbation)
try { db.prepare(`CREATE TABLE IF NOT EXISTS invite_tokens (
  user_id  INTEGER PRIMARY KEY,
  token    TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`).run(); } catch (_) {}
try { db.prepare(`CREATE TABLE IF NOT EXISTS invite_uses (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  inviter_id INTEGER NOT NULL,
  invitee_id INTEGER NOT NULL UNIQUE,
  country    TEXT NOT NULL DEFAULT '',
  status     TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`).run(); } catch (_) {}
try { db.prepare(`CREATE TABLE IF NOT EXISTS profile_likes (
  user_id   INTEGER NOT NULL,
  target_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, target_id)
)`).run(); } catch (_) {}

try { db.exec("ALTER TABLE wiki_pages ADD COLUMN extra_categories TEXT NOT NULL DEFAULT '[]'"); } catch (_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN featured INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN maturity INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN maturity_set_at TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN parody TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN sub_parody TEXT NOT NULL DEFAULT ''"); } catch (_) {}

try { db.exec("ALTER TABLE wiki_pages ADD COLUMN sfw_image_paths TEXT NOT NULL DEFAULT '[]'"); } catch (_) {}

try { db.exec("ALTER TABLE gallery_images ADD COLUMN safe INTEGER NOT NULL DEFAULT 0"); } catch (_) {}

// ── Migration slug ──────────────────────────────────────────────────────────
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN slug TEXT"); } catch (_) {}

// Slugify helper
function slugify(str) {
  return (str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

// One-time migration: generate slugs for articles that don't have one yet
(function migrateExistingSlugs() {
  const rows = db.prepare("SELECT id, title FROM wiki_pages WHERE slug IS NULL OR slug = ''").all();
  const taken = new Set(
    db.prepare("SELECT slug FROM wiki_pages WHERE slug IS NOT NULL AND slug != ''").all().map(r => r.slug)
  );
  const stmt = db.prepare("UPDATE wiki_pages SET slug = ? WHERE id = ?");
  for (const row of rows) {
    let base = slugify(row.title);
    if (!base) base = 'article-' + row.id;
    let slug = base;
    let n = 2;
    while (taken.has(slug)) { slug = base + '-' + n++; }
    taken.add(slug);
    stmt.run(slug, row.id);
  }
})();

// ── Auteurs Codex (E-E-A-T) ───────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS codex_authors (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    slug        TEXT UNIQUE NOT NULL,
    name        TEXT NOT NULL,
    credentials TEXT NOT NULL DEFAULT '',
    bio         TEXT NOT NULL DEFAULT '',
    avatar_url  TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

// ── Traductions (FR → EN, extensible) ─────────────────────────────────────────
// Le texte source (FR) reste dans les colonnes existantes.
// Seules les versions traduites (EN) sont stockées ici.
db.exec(`
  CREATE TABLE IF NOT EXISTS translations (
    entity     TEXT    NOT NULL,
    entity_id  INTEGER NOT NULL,
    field      TEXT    NOT NULL,
    lang       TEXT    NOT NULL DEFAULT 'en',
    value      TEXT    NOT NULL,
    PRIMARY KEY (entity, entity_id, field, lang)
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS gallery_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
`);
// Migrations non destructives (même approche que wiki_pages) : catégorie,
// réactions, lien vers une page wiki, et plusieurs images par entrée
// (album) au lieu d'une seule image par ligne.
try { db.exec("ALTER TABLE gallery_images ADD COLUMN category TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN rating INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN flame INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN interested INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN wiki_page_id INTEGER"); } catch (_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN image_paths TEXT NOT NULL DEFAULT '[]'"); } catch (_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN author TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN parody TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN sub_parody TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN content_type TEXT NOT NULL DEFAULT 'image'"); } catch(_) {}
// La distinction "bd" dans la Galerie était une tentative abandonnée (le
// vrai suivi BD vit dans bd_books, voir plus bas) : on referme les quelques
// fiches restées marquées "bd" en simples images, idempotent sans garde.
try { db.exec("UPDATE gallery_images SET content_type = 'image' WHERE content_type = 'bd'"); } catch (_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN processed INTEGER NOT NULL DEFAULT 0"); } catch(_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN featured INTEGER NOT NULL DEFAULT 0"); } catch(_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN protagonist_ids TEXT NOT NULL DEFAULT '[]'"); } catch(_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN ai_suspected INTEGER NOT NULL DEFAULT 0"); } catch(_) {}
// Distingue une fiche créée automatiquement à partir d'une image de page
// codex (voir syncPageGalleryImages, routes/wiki.js) d'une fiche liée
// manuellement via l'upload direct dans la Galerie (champ "Page codex" du
// formulaire) : seules les premières sont géré/nettoyées par la synchro —
// on ne doit jamais toucher aux images/tags d'une fiche liée à la main.
try { db.exec("ALTER TABLE gallery_images ADD COLUMN wiki_synced INTEGER NOT NULL DEFAULT 0"); } catch(_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN title_visible INTEGER NOT NULL DEFAULT 0"); } catch(_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN protagonist_evos TEXT NOT NULL DEFAULT '{}'"); } catch(_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN rarity TEXT NOT NULL DEFAULT 'common'"); } catch(_) {}
// Exclue du tirage aléatoire des lootboxes (image "réservée", ex. future
// photo de profil admin) — reste gifiable manuellement par l'admin via
// l'outil "Offrir" (grantGiftLootbox), qui ne consulte jamais ce flag.
try { db.exec("ALTER TABLE gallery_images ADD COLUMN lootbox_excluded INTEGER NOT NULL DEFAULT 0"); } catch(_) {}

db.exec(`
  CREATE TABLE IF NOT EXISTS gallery_links (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    gallery_id INTEGER NOT NULL,
    link_type  TEXT NOT NULL,
    linked_id  TEXT NOT NULL,
    label      TEXT NOT NULL DEFAULT '',
    UNIQUE(gallery_id, link_type, linked_id)
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS bd_books (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    image_paths TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
`);
try { db.exec("ALTER TABLE bd_books ADD COLUMN rating INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE bd_books ADD COLUMN flame INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE bd_books ADD COLUMN interested INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE bd_books ADD COLUMN langue TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE bd_books ADD COLUMN parody TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE bd_books ADD COLUMN sub_parody TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE bd_books ADD COLUMN protagonist_ids TEXT NOT NULL DEFAULT '[]'"); } catch (_) {}
try { db.exec("ALTER TABLE bd_books ADD COLUMN chapters TEXT NOT NULL DEFAULT '[]'"); } catch (_) {}
try { db.exec("ALTER TABLE bd_books ADD COLUMN categories TEXT NOT NULL DEFAULT '[]'"); } catch (_) {}
try { db.exec("ALTER TABLE bd_books ADD COLUMN author TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE bd_books ADD COLUMN cover_path TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE bd_books ADD COLUMN finition INTEGER NOT NULL DEFAULT 0"); } catch (_) {}

db.exec(`
  CREATE TABLE IF NOT EXISTS wiki_page_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    page_id INTEGER NOT NULL,
    linked_page_id INTEGER NOT NULL,
    UNIQUE(page_id, linked_page_id)
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS wiki_wishlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    wiki_page_id INTEGER NOT NULL,
    link_url TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(user_id, link_url)
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS wiki_buy_status (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    wiki_page_id INTEGER NOT NULL,
    link_url TEXT NOT NULL DEFAULT '__unlisted__',
    status TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(user_id, wiki_page_id, link_url)
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS wiki_question_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wiki_page_id INTEGER NOT NULL,
    section_key TEXT NOT NULL,
    question_id TEXT NOT NULL,
    UNIQUE(wiki_page_id, section_key, question_id)
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS wiki_image_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    src TEXT NOT NULL,
    page_id INTEGER NOT NULL,
    UNIQUE(src, page_id)
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )
`);
// Compte "test" : un utilisateur normal en tout point, juste marque a part
// pour le distinguer des vrais profils lors du dev/de la maintenance.
try { db.exec("ALTER TABLE users ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN admin_tag TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN admin_note TEXT NOT NULL DEFAULT ''"); } catch (_) {}

// Champs d'identite du compte (facultatifs, renseignes par l'utilisateur
// et/ou l'admin selon le champ) et journal technique automatique.
try { db.exec("ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN sexe TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN nom TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN birth_year INTEGER"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN updated_at TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN last_login_at TEXT"); } catch (_) {}

// Jetons de réinitialisation de mot de passe ("mot de passe oublié") : à
// usage unique, expirent après 1h. Pas de contrainte UNIQUE sur users.email
// côté SQL (beaucoup de profils ont '' comme email par défaut, une
// UNIQUE casserait dès le deuxième profil sans mail) — l'unicité est
// vérifiée côté applicatif, uniquement quand l'email n'est pas vide.
db.exec(`
  CREATE TABLE IF NOT EXISTS password_resets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )
`);

// Demandes de compte (visiteurs localisés en France — voir src/geo.js) :
// juste un mail à contacter manuellement après vérification de majorité,
// jamais de création de compte automatique. Pas de contrainte UNIQUE sur
// l'email : une personne peut redemander, l'admin verra les doublons.
db.exec(`
  CREATE TABLE IF NOT EXISTS account_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    contacted INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )
`);

// Gouts + reglages d'affichage, propres a chaque profil (section "Goûts" /
// "Paramètres" de /favoris). ultra_mode/irrealiste_mode : "hidden" (masque
// par defaut mais reste affichable via le bouton bascule existant),
// "visible" (toujours affiche), "off" (exclu partout, meme via le bouton).
try { db.exec("ALTER TABLE users ADD COLUMN orientation TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN ultra_mode TEXT NOT NULL DEFAULT 'hidden'"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN irrealiste_mode TEXT NOT NULL DEFAULT 'visible'"); } catch (_) {}
// Consentement explicite (facultatif, décoché par défaut) : le profil
// choisit lui-même de rendre ses notes/favoris visibles à l'admin. N'affecte
// pas l'accès réel (l'admin voit déjà tout) : sert uniquement de pastille
// indicative sur la carte utilisateur et sa fiche (admin-dashboard/admin-user-*).
try { db.exec("ALTER TABLE users ADD COLUMN share_notes_with_admin INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
// Durée de rétention de la page /favoris/historique (voir routes/favorites.js) :
// filtre uniquement ce qui s'affiche sur cette page, ne supprime jamais les
// vues elles-mêmes (utilisées ailleurs par les stats admin).
try { db.exec("ALTER TABLE users ADD COLUMN history_retention TEXT NOT NULL DEFAULT '1mois'"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN hide_invite_cta INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN newsletter INTEGER NOT NULL DEFAULT 1"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN newsletter_token TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN login_streak INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN login_streak_last TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN pity_since_epic INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN pity_since_legendary INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN friend_code INTEGER"); } catch (_) {}

db.exec(`CREATE TABLE IF NOT EXISTS friendships (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user1_id INTEGER NOT NULL,
  user2_id INTEGER NOT NULL,
  requester_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user1_id, user2_id)
)`);

// ── Messagerie E2E ────────────────────────────────────────────────────────
// user_keys : clés RSA-OAEP par utilisateur.
//   public_key         : JWK JSON en clair (partagé à tous pour chiffrer)
//   encrypted_priv_key : clé privée JWK chiffrée via AES-GCM (clé dérivée
//                        côté navigateur par PBKDF2 sur le mot de passe)
//   key_iv             : IV base64 de l'enveloppe AES-GCM
db.exec(`CREATE TABLE IF NOT EXISTS user_keys (
  user_id            INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  public_key         TEXT NOT NULL,
  encrypted_priv_key TEXT NOT NULL,
  key_iv             TEXT NOT NULL
)`);
// Wrapping key (WK) chiffré côté serveur avec la clé maître :
// permet d'injecter le WK en session sans demander le mot de passe.
try { db.exec("ALTER TABLE user_keys ADD COLUMN encrypted_wk TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE user_keys ADD COLUMN wk_iv TEXT"); } catch (_) {}

// conversations : toujours p1_id < p2_id (normalisé).
db.exec(`CREATE TABLE IF NOT EXISTS conversations (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  p1_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p2_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  last_message_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(p1_id, p2_id),
  CHECK(p1_id < p2_id)
)`);
// Épinglé / en sourdine / marqué non lu : par profil (p1 ≠ p2), voir le menu
// "⋮" du fil de discussion (partials/messages.ejs).
try { db.exec("ALTER TABLE conversations ADD COLUMN pinned_p1 INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE conversations ADD COLUMN pinned_p2 INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE conversations ADD COLUMN fav_p1 INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE conversations ADD COLUMN fav_p2 INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE conversations ADD COLUMN muted_p1 INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE conversations ADD COLUMN muted_p2 INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE conversations ADD COLUMN unread_override_p1 INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE conversations ADD COLUMN unread_override_p2 INTEGER NOT NULL DEFAULT 0"); } catch (_) {}

// messages : payload = JSON {iv, ct, kr, ks} tous en base64 (AES-GCM).
//   kr = AES key enveloppée avec la clé publique du destinataire
//   ks = AES key enveloppée avec la clé publique de l'expéditeur
//   content_ref = JSON {type, id, title} en clair (pointeur vers un contenu)
//   del_p1/del_p2 = suppression unilatérale ; hard-delete si les deux à 1
db.exec(`CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  conv_id     INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payload     TEXT NOT NULL,
  content_ref TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  read_at     TEXT,
  del_p1      INTEGER NOT NULL DEFAULT 0,
  del_p2      INTEGER NOT NULL DEFAULT 0
)`);
try { db.exec(`CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conv_id, created_at DESC)`); } catch (_) {}
try { db.exec(`CREATE INDEX IF NOT EXISTS idx_msg_unread ON messages(conv_id, read_at) WHERE read_at IS NULL`); } catch (_) {}
// Réaction emoji sur un message (une seule par message, remplace la
// précédente) — voir setMessageReaction().
try { db.exec("ALTER TABLE messages ADD COLUMN reaction TEXT"); } catch (_) {}

// shared_items : bibliothèque partagée par duo (max 100, FIFO).
//   hidden_p1/hidden_p2 = retiré par ce participant ; hard-delete si les deux
db.exec(`CREATE TABLE IF NOT EXISTS shared_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  conv_id      INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL,
  content_id   INTEGER NOT NULL,
  shared_by    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  hidden_p1    INTEGER NOT NULL DEFAULT 0,
  hidden_p2    INTEGER NOT NULL DEFAULT 0
)`);

// Mode couple (lié par l'admin uniquement, voir /ponhgup) : relation
// symétrique 1↔1, stockée en miroir sur les deux comptes pour qu'un simple
// SELECT suffise à retrouver le/la partenaire de n'importe quel profil, sans
// jointure OR coûteuse. setCouplePartners()/clearCouplePartner() ci-dessous
// garantissent qu'un profil n'a jamais plus d'un·e partenaire à la fois.
try { db.exec("ALTER TABLE users ADD COLUMN partner_id INTEGER"); } catch (_) {}
// Visibilité de "Nos objets" (bouton + étoiles "Possédé" sur le Codex) :
// réservée par défaut à l'admin, activable au cas par cas pour un profil
// depuis sa fiche admin — jamais réglable par le profil lui-même.
try { db.exec("ALTER TABLE users ADD COLUMN can_see_owned INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
// "Ouverture des tags" (ask/wiki/gallery) retire : le clic sur un tag a
// desormais un seul comportement partout (popup unifiee), plus de choix a
// faire. Colonne supprimee si le moteur SQLite le permet (>= 3.35), sinon
// laissee inerte (plus lue nulle part).
try { db.exec("ALTER TABLE users DROP COLUMN tag_nav_pref"); } catch (_) {}
// Personnalisation du profil : couleur de l'avatar (forme géométrique) et
// image de galerie débloquée via lootbox utilisable comme photo de profil.
try { db.exec("ALTER TABLE users ADD COLUMN profile_color TEXT NOT NULL DEFAULT '#6b7280'"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN profile_image_id INTEGER"); } catch (_) {}
// Monnaie virtuelle : gagnée en ouvrant des lootboxes (doublons → pièces)
// ou en revendant des items. Dépensée pour acheter des items en boutique.
try { db.exec("ALTER TABLE users ADD COLUMN coins INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
// Filtres de contenu pour les lootboxes : 0 = exclu, 1 = inclus.
// ultra : 0 par défaut (cohérent avec ultra_mode='hidden'). irrealiste : 1 par défaut.
try { db.exec("ALTER TABLE users ADD COLUMN lootbox_allow_ultra INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN lootbox_allow_irrealiste INTEGER NOT NULL DEFAULT 1"); } catch (_) {}
// Paramètres de recadrage de la photo de profil (pan+zoom dans le cercle)
// JSON : {x:50, y:50, scale:1} — x/y en % (object-position), scale = facteur de zoom
try { db.exec("ALTER TABLE users ADD COLUMN profile_image_crop TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN rating_charm TEXT NOT NULL DEFAULT 'star'"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN arcade_memory_best_level INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN arcade_memory_best_score INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN wordle_current_streak INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN wordle_best_streak INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN wordle_total_played INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN wordle_total_wins INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN memory_card_charm_id INTEGER"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN memory_card_color TEXT NOT NULL DEFAULT 'default'"); } catch (_) {}
try { db.prepare("CREATE TABLE IF NOT EXISTS user_themes (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, theme_key TEXT NOT NULL, obtained_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(user_id, theme_key))").run(); } catch (_) {}
try { db.prepare("ALTER TABLE users ADD COLUMN active_theme TEXT NOT NULL DEFAULT 'default'").run(); } catch (_) {}
db.exec(`CREATE TABLE IF NOT EXISTS user_memory_colors (
  user_id INTEGER NOT NULL,
  color_key TEXT NOT NULL,
  PRIMARY KEY (user_id, color_key)
)`);

// ── Wordle du Codex ──────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS wordle_daily (
    date TEXT PRIMARY KEY,
    word TEXT NOT NULL,
    source_title TEXT NOT NULL DEFAULT '',
    source_id INTEGER
  )
`);
try { db.exec(`ALTER TABLE wordle_daily ADD COLUMN source_id INTEGER`); } catch (_) {}
db.exec(`
  CREATE TABLE IF NOT EXISTS wordle_user_game (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    date TEXT NOT NULL,
    guesses TEXT NOT NULL DEFAULT '[]',
    solved INTEGER NOT NULL DEFAULT 0,
    reward_granted INTEGER NOT NULL DEFAULT 0,
    game_ended INTEGER NOT NULL DEFAULT 0,
    UNIQUE(user_id, date)
  )
`);
try { db.exec(`ALTER TABLE wordle_user_game ADD COLUMN game_ended INTEGER NOT NULL DEFAULT 0`); } catch (_) {}

// ── Lootboxes et récompenses ───────────────────────────────────────────────
// Lootboxes attribuées à un utilisateur (une ligne = une boîte, ouverte ou non).
db.exec(`
  CREATE TABLE IF NOT EXISTS user_lootboxes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    opened INTEGER NOT NULL DEFAULT 0,
    loot_type TEXT NOT NULL DEFAULT 'standard',
    reward_ref_id INTEGER,
    reward_rarity TEXT,
    created_at TEXT NOT NULL,
    opened_at TEXT
  )
`);
try { db.exec("ALTER TABLE user_lootboxes ADD COLUMN loot_type TEXT NOT NULL DEFAULT 'standard'"); } catch (_) {}
// Récompenses débloquées par utilisateur (une ligne = un objet possédé).
// UNIQUE(user_id, item_type, ref_id) : on ne possède pas deux fois le même item.
db.exec(`
  CREATE TABLE IF NOT EXISTS user_unlocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    item_type TEXT NOT NULL DEFAULT 'profile_image',
    ref_id INTEGER NOT NULL,
    rarity TEXT NOT NULL DEFAULT 'common',
    obtained_at TEXT NOT NULL,
    UNIQUE(user_id, item_type, ref_id)
  )
`);

// ── Catalogue des charmes ─────────────────────────────────────────────────
db.exec(`CREATE TABLE IF NOT EXISTS charms (
  id INTEGER PRIMARY KEY,
  key TEXT UNIQUE NOT NULL,
  label TEXT NOT NULL,
  symbol TEXT NOT NULL,
  rarity TEXT NOT NULL DEFAULT 'legendary'
)`);
{
  const _cs = db.prepare("INSERT OR IGNORE INTO charms (id, key, label, symbol, rarity) VALUES (?, ?, ?, ?, 'legendary')");
  _cs.run(1, 'heart',   'Cœur',    '♥');
  _cs.run(2, 'diamond', 'Losange',  '◆');
  _cs.run(4, 'bolt',    'Éclair',   '⚡');
  _cs.run(5, 'flower',  'Fleur',    '✿');
}
// Migration one-shot : ajout de symbol_empty aux charmes
try { db.exec("ALTER TABLE charms ADD COLUMN symbol_empty TEXT NOT NULL DEFAULT ''"); } catch (_) {}
{
  const _cse = db.prepare("UPDATE charms SET symbol_empty = ? WHERE key = ? AND symbol_empty = ''");
  _cse.run('♡', 'heart');
  _cse.run('◇', 'diamond');
  _cse.run('✦', 'bolt');
  _cse.run('✾', 'flower');
}
// ── Ajout étoile (charme commun de base, possédé par tous) ───────────────
db.prepare("INSERT OR IGNORE INTO charms (id, key, label, symbol, symbol_empty, rarity) VALUES (0, 'star', 'Étoile', '★', '☆', 'common')").run();
// bolt empty corrigé
db.prepare("UPDATE charms SET symbol_empty = '✧' WHERE key = 'bolt'").run();
// Suppression des charmes retirés
db.prepare("DELETE FROM charms WHERE key IN ('moon', 'eye', 'rose', 'gem')").run();
// ── Nouveaux charmes ──────────────────────────────────────────────────────
{
  const _csnew = db.prepare("INSERT OR IGNORE INTO charms (id, key, label, symbol, symbol_empty, rarity) VALUES (?, ?, ?, ?, ?, ?)");
  _csnew.run(6,  'sparkle',  'Étincelle',  '✦', '✧', 'epic');
  _csnew.run(7,  'crown',    'Couronne',   '♛', '♕', 'mythic');
  _csnew.run(8,  'clover',   'Trèfle',     '♣', '♧', 'epic');
  _csnew.run(9,  'spade',    'Pique',      '♠', '♤', 'rare');
  _csnew.run(10, 'drop',     'Goutte',     '▼', '▽', 'rare');
  _csnew.run(11, 'sun',      'Soleil',     '☀', '☼', 'legendary');
  _csnew.run(13, 'square',   'Carré',      '■', '□', 'common');
  _csnew.run(14, 'triangle', 'Triangle',   '▲', '△', 'common');
  _csnew.run(15, 'pentagon', 'Pentagone',  '⬟', '⬠', 'rare');
  _csnew.run(16, 'skull',    'Crâne',      '☠', '⊗', 'epic');
}
// Migration : offrir l'étoile à tous les utilisateurs existants
{
  const _starRow = db.prepare("SELECT id FROM charms WHERE key = 'star'").get();
  if (_starRow) {
    const _now = new Date().toISOString();
    const _grantStar = db.prepare("INSERT OR IGNORE INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, 'charm', ?, 'common', ?)");
    for (const u of db.prepare("SELECT id FROM users").all()) _grantStar.run(u.id, _starRow.id, _now);
  }
}
// Migration one-shot : corriger les raretés user_unlocks pour correspondre à gallery_images
{
  db.prepare(`
    UPDATE user_unlocks
    SET rarity = (SELECT rarity FROM gallery_images WHERE id = user_unlocks.ref_id)
    WHERE item_type = 'profile_image'
      AND ref_id IN (SELECT id FROM gallery_images)
      AND rarity != (SELECT rarity FROM gallery_images WHERE id = user_unlocks.ref_id)
  `).run();
}
// Migration one-shot : is_favorite sur user_unlocks
try { db.exec("ALTER TABLE user_unlocks ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
// Migration one-shot : gift_data sur user_lootboxes
try { db.exec("ALTER TABLE user_lootboxes ADD COLUMN gift_data TEXT"); } catch (_) {}
// Migration one-shot : fusion_copies et is_fused sur user_unlocks
try { db.exec("ALTER TABLE user_unlocks ADD COLUMN fusion_copies INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE user_unlocks ADD COLUMN is_fused INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
// Migration one-shot : bandeau vertical profil public
try { db.exec("ALTER TABLE users ADD COLUMN profile_banner_ref_id INTEGER"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN profile_banner_crop TEXT"); } catch (_) {}
// Migration : bandeau boutique actif (profile_banners.id)
try { db.exec("ALTER TABLE users ADD COLUMN active_profile_banner_id INTEGER"); } catch (_) {}
// Migration : images galerie éligibles comme bannière (sélection admin via banner picker)
try { db.exec("ALTER TABLE gallery_images ADD COLUMN is_banner INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN banner_pan_x REAL NOT NULL DEFAULT 0.5"); } catch (_) {}
try { db.exec("ALTER TABLE gallery_images ADD COLUMN banner_pan_y REAL NOT NULL DEFAULT 0.5"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN profile_public INTEGER NOT NULL DEFAULT 1"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN onboarding_done INTEGER NOT NULL DEFAULT 1"); } catch (_) {}
// Popups d'intro par section (Codex/Galerie/BD/Personnages/Quizz) : clés des
// sections déjà vues par ce profil, affichées une seule fois chacune à la
// première visite — voir partials/section-intro.ejs.
try { db.exec("ALTER TABLE users ADD COLUMN section_intros_seen TEXT NOT NULL DEFAULT '[]'"); } catch (_) {}
try { db.exec("ALTER TABLE users ADD COLUMN accueil_blocks TEXT"); } catch (_) {}
// Migrations : cadeau / échange / marché
try { db.exec("ALTER TABLE user_unlocks ADD COLUMN is_listed INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE user_unlocks ADD COLUMN is_new INTEGER NOT NULL DEFAULT 0"); } catch (_) {}

// Migration : pour toi (codex promu par l'admin pour un utilisateur)
db.exec(`CREATE TABLE IF NOT EXISTS user_codex_featured (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  page_id INTEGER NOT NULL,
  added_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, page_id)
)`);

db.exec(`CREATE TABLE IF NOT EXISTS marketplace_listings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seller_id INTEGER NOT NULL,
  unlock_id INTEGER NOT NULL,
  ref_id INTEGER NOT NULL,
  item_type TEXT NOT NULL DEFAULT 'profile_image',
  rarity TEXT NOT NULL,
  price INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sold_at TEXT,
  buyer_id INTEGER
)`);
db.exec(`CREATE TABLE IF NOT EXISTS exchange_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_user_id INTEGER NOT NULL,
  to_user_id INTEGER NOT NULL,
  offer_unlock_id INTEGER NOT NULL,
  want_type TEXT NOT NULL DEFAULT 'coins',
  want_coins INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

// ── Sessions de choix (lootbox à choix) ──────────────────────────────────
db.exec(`CREATE TABLE IF NOT EXISTS lootbox_choice_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  lootbox_id INTEGER NOT NULL,
  options TEXT NOT NULL,
  created_at TEXT NOT NULL,
  picked INTEGER DEFAULT 0
)`);

// Migration one-shot : offrir 5 lootboxes de bienvenue aux comptes existants
// qui n'en ont jamais reçu. La table lootbox vient d'être créée (ou existait
// déjà) ; on vérifie simplement si l'utilisateur a déjà au moins une entrée.
{
  const _WELCOME = 5;
  const _now = new Date().toISOString();
  const _stmt = db.prepare("INSERT INTO user_lootboxes (user_id, opened, created_at) VALUES (?, 0, ?)");
  const _users = db.prepare("SELECT id FROM users").all();
  for (const _u of _users) {
    const _existing = db.prepare("SELECT COUNT(*) as cnt FROM user_lootboxes WHERE user_id = ?").get(_u.id);
    if (_existing.cnt === 0) {
      for (let _i = 0; _i < _WELCOME; _i++) _stmt.run(_u.id, _now);
    }
  }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    item_type TEXT NOT NULL,
    item_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(user_id, item_type, item_id)
  )
`);

// Note (etoiles), J'adore et Ça m'interesse : propres a chaque profil (comme
// les favoris ci-dessus), remplace les anciennes colonnes partagees
// wiki_pages.rating/flame/interested et gallery_images.rating/flame/interested
// qui etaient (par erreur de conception) une seule valeur vue et modifiee par
// tout le monde.
db.exec(`
  CREATE TABLE IF NOT EXISTS content_reactions (
    user_id INTEGER NOT NULL,
    item_type TEXT NOT NULL,
    item_id INTEGER NOT NULL,
    rating INTEGER NOT NULL DEFAULT 0,
    flame INTEGER NOT NULL DEFAULT 0,
    interested INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, item_type, item_id)
  )
`);
// "À lire plus tard" (Codex uniquement pour l'instant, voir /favoris/a-lire-plus-tard) :
// même table que les autres réactions personnelles, par profil.
try { db.exec("ALTER TABLE content_reactions ADD COLUMN read_later INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
// "Masquer" (Codex/Images/BD, voir /favoris/masques) : contenu retiré des
// listings pour ce seul profil, jamais supprimé ni masqué pour les autres.
try { db.exec("ALTER TABLE content_reactions ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
// "Déjà pratiqué" (Codex, voir le carré de 4 boutons sur wiki-detail.ejs) :
// même table que les autres réactions personnelles, par profil.
try { db.exec("ALTER TABLE content_reactions ADD COLUMN practiced INTEGER NOT NULL DEFAULT 0"); } catch (_) {}

// Note/j'adore/masquer BD, individuels PAR PAGE (et non plus pour le livre
// entier, voir reactBdPage ci-dessous) : le livre garde malgré tout un
// agrégat à jour dans content_reactions (item_type='bd') — note = max des
// pages, j'adore = au moins une page — pour que /bd, les listes "notes" et
// "masqués" et l'admin continuent de fonctionner sans changement.
// Clé = chemin de l'image (page_src), jamais l'index de position : un
// réordonnancement ou un retrait de page (formulaire admin, glisser-déposer
// existant) décale les positions et aurait sinon mélangé les notes d'une
// page sur l'autre — le chemin de fichier, lui, ne bouge jamais.
try {
  const bdPageCols = db.prepare("PRAGMA table_info(bd_page_reactions)").all();
  if (bdPageCols.some((c) => c.name === "page_index")) {
    // Ancien schéma (indexé par position) créé plus tôt dans cette même
    // session, jamais exposé à un vrai profil : on repart d'une table vide.
    db.exec("DROP TABLE bd_page_reactions");
  }
} catch (_) {}
db.exec(`
  CREATE TABLE IF NOT EXISTS bd_page_reactions (
    user_id INTEGER NOT NULL,
    book_id INTEGER NOT NULL,
    page_src TEXT NOT NULL,
    rating INTEGER NOT NULL DEFAULT 0,
    flame INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, book_id, page_src)
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS wiki_page_views (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    page_id INTEGER NOT NULL,
    user_id INTEGER,
    created_at TEXT NOT NULL
  )
`);
// Tables de logs "append-only" (une ligne par vue/connexion, jamais purgées) :
// grossissent en continu, donc indexées dès le départ plutôt que d'attendre
// qu'un scan complet devienne perceptible. Utilisées par les JOIN/GROUP BY
// des KPI admin (src/db.js ~ligne 1000+) et par les compteurs par page.
db.exec(`CREATE INDEX IF NOT EXISTS idx_wiki_page_views_page ON wiki_page_views (page_id)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_wiki_page_views_user ON wiki_page_views (user_id)`);

db.exec(`
  CREATE TABLE IF NOT EXISTS gallery_views (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    gallery_id INTEGER NOT NULL,
    user_id INTEGER,
    created_at TEXT NOT NULL
  )
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_gallery_views_gallery ON gallery_views (gallery_id)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_gallery_views_user ON gallery_views (user_id)`);

db.exec(`
  CREATE TABLE IF NOT EXISTS bd_views (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL,
    user_id INTEGER,
    created_at TEXT NOT NULL
  )
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_bd_views_book ON bd_views (book_id)`);

db.exec(`
  CREATE TABLE IF NOT EXISTS connection_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    ip TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_connection_logs_user ON connection_logs (user_id)`);
// Type d'événement : 'login' (déjà toutes les lignes existantes, d'où le
// défaut), 'login_failed', 'password_reset_requested', 'password_changed' —
// même table, même affichage (historique profil), pour éviter de dupliquer
// toute la logique de timeline déjà en place pour les connexions.
try { db.exec("ALTER TABLE connection_logs ADD COLUMN event_type TEXT NOT NULL DEFAULT 'login'"); } catch (_) {}

// ── Cartes Codex — items collectibles liés aux pages wiki ──────────────────
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN card_summary TEXT"); } catch(_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN card_rarity TEXT NOT NULL DEFAULT 'rare'"); } catch(_) {}
// Sources citables (liens, études, références) — pas encore exposé en UI,
// prévu pour future interface admin. Format JSON : [{url, label}]
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN sources TEXT NOT NULL DEFAULT '[]'"); } catch(_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN parent_id INTEGER"); } catch(_) {}
// Fiches parentes multiples (max 3, imposé côté applicatif) — remplace l'usage
// de wiki_pages.parent_id comme source de vérité. La colonne parent_id reste
// synchronisée sur le 1er parent par setWikiParents() pour la rétro-compat
// (ex. arbre parent/enfants de wiki-index.ejs).
db.exec(`
  CREATE TABLE IF NOT EXISTS wiki_page_parents (
    child_id INTEGER NOT NULL,
    parent_id INTEGER NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (child_id, parent_id)
  )
`);
// Reprise idempotente : si une fiche a déjà un parent_id (ancien modèle) et
// n'a encore aucune ligne dans wiki_page_parents, on la crée comme 1er parent.
db.prepare(`
  INSERT OR IGNORE INTO wiki_page_parents (child_id, parent_id, sort_order)
  SELECT id, parent_id, 0 FROM wiki_pages WHERE parent_id IS NOT NULL
`).run();
db.exec(`
  CREATE TABLE IF NOT EXISTS user_cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    wiki_page_id INTEGER NOT NULL,
    rarity TEXT NOT NULL DEFAULT 'rare',
    obtained_at TEXT NOT NULL,
    UNIQUE(user_id, wiki_page_id)
  )
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_user_cards_user ON user_cards (user_id)`);

// ── Migration user_cards : suppression contrainte UNIQUE, ajout variant_id ──
// (SQLite ne supporte pas DROP CONSTRAINT — on recrée la table si besoin)
{
  const _ucSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='user_cards'").get();
  if (_ucSql && _ucSql.sql && !_ucSql.sql.includes('variant_id')) {
    db.exec(`CREATE TABLE user_cards_mig (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      wiki_page_id INTEGER NOT NULL,
      variant_id INTEGER,
      rarity TEXT NOT NULL DEFAULT 'rare',
      obtained_at TEXT NOT NULL
    )`);
    db.exec(`INSERT INTO user_cards_mig (id, user_id, wiki_page_id, rarity, obtained_at)
             SELECT id, user_id, wiki_page_id, rarity, obtained_at FROM user_cards`);
    db.exec(`DROP TABLE user_cards`);
    db.exec(`ALTER TABLE user_cards_mig RENAME TO user_cards`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_user_cards_user ON user_cards (user_id)`);
  }
}

// ── Déclinaisons de cartes (variants d'une même page wiki) ─────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS wiki_card_variants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wiki_page_id INTEGER NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    card_summary TEXT,
    card_rarity TEXT NOT NULL DEFAULT 'rare'
  )
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_wcv_page ON wiki_card_variants (wiki_page_id)`);

// ── Cartes Personnages — items collectibles liés aux protagonistes ───────────
try { db.exec("ALTER TABLE protagonistes ADD COLUMN card_rarity TEXT NOT NULL DEFAULT 'rare'"); } catch(_) {}
db.exec(`
  CREATE TABLE IF NOT EXISTS user_personnage_cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    protagoniste_id INTEGER NOT NULL,
    rarity TEXT NOT NULL DEFAULT 'rare',
    obtained_at TEXT NOT NULL,
    UNIQUE(user_id, protagoniste_id)
  )
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_user_personnage_cards_user ON user_personnage_cards (user_id)`);

// Visites de pages par des visiteurs non connectés
try { db.exec("ALTER TABLE anon_page_visits ADD COLUMN path TEXT NOT NULL DEFAULT ''"); } catch(_) {}
try { db.exec("ALTER TABLE anon_page_visits ADD COLUMN visitor_id TEXT NOT NULL DEFAULT ''"); } catch(_) {}
try { db.exec("ALTER TABLE anon_page_visits ADD COLUMN visitor_type TEXT NOT NULL DEFAULT 'unknown'"); } catch(_) {}
db.exec(`
  CREATE TABLE IF NOT EXISTS anon_page_visits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    user_agent TEXT DEFAULT '',
    visitor_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_anon_visits_path ON anon_page_visits (path)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_anon_visits_date ON anon_page_visits (created_at)`);
// Correctif rétroactif : des User-Agent contenant du HTML (ex. "<span...",
// jamais envoyés par un vrai navigateur) avaient été classés "human" avant
// que classifyUA() ne les détecte — on les repasse en bot une bonne fois.
try {
  db.exec(`UPDATE anon_page_visits SET visitor_type = 'bot_unknown'
           WHERE visitor_type = 'human' AND (user_agent LIKE '%<%' OR user_agent LIKE '%&lt;%')`);
} catch (_) {}

// Pings de présence discrets (voir recordActivityPing) : contrairement à
// connection_logs (uniquement à la saisie du mot de passe), permet de savoir
// quand un profil est simplement en train de naviguer sur le site.
db.exec(`
  CREATE TABLE IF NOT EXISTS activity_pings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_activity_pings_user ON activity_pings (user_id, id)`);

db.exec(`
  CREATE TABLE IF NOT EXISTS wiki_page_user_notes (
    page_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (page_id, user_id)
  )
`);

// Métadonnées des tags : type (normal/ultra/irrealiste/fantaisie),
// catégorie (objet/femme/homme/rapport/lieu/relation/autre) et
// possibilité de créer des tags "standalone" sans aucun contenu associé.
db.exec(`
  CREATE TABLE IF NOT EXISTS tag_meta (
    tag         TEXT PRIMARY KEY,
    type        TEXT NOT NULL DEFAULT 'normal',
    category    TEXT NOT NULL DEFAULT 'autre',
    parent      TEXT NOT NULL DEFAULT '',
    subcategory TEXT NOT NULL DEFAULT ''
  )
`);
// Migration : ajouter la colonne category si elle n'existe pas encore
try { db.exec("ALTER TABLE tag_meta ADD COLUMN category TEXT NOT NULL DEFAULT 'autre'"); } catch (_) {}
try { db.exec("ALTER TABLE tag_meta ADD COLUMN parent TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE tag_meta ADD COLUMN subcategory TEXT NOT NULL DEFAULT ''"); } catch (_) {}

// Catégories de tags (gérables depuis /tags)
db.exec(`
  CREATE TABLE IF NOT EXISTS tag_categories (
    key        TEXT PRIMARY KEY,
    label      TEXT NOT NULL,
    has_subcats INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0
  )
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS tag_subcategories (
    key          TEXT NOT NULL,
    category_key TEXT NOT NULL,
    label        TEXT NOT NULL,
    sort_order   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (key, category_key)
  )
`);
// Migration : ancienne table sans category_key → nouvelle table par catégorie
(function migrateSubcategoriesToPerCategory() {
  try {
    const cols = db.prepare("PRAGMA table_info(tag_subcategories)").all();
    if (cols.some(c => c.name === 'category_key')) return; // Déjà migré
    const existing = db.prepare("SELECT key, label, sort_order FROM tag_subcategories").all();
    db.exec("ALTER TABLE tag_subcategories RENAME TO tag_subcategories_old");
    db.exec(`CREATE TABLE tag_subcategories (
      key TEXT NOT NULL, category_key TEXT NOT NULL, label TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (key, category_key)
    )`);
    const catsWithSub = db.prepare("SELECT key FROM tag_categories WHERE has_subcats=1").all();
    const ins = db.prepare("INSERT OR IGNORE INTO tag_subcategories (key, category_key, label, sort_order) VALUES (?,?,?,?)");
    for (const cat of catsWithSub) {
      for (const sub of existing) { ins.run(sub.key, cat.key, sub.label, sub.sort_order); }
    }
    db.exec("DROP TABLE IF EXISTS tag_subcategories_old");
  } catch (e) { /* ignore si déjà fait */ }
})();
// Seed des catégories et sous-catégories par défaut
(function seedTagCategories() {
  const cats = db.prepare("SELECT COUNT(*) as n FROM tag_categories").get();
  if (cats.n === 0) {
    const ins = db.prepare("INSERT OR IGNORE INTO tag_categories (key, label, has_subcats, sort_order) VALUES (?,?,?,?)");
    [
      ['femme',       'Femme',        1, 0],
      ['homme',       'Homme',        1, 1],
      ['vetement',    'Vêtement',     0, 2],
      ['rapport',     'Position',     0, 3],
      ['pointdevue',  'Point de vue', 0, 4],
      ['lieu',        'Lieu',         0, 5],
      ['esthetique',  'Esthétique',   0, 6],
      ['relation',    'Relation',     0, 7],
      ['objet',       'Objet',        0, 8],
      ['autre',       'Autre',        0, 9],
    ].forEach(r => ins.run(...r));
  }
  const subs = db.prepare("SELECT COUNT(*) as n FROM tag_subcategories").get();
  if (subs.n === 0) {
    const ins2 = db.prepare("INSERT OR IGNORE INTO tag_subcategories (key, category_key, label, sort_order) VALUES (?,?,?,?)");
    const catKeys = ['femme', 'homme'];
    const defaults = [
      ['physique',    'Physique',                  0],
      ['ethnie',      'Ethnie',                    1],
      ['fantastique', 'Fantastique et impossible', 2],
    ];
    for (const ck of catKeys) {
      for (const [key, label, ord] of defaults) { ins2.run(key, ck, label, ord); }
    }
  }
})();

// Migration one-time : "Rapport" devient "Position" (même clé en base,
// seul le libellé affiché change — aucun tag déjà classé ne bouge).
try { db.prepare("UPDATE tag_categories SET label='Position' WHERE key='rapport' AND label='Rapport'").run(); } catch (_) {}

// Migration one-time : la sous-catégorie "Vêtements" (dupliquée jusqu'ici
// sous Femme et sous Homme) devient sa propre catégorie top-level
// "Vêtement" — les tags déjà classés comme vêtements (peu importe le
// genre associé) sont migrés vers cette nouvelle catégorie, rien n'est
// perdu. Idempotent : sans effet si déjà fait.
try {
  const vCatCount = db.prepare("SELECT MAX(sort_order) as m FROM tag_categories").get().m || 0;
  db.prepare("INSERT OR IGNORE INTO tag_categories (key, label, has_subcats, sort_order) VALUES ('vetement','Vêtement',0,?)").run(vCatCount + 1);
  db.prepare("UPDATE tag_meta SET category='vetement', subcategory='' WHERE subcategory='vetements'").run();
  db.prepare("DELETE FROM tag_subcategories WHERE key='vetements'").run();
} catch (_) {}

// Migration one-time : ajoute "Point de vue" et "Esthétique" si absentes
// (bases déjà seedées avant leur ajout) — idempotent.
try {
  const n = db.prepare("SELECT MAX(sort_order) as m FROM tag_categories").get().m || 0;
  db.prepare("INSERT OR IGNORE INTO tag_categories (key, label, has_subcats, sort_order) VALUES ('pointdevue','Point de vue',0,?)").run(n + 1);
  db.prepare("INSERT OR IGNORE INTO tag_categories (key, label, has_subcats, sort_order) VALUES ('esthetique','Esthétique',0,?)").run(n + 2);
} catch (_) {}

// Migration one-time : remet les catégories par défaut dans l'ordre voulu
// (Femme, Homme, Vêtement, Position, Point de vue, Lieu, Esthétique,
// Relation, Objet, Autre) — sur une base déjà seedée avant l'ajout de l'une
// d'elles, elle se serait retrouvée après "Autre" (sort_order = ancien
// max + 1). Les catégories personnalisées créées par l'admin ne sont pas
// touchées.
try {
  const ordre = { femme: 0, homme: 1, vetement: 2, rapport: 3, pointdevue: 4, lieu: 5, esthetique: 6, relation: 7, objet: 8, autre: 9 };
  const stmt = db.prepare("UPDATE tag_categories SET sort_order=? WHERE key=?");
  for (const [key, ord] of Object.entries(ordre)) stmt.run(ord, key);
} catch (_) {}

// Blacklist personnelle de tags (bouton "Masquer le tag" de la popup tag,
// gérée depuis /tags/masques) : tout contenu portant un de ces tags reste
// masqué partout pour ce profil, jusqu'à retrait explicite.
db.exec(`
  CREATE TABLE IF NOT EXISTS tag_blacklist (
    user_id INTEGER NOT NULL,
    tag TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, tag)
  )
`);

// Migration one-time : normalise les parodies existantes (casse + accents)
try {
  [
    ['wiki_pages', 'parody'], ['gallery_images', 'parody'], ['bd_books', 'parody'],
    ['nouvelles', 'parody'], ['protagonistes', 'parody'],
  ].forEach(function(pair) {
    var t = pair[0], col = pair[1];
    db.prepare('SELECT id, ' + col + ' FROM ' + t + ' WHERE ' + col + " != ''").all().forEach(function(r) {
      var norm = normalizeParody(r[col]);
      if (norm !== r[col]) db.prepare('UPDATE ' + t + ' SET ' + col + ' = ? WHERE id = ?').run(norm, r.id);
    });
  });
} catch (_) {}

function listBlacklistedTags(userId) {
  return db.prepare(
    "SELECT tag, created_at FROM tag_blacklist WHERE user_id = ? ORDER BY created_at DESC"
  ).all(userId).map(function(r) { return { tag: r.tag, createdAt: r.created_at }; });
}

function addBlacklistedTag(userId, tag) {
  var t = normalizeTagStr(tag);
  if (!t) return;
  db.prepare(
    "INSERT OR IGNORE INTO tag_blacklist (user_id, tag, created_at) VALUES (?, ?, ?)"
  ).run(userId, t, new Date().toISOString());
}

function removeBlacklistedTag(userId, tag) {
  var t = normalizeTagStr(tag);
  db.prepare("DELETE FROM tag_blacklist WHERE user_id = ? AND tag = ?").run(userId, t);
}

// Profils de recherche personnels (voir bouton "Enregistrer le filtre" dans
// les volets Codex/Galerie) : une combinaison de filtres nommée par le
// profil qui l'a créée, strictement privée — même logique de portée que
// tag_blacklist ci-dessus. "state" est un blob JSON opaque pour le serveur
// (whatever public/wiki.js ou public/gallery.js y a mis), jamais interprété
// côté serveur, juste stocké/restitué tel quel.
db.exec(`
  CREATE TABLE IF NOT EXISTS filter_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    section TEXT NOT NULL,
    name TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL
  )
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_filter_profiles_user ON filter_profiles (user_id, section)`);

function listFilterProfiles(userId, section) {
  return db.prepare(
    "SELECT id, name, state FROM filter_profiles WHERE user_id = ? AND section = ? ORDER BY created_at ASC"
  ).all(userId, section).map(function(r) {
    let state = {};
    try { state = JSON.parse(r.state || "{}"); } catch (_) {}
    return { id: r.id, name: r.name, state: state };
  });
}

function createFilterProfile(userId, section, name, state) {
  const info = db.prepare(
    "INSERT INTO filter_profiles (user_id, section, name, state, created_at) VALUES (?, ?, ?, ?, ?)"
  ).run(userId, section, name, JSON.stringify(state || {}), new Date().toISOString());
  return info.lastInsertRowid;
}

function deleteFilterProfile(userId, id) {
  db.prepare("DELETE FROM filter_profiles WHERE user_id = ? AND id = ?").run(userId, id);
}

function rowToUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    isAdmin: !!row.is_admin,
    isTest: !!row.is_test,
    email: row.email || "",
    nom: row.nom || "",
    sexe: row.sexe || "",
    birthYear: row.birth_year || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at || null,
    lastLoginAt: row.last_login_at || null,
    orientation: row.orientation || "",
    ultraMode: row.ultra_mode || "hidden",
    irrealisteMode: row.irrealiste_mode || "visible",
    shareNotesWithAdmin: !!row.share_notes_with_admin,
    historyRetention: row.history_retention || "1mois",
    partnerId: row.partner_id || null,
    canSeeOwned: !!row.can_see_owned,
    profileColor: row.profile_color || '#6b7280',
    profileImageId: row.profile_image_id || null,
    coins: row.coins || 0,
    lootboxAllowUltra: row.lootbox_allow_ultra == null ? 0 : !!row.lootbox_allow_ultra,
    lootboxAllowIrrealiste: row.lootbox_allow_irrealiste == null ? 1 : !!row.lootbox_allow_irrealiste,
    profileImageCrop: (() => { try { return JSON.parse(row.profile_image_crop || 'null'); } catch(_) { return null; } })(),
    ratingCharm: row.rating_charm || 'star',
    arcadeMemoryBestLevel: row.arcade_memory_best_level || 0,
    arcadeMemoryBestScore: row.arcade_memory_best_score || 0,
    wordleCurrentStreak: row.wordle_current_streak || 0,
    wordleBestStreak: row.wordle_best_streak || 0,
    wordleTotalPlayed: row.wordle_total_played || 0,
    wordleTotalWins: row.wordle_total_wins || 0,
    memoryCardCharmId: row.memory_card_charm_id || null,
    memoryCardColor: row.memory_card_color || 'default',
    activeTheme: row.active_theme || 'default',
    accountStatus: row.account_status || 'actif',
    lastActiveAt: row.last_active_at || null,
    lastPath: row.last_path || null,
    identityChangedAt: row.identity_changed_at || null,
    contactAdminId: row.contact_admin_id || null,
    isContactAdmin: !!row.is_contact_admin,
    notifyRecapEmail: row.notify_recap_email == null ? true : !!row.notify_recap_email,
    hideInviteCta: !!row.hide_invite_cta,
    friendCode: row.friend_code || null,
    newsletter: row.newsletter !== 0,
    newsletterToken: row.newsletter_token || null,
    profileBannerRefId: row.profile_banner_ref_id || null,
    profileBannerCrop: (() => { try { return JSON.parse(row.profile_banner_crop || 'null'); } catch(_) { return null; } })(),
    activeProfileBannerId: row.active_profile_banner_id || null,
    profilePublic: row.profile_public !== 0,
    onboardingDone: row.onboarding_done !== 0,
    sectionIntrosSeen: (() => { try { return JSON.parse(row.section_intros_seen || '[]'); } catch(_) { return []; } })(),
    adminTag: row.admin_tag || null,
    adminNote: row.admin_note || '',
  };
}

// Lie deux profils en couple (relation stockée en miroir, voir la colonne
// ── Demandes de mise en couple (user-initiated) ──────────────────────────────
// Table des demandes en attente. Une fois acceptée, on appelle setCouplePartners
// et on supprime la demande. Refusée → on supprime aussi.
db.exec(`
  CREATE TABLE IF NOT EXISTS couple_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id INTEGER NOT NULL REFERENCES users(id),
    to_id   INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(from_id, to_id)
  )
`);

function sendCoupleRequest(fromId, toId) {
  // Bloque si l'un des deux est déjà en couple
  const fromUser = db.prepare("SELECT partner_id FROM users WHERE id = ?").get(fromId);
  const toUser   = db.prepare("SELECT partner_id FROM users WHERE id = ?").get(toId);
  if (fromUser && fromUser.partner_id) return { error: 'already_in_couple' };
  if (toUser   && toUser.partner_id)   return { error: 'target_in_couple' };
  // Bloque si demande déjà envoyée dans un sens
  const existing = db.prepare("SELECT id FROM couple_requests WHERE (from_id=? AND to_id=?) OR (from_id=? AND to_id=?)").get(fromId, toId, toId, fromId);
  if (existing) return { error: 'already_requested' };
  db.prepare("INSERT INTO couple_requests (from_id, to_id) VALUES (?, ?)").run(fromId, toId);
  return { ok: true };
}

function acceptCoupleRequest(fromId, toId) {
  // fromId = celui qui avait envoyé, toId = celui qui accepte
  const req = db.prepare("SELECT id FROM couple_requests WHERE from_id=? AND to_id=?").get(fromId, toId);
  if (!req) return false;
  db.prepare("DELETE FROM couple_requests WHERE id=?").run(req.id);
  setCouplePartners(fromId, toId);
  return true;
}

function refuseCoupleRequest(fromId, toId) {
  db.prepare("DELETE FROM couple_requests WHERE from_id=? AND to_id=?").run(fromId, toId);
}

function cancelCoupleRequest(fromId, toId) {
  db.prepare("DELETE FROM couple_requests WHERE from_id=? AND to_id=?").run(fromId, toId);
}

function getPendingCoupleRequestReceived(userId) {
  return db.prepare(`
    SELECT cr.id, cr.from_id, cr.created_at,
           u.display_name, u.friend_code, u.profile_color, u.profile_image_id
    FROM couple_requests cr
    JOIN users u ON u.id = cr.from_id
    WHERE cr.to_id = ?
    ORDER BY cr.created_at DESC
  `).all(userId);
}

function getPendingCoupleRequestSent(userId) {
  return db.prepare(`
    SELECT cr.id, cr.to_id, cr.created_at,
           u.display_name, u.friend_code, u.profile_color, u.profile_image_id
    FROM couple_requests cr
    JOIN users u ON u.id = cr.to_id
    WHERE cr.from_id = ?
    ORDER BY cr.created_at DESC
  `).all(userId);
}

// partner_id ci-dessus). Casse d'abord toute liaison existante des deux
// côtés : un profil n'a jamais plus d'un·e partenaire à la fois.
function setCouplePartners(userIdA, userIdB) {
  clearCouplePartner(userIdA);
  clearCouplePartner(userIdB);
  db.prepare("UPDATE users SET partner_id = ? WHERE id = ?").run(userIdB, userIdA);
  db.prepare("UPDATE users SET partner_id = ? WHERE id = ?").run(userIdA, userIdB);
}

function clearCouplePartner(userId) {
  const row = db.prepare("SELECT partner_id FROM users WHERE id = ?").get(userId);
  if (row && row.partner_id) db.prepare("UPDATE users SET partner_id = NULL WHERE id = ?").run(row.partner_id);
  db.prepare("UPDATE users SET partner_id = NULL WHERE id = ?").run(userId);
}

const WELCOME_LOOTBOXES = 5;

function createUser({ username, displayName, passwordHash, isAdmin, isTest }) {
  const info = db
    .prepare(
      "INSERT INTO users (username, display_name, password_hash, is_admin, is_test, created_at, onboarding_done) VALUES (?, ?, ?, ?, ?, ?, 0)"
    )
    .run(username, displayName, passwordHash, isAdmin ? 1 : 0, isTest ? 1 : 0, new Date().toISOString());
  const userId = info.lastInsertRowid;
  // Cadeau de bienvenue
  grantLootbox(userId, WELCOME_LOOTBOXES);
  // Generate unique 4-digit friend code
  let fc = null;
  for (let i = 0; i < 50; i++) {
    const c = Math.floor(Math.random() * 9000) + 1000;
    if (!db.prepare("SELECT id FROM users WHERE friend_code = ?").get(c)) { fc = c; break; }
  }
  if (fc === null) fc = 10000 + userId;
  db.prepare("UPDATE users SET friend_code = ? WHERE id = ?").run(fc, userId);
  return userId;
}

// Modifie un profil existant cote admin (identite, role, sexe). Le pseudo et
// le sexe sont aussi modifiables par l'utilisateur lui-meme, voir
// updateOwnProfile. Le mot de passe se change a part via updateUserPassword.
function updateUser(id, { username, displayName, isAdmin, isTest, sexe, canSeeOwned }) {
  const current = canSeeOwned === undefined ? getUserById(id) : null;
  const cso = canSeeOwned !== undefined ? (canSeeOwned ? 1 : 0) : (current && current.canSeeOwned ? 1 : 0);
  db.prepare(
    "UPDATE users SET username = ?, display_name = ?, is_admin = ?, is_test = ?, sexe = ?, can_see_owned = ?, updated_at = ? WHERE id = ?"
  ).run(username, displayName, isAdmin ? 1 : 0, isTest ? 1 : 0, sexe || "", cso, new Date().toISOString(), id);
}

// Modifie les champs que l'utilisateur peut changer lui-meme sur son propre
// compte : pseudo, email, sexe, annee de naissance (pas le role, pas
// l'identifiant de connexion — reserves a l'admin).
function updateOwnProfile(id, { displayName, email, sexe, birthYear, nom }) {
  db.prepare(
    "UPDATE users SET display_name = ?, email = ?, sexe = ?, birth_year = ?, nom = ?, updated_at = ? WHERE id = ?"
  ).run(displayName, email || "", sexe || "", birthYear || null, String(nom || "").slice(0, 100).trim(), new Date().toISOString(), id);
}

// Pose l'horodatage de limite hebdomadaire pseudo/sexe/orientation (voir
// /favoris/identite) : appelé uniquement quand une de ces valeurs change réellement.
function touchIdentityChange(id) {
  db.prepare("UPDATE users SET identity_changed_at = ? WHERE id = ?").run(new Date().toISOString(), id);
}

function touchLastActive(id) {
  const now = new Date().toISOString();
  db.prepare("UPDATE users SET last_active_at = ? WHERE id = ?").run(now, id);
}

function touchLastLogin(id) {
  const now = new Date().toISOString();
  db.prepare("UPDATE users SET last_login_at = ?, last_active_at = ? WHERE id = ?").run(now, now, id);
}

const ORIENTATION_VALUES = ["", "hetero", "gay", "bi"];
const SPECIAL_MODE_VALUES = ["hidden", "visible", "off"];
const HISTORY_RETENTION_VALUES = ["3jours", "1semaine", "1mois", "3mois"];

// Reglages "Goûts"/"Paramètres" (voir /favoris) : mise a jour partielle,
// chaque champ omis garde sa valeur actuelle (sauvegarde instantanee par
// champ, pas un gros formulaire soumis d'un coup).
function updateUserSettings(id, { orientation, ultraMode, irrealisteMode, shareNotesWithAdmin, historyRetention, hideInviteCta, newsletter, profilePublic, notifyRecapEmail }) {
  const current = getUserById(id);
  if (!current) return;
  const o  = orientation   !== undefined && ORIENTATION_VALUES.includes(orientation)   ? orientation   : current.orientation;
  const um = ultraMode     !== undefined && SPECIAL_MODE_VALUES.includes(ultraMode)     ? ultraMode     : current.ultraMode;
  const im = irrealisteMode !== undefined && SPECIAL_MODE_VALUES.includes(irrealisteMode) ? irrealisteMode : current.irrealisteMode;
  const snwa = shareNotesWithAdmin !== undefined ? (shareNotesWithAdmin ? 1 : 0) : (current.shareNotesWithAdmin ? 1 : 0);
  const hr = historyRetention !== undefined && HISTORY_RETENTION_VALUES.includes(historyRetention) ? historyRetention : current.historyRetention;
  const hic = hideInviteCta !== undefined ? (hideInviteCta ? 1 : 0) : (current.hideInviteCta ? 1 : 0);
  const nl = newsletter !== undefined ? (newsletter ? 1 : 0) : (current.newsletter ? 1 : 0);
  const pp = profilePublic !== undefined ? (profilePublic ? 1 : 0) : (current.profilePublic ? 1 : 0);
  const nre = notifyRecapEmail !== undefined ? (notifyRecapEmail ? 1 : 0) : (current.notifyRecapEmail ? 1 : 0);
  db.prepare(
    "UPDATE users SET orientation = ?, ultra_mode = ?, irrealiste_mode = ?, share_notes_with_admin = ?, history_retention = ?, hide_invite_cta = ?, newsletter = ?, profile_public = ?, notify_recap_email = ? WHERE id = ?"
  ).run(o, um, im, snwa, hr, hic, nl, pp, nre, id);
}

// COLLATE NOCASE : la casse n'a pas d'importance pour l'identifiant de
// connexion ("Test" == "test"), à la fois pour la connexion elle-même et
// pour empêcher deux comptes de ne différer que par la casse.
function getUserByUsername(username) {
  const row = db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE").get(username);
  return rowToUser(row);
}

// Résolution du slug de profil public : displayName en priorité, username en fallback.
// Garantit que /profil/pseudo fonctionne même si pseudo != identifiant de connexion.
function getUserByProfileSlug(slug) {
  const byDisplay = db.prepare("SELECT * FROM users WHERE display_name = ? COLLATE NOCASE").get(slug);
  if (byDisplay) return rowToUser(byDisplay);
  const byUsername = db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE").get(slug);
  return rowToUser(byUsername);
}

// Renvoie le hash : reserve a la verification de mot de passe au login,
// jamais expose au reste de l'app (rowToUser ne le contient pas).
function getUserCredentials(username) {
  return db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE").get(username) || null;
}

function getUserById(id) {
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(id);
  return rowToUser(row);
}

function listUsers() {
  return db.prepare("SELECT * FROM users ORDER BY id ASC").all().map(rowToUser);
}

function searchUsers(query, excludeId) {
  const q = '%' + String(query).replace(/%/g, '\\%').replace(/_/g, '\\_') + '%';
  return db.prepare(
    `SELECT * FROM users
     WHERE display_name LIKE ? ESCAPE '\\'
       AND id != ?
       AND account_status != 'suspendu'
       AND is_test != 1
     ORDER BY display_name ASC
     LIMIT 10`
  ).all(q, excludeId || 0).map(rowToUser);
}

function getFirstAdminUser() {
  const row = db.prepare("SELECT * FROM users WHERE is_admin = 1 ORDER BY id ASC LIMIT 1").get();
  return rowToUser(row);
}

// Retourne le premier admin marqué "proposé comme contact" (is_contact_admin=1).
// Fallback sur le premier admin si aucun n'est marqué.
function getContactAdminUser() {
  const row = db.prepare("SELECT * FROM users WHERE is_admin = 1 AND is_contact_admin = 1 ORDER BY id ASC LIMIT 1").get();
  if (row) return rowToUser(row);
  return getFirstAdminUser();
}

function listAdminUsers() {
  return db.prepare("SELECT * FROM users WHERE is_admin = 1 ORDER BY id ASC").all().map(rowToUser);
}

function setAdminContactVisible(userId, visible) {
  db.prepare("UPDATE users SET is_contact_admin = ? WHERE id = ?").run(visible ? 1 : 0, userId);
}

function updateUserPassword(id, passwordHash) {
  db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(passwordHash, new Date().toISOString(), id);
}

// Email vide ("") jamais considéré comme un doublon — seuls deux emails
// non vides identiques comptent. excludeUserId : pour permettre à un
// profil de ré-enregistrer son propre email sans se bloquer lui-même.
function getUserByEmail(email, excludeUserId) {
  if (!email) return null;
  const row = db.prepare("SELECT * FROM users WHERE email = ? AND id != ?").get(email, excludeUserId || 0);
  return rowToUser(row);
}

function createPasswordReset(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // 1h
  db.prepare(
    "INSERT INTO password_resets (user_id, token, expires_at, created_at) VALUES (?, ?, ?, ?)"
  ).run(userId, token, expiresAt, new Date().toISOString());
  return token;
}

// Renvoie { userId } si le jeton est valide (existe, pas utilisé, pas
// expiré), sinon null — ne distingue pas la raison à l'appelant (jeton
// bidon vs expiré vs déjà consommé), ça n'a pas besoin d'être plus précis.
function getPasswordReset(token) {
  const row = db.prepare(
    "SELECT * FROM password_resets WHERE token = ? AND used = 0 AND expires_at > ?"
  ).get(token, new Date().toISOString());
  return row ? { userId: row.user_id } : null;
}

// Combien de demandes de réinitialisation ce profil a déjà déclenchées dans
// les dernières 24h (compte toute demande ayant réellement généré un mail,
// peu importe qu'elle ait ensuite été utilisée/expirée) — sert à limiter le
// spam si quelqu'un d'autre connaît l'identifiant et harcèle la boîte mail.
function countRecentPasswordResets(userId) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  return db.prepare(
    "SELECT COUNT(*) AS c FROM password_resets WHERE user_id = ? AND created_at > ?"
  ).get(userId, since).c;
}

// Dès qu'un mot de passe est effectivement posé via un jeton, invalide TOUS
// les jetons encore en attente de ce profil (pas que celui utilisé) — sinon
// un vieux lien de reset reçu par mail plus tôt reste valable après coup.
function invalidateAllPasswordResets(userId) {
  db.prepare("UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0").run(userId);
}

// Déconnecte toutes les sessions actives d'un profil (après un changement de
// mot de passe, pour qu'une session restée ouverte ailleurs avec l'ancien
// mot de passe ne survive pas au changement). exceptSid : la session en
// cours (celle qui vient de faire le changement) n'est jamais coupée.
function destroyAllSessionsForUser(userId, exceptSid) {
  const rows = db.prepare("SELECT sid, sess FROM sessions").all();
  const toDelete = [];
  for (const row of rows) {
    if (row.sid === exceptSid) continue;
    let parsed;
    try { parsed = JSON.parse(row.sess); } catch (_) { continue; }
    if (parsed.userId === userId) toDelete.push(row.sid);
  }
  if (toDelete.length) {
    const stmt = db.prepare("DELETE FROM sessions WHERE sid = ?");
    db.transaction((sids) => { sids.forEach((sid) => stmt.run(sid)); })(toDelete);
  }
}

// ── Blocage temporaire — nettoyage périodique des entrées expirées ────────────
setInterval(() => {
  try { db.prepare("DELETE FROM ip_blacklist WHERE expires_at IS NOT NULL AND expires_at <= datetime('now')").run(); } catch (_) {}
}, 15 * 60 * 1000); // toutes les 15 min

// ── 2FA TOTP ──────────────────────────────────────────────────────────────────
function getTotpSetup(userId) {
  const r = db.prepare("SELECT totp_secret, totp_enabled FROM users WHERE id = ?").get(userId);
  return { secret: r && r.totp_secret || null, enabled: !!(r && r.totp_enabled) };
}
function enableTotp(userId, secret) {
  db.prepare("UPDATE users SET totp_secret = ?, totp_enabled = 1 WHERE id = ?").run(secret, userId);
}
function disableTotp(userId) {
  db.prepare("UPDATE users SET totp_secret = NULL, totp_enabled = 0 WHERE id = ?").run(userId);
}

// ── 2FA par email (OTP) ───────────────────────────────────────────────────────
const _crypto = require('crypto');

function getEmailOtpSetup(userId) {
  const r = db.prepare("SELECT email_otp_enabled, email FROM users WHERE id = ?").get(userId);
  return { enabled: !!(r && r.email_otp_enabled), email: (r && r.email) || '' };
}
function enableEmailOtp(userId)  { db.prepare("UPDATE users SET email_otp_enabled = 1 WHERE id = ?").run(userId); }
function disableEmailOtp(userId) { db.prepare("UPDATE users SET email_otp_enabled = 0 WHERE id = ?").run(userId); }

/** Génère un OTP 6 chiffres, l'enregistre haché en DB (valide 10 min), retourne le code en clair. */
function createEmailOtp(userId) {
  // Invalider les OTPs précédents
  db.prepare("UPDATE admin_otp SET used = 1 WHERE user_id = ? AND used = 0").run(userId);
  const code = String(Math.floor(100000 + _crypto.randomInt(900000))).padStart(6, '0');
  const hash = _crypto.createHash('sha256').update(code).digest('hex');
  const exp  = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  db.prepare("INSERT INTO admin_otp (user_id, code_hash, expires_at, used, created_at) VALUES (?, ?, ?, 0, datetime('now'))")
    .run(userId, hash, exp);
  return code;
}

/** Vérifie un OTP email. Consomme le code si valide. */
function verifyEmailOtp(userId, code) {
  const t = String(code).trim();
  if (!/^\d{6}$/.test(t)) return false;
  const hash = _crypto.createHash('sha256').update(t).digest('hex');
  const row  = db.prepare(
    "SELECT id FROM admin_otp WHERE user_id = ? AND code_hash = ? AND used = 0 AND expires_at > datetime('now')"
  ).get(userId, hash);
  if (!row) return false;
  db.prepare("UPDATE admin_otp SET used = 1 WHERE id = ?").run(row.id);
  return true;
}

function createAccountRequest(email, ip) {
  db.prepare(
    "INSERT INTO account_requests (email, ip, created_at) VALUES (?, ?, ?)"
  ).run(email, ip || "", new Date().toISOString());
}

// Non contactés d'abord (à traiter), puis par date décroissante.
function listAccountRequests() {
  return db.prepare(
    "SELECT * FROM account_requests ORDER BY contacted ASC, id DESC"
  ).all().map((r) => ({
    id: r.id, email: r.email, ip: r.ip, contacted: !!r.contacted, createdAt: r.created_at,
  }));
}

function setAccountRequestContacted(id, contacted) {
  db.prepare("UPDATE account_requests SET contacted = ? WHERE id = ?").run(contacted ? 1 : 0, id);
}

function countPendingAccountRequests() {
  return db.prepare("SELECT COUNT(*) AS c FROM account_requests WHERE contacted = 0").get().c;
}

const VALID_ACCOUNT_STATUSES = ['actif', 'restreint', 'bloque'];
function setUserAccountStatus(userId, status) {
  if (!VALID_ACCOUNT_STATUSES.includes(status)) return;
  db.prepare("UPDATE users SET account_status = ? WHERE id = ?").run(status, userId);
}

const VALID_ADMIN_TAGS = ['safe', 'douteux', 'fake', 'technique'];
function setAdminTag(userId, tag, note) {
  const cleanTag  = VALID_ADMIN_TAGS.includes(tag) ? tag : null;
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, 200) : '';
  db.prepare("UPDATE users SET admin_tag = ?, admin_note = ? WHERE id = ?").run(cleanTag, cleanNote, userId);
}

function addFavorite(userId, itemType, itemId) {
  db.prepare(
    "INSERT OR IGNORE INTO favorites (user_id, item_type, item_id, created_at) VALUES (?, ?, ?, ?)"
  ).run(userId, itemType, itemId, new Date().toISOString());
  touchLastActive(userId);
}

function removeFavorite(userId, itemType, itemId) {
  db.prepare("DELETE FROM favorites WHERE user_id = ? AND item_type = ? AND item_id = ?").run(userId, itemType, itemId);
}

function isFavorite(userId, itemType, itemId) {
  return !!db.prepare("SELECT 1 FROM favorites WHERE user_id = ? AND item_type = ? AND item_id = ?").get(userId, itemType, itemId);
}

function listFavoriteRows(userId) {
  return db.prepare("SELECT item_type, item_id FROM favorites WHERE user_id = ? ORDER BY id DESC").all(userId);
}
function listFavoriteIdsByType(userId, itemType) {
  return new Set(
    db.prepare("SELECT item_id FROM favorites WHERE user_id = ? AND item_type = ?").all(userId, itemType).map(r => r.item_id)
  );
}

const REACTION_DEFAULT = { rating: 0, flame: false, interested: false, readLater: false, hidden: false, practiced: false };

function getUserReaction(userId, itemType, itemId) {
  if (!userId) return { ...REACTION_DEFAULT };
  const row = db.prepare(
    "SELECT rating, flame, interested, read_later, hidden, practiced FROM content_reactions WHERE user_id = ? AND item_type = ? AND item_id = ?"
  ).get(userId, itemType, itemId);
  return row ? { rating: row.rating, flame: !!row.flame, interested: !!row.interested, readLater: !!row.read_later, hidden: !!row.hidden, practiced: !!row.practiced } : { ...REACTION_DEFAULT };
}

// Statistiques agregees des reactions d'un utilisateur (tous types confondus).
// Retourne { ratingCount, flameCount } pour affichage sur la carte admin.
function getUserReactionStats(userId) {
  if (!userId) return { ratingCount: 0, flameCount: 0 };
  const ratingRow = db.prepare(
    "SELECT COUNT(*) AS n FROM content_reactions WHERE user_id = ? AND rating > 0"
  ).get(userId);
  const flameRow = db.prepare(
    "SELECT COUNT(*) AS n FROM content_reactions WHERE user_id = ? AND flame = 1"
  ).get(userId);
  return { ratingCount: ratingRow ? ratingRow.n : 0, flameCount: flameRow ? flameRow.n : 0 };
}

// Compte "noté" (rating > 0 ou flame) d'un utilisateur pour un type de
// contenu donné — même critère que les pages /favoris/notes/*, mais sans
// charger la liste complète : sert au badge de compteur du volet profil,
// affiché sur toutes les pages du profil (pas seulement la page concernée).
function countUserNotes(userId, itemType) {
  if (!userId) return 0;
  const row = db.prepare(
    "SELECT COUNT(*) AS n FROM content_reactions WHERE user_id = ? AND item_type = ? AND (rating > 0 OR flame = 1)"
  ).get(userId, itemType);
  return row ? row.n : 0;
}

// Toutes les reactions d'un utilisateur pour un type de contenu, indexees par
// item_id : evite une requete par ligne quand on affiche une liste entiere
// (sommaire wiki, galerie...).
function getUserReactionsMap(userId, itemType) {
  const map = {};
  if (!userId) return map;
  db.prepare("SELECT item_id, rating, flame, interested, read_later, hidden, practiced FROM content_reactions WHERE user_id = ? AND item_type = ?")
    .all(userId, itemType)
    .forEach((r) => { map[r.item_id] = { rating: r.rating, flame: !!r.flame, interested: !!r.interested, readLater: !!r.read_later, hidden: !!r.hidden, practiced: !!r.practiced }; });
  return map;
}

// Fusionne la reaction personnelle du visiteur (userId) sur une liste
// d'objets contenu (pages wiki, images galerie...) issus de listXxx().
function mergeUserReactions(items, userId, itemType) {
  const map = getUserReactionsMap(userId, itemType);
  return items.map((item) => Object.assign(item, map[item.id] || { ...REACTION_DEFAULT }));
}

// "Masquer" (voir /favoris/masques) : retire du listing les items que ce
// profil a masqués — s'utilise après mergeUserReactions (qui pose .hidden),
// jamais avant. Sans effet pour un visiteur non connecté (.hidden toujours
// false via REACTION_DEFAULT).
function excludeHidden(items) {
  return items.filter((item) => !item.hidden);
}

// Mode couple (voir setCouplePartners) : fusionne la réaction du/de la
// partenaire sur une liste déjà passée par mergeUserReactions, dans un champ
// à part (partnerReaction) pour ne jamais écraser la réaction personnelle du
// visiteur courant. null si le/la partenaire n'a rien noté sur cet item —
// c'est ce null qui commande l'affichage de la petite fleur (item.
// partnerReaction truthy) et sa révélation détaillée une fois que le
// visiteur a lui-même noté (voir wiki-detail.ejs / gallery.ejs).
function mergePartnerReaction(items, partnerId, itemType) {
  if (!partnerId) return items;
  const map = getUserReactionsMap(partnerId, itemType);
  items.forEach((item) => {
    const r = map[item.id];
    item.partnerReaction = (r && (r.rating > 0 || r.flame || r.interested)) ? r : null;
  });
  return items;
}

function setUserReaction(userId, itemType, itemId, { rating, flame, interested, readLater, hidden, practiced }) {
  const current = getUserReaction(userId, itemType, itemId);
  const r = rating !== undefined ? Math.max(0, Math.min(5, Number(rating) || 0)) : current.rating;
  const f = flame !== undefined ? !!flame : current.flame;
  const it = interested !== undefined ? !!interested : current.interested;
  const rl = readLater !== undefined ? !!readLater : current.readLater;
  const h = hidden !== undefined ? !!hidden : current.hidden;
  const pr = practiced !== undefined ? !!practiced : current.practiced;
  db.prepare(
    `INSERT INTO content_reactions (user_id, item_type, item_id, rating, flame, interested, read_later, hidden, practiced, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, item_type, item_id) DO UPDATE SET
       rating = excluded.rating, flame = excluded.flame, interested = excluded.interested, read_later = excluded.read_later, hidden = excluded.hidden, practiced = excluded.practiced, updated_at = excluded.updated_at`
  ).run(userId, itemType, itemId, r, f ? 1 : 0, it ? 1 : 0, rl ? 1 : 0, h ? 1 : 0, pr ? 1 : 0, new Date().toISOString());
  touchLastActive(userId);
}

function listUserWikiNotes(userId) {
  return db.prepare(
    `SELECT wpun.page_id, wpun.content, wpun.updated_at, wp.title
     FROM wiki_page_user_notes wpun
     JOIN wiki_pages wp ON wp.id = wpun.page_id
     WHERE wpun.user_id = ?
     ORDER BY wpun.updated_at DESC`
  ).all(userId).map(r => ({
    pageId: r.page_id,
    title: r.title || '',
    content: r.content || '',
    updatedAt: r.updated_at,
  }));
}

function getUserNote(pageId, userId) {
  const row = db.prepare("SELECT content FROM wiki_page_user_notes WHERE page_id = ? AND user_id = ?").get(pageId, userId);
  return row ? row.content : "";
}

function setUserNote(pageId, userId, content) {
  db.prepare(
    `INSERT INTO wiki_page_user_notes (page_id, user_id, content, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(page_id, user_id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`
  ).run(pageId, userId, String(content || "").slice(0, 10000), new Date().toISOString());
  touchLastActive(userId);
}

// Cree les profils initiaux au demarrage a partir des variables d'env
// (idempotent : ne fait rien si le profil existe deja). Sans mot de passe
// fourni, avertit et laisse le profil non cree plutot que planter.
function seedInitialUsers() {
  const profiles = [
    {
      username: process.env.ADMIN_USERNAME || "admin",
      displayName: process.env.ADMIN_DISPLAY_NAME || "Admin",
      password: process.env.ADMIN_PASSWORD,
      isAdmin: true,
    },
    {
      username: process.env.MANON_USERNAME || "manon",
      displayName: process.env.MANON_DISPLAY_NAME || "Manon",
      password: process.env.MANON_PASSWORD,
      isAdmin: false,
    },
  ];
  profiles.forEach((p) => {
    if (getUserByUsername(p.username)) return;
    if (!p.password) {
      console.warn(
        `ATTENTION: profil "${p.username}" non cree (mot de passe manquant dans .env) -> connexion impossible pour ce profil tant que ce n'est pas renseigne.`
      );
      return;
    }
    createUser({
      username: p.username,
      displayName: p.displayName,
      passwordHash: hashPassword(p.password),
      isAdmin: p.isAdmin,
    });
  });
}

// Migration ponctuelle : les reponses de quizz existantes (avant les
// profils) etaient un seul jeu partage sous le token "shared". On les
// rattache au profil de Manon des que celui-ci existe. Idempotent : une
// fois migre, il n'y a plus de ligne "shared" / user_id NULL a traiter.
function migrateSharedDataToManon() {
  const manon = getUserByUsername(process.env.MANON_USERNAME || "manon");
  if (!manon) return;
  const newToken = "user:" + manon.id;
  db.prepare("UPDATE attempts SET token = ? WHERE token = 'shared'").run(newToken);
  db.prepare("UPDATE submissions SET user_id = ? WHERE user_id IS NULL").run(manon.id);
}

seedInitialUsers();
migrateSharedDataToManon();

// Remise a zero ponctuelle, suite a la decouverte que les notes (etoiles),
// J'adore, Ça m'interesse et les favoris etaient corrompus : une reaction
// d'un profil (ex. "Test") pouvait apparaitre comme celle de tout le monde
// (colonnes partagees wiki_pages/gallery_images.rating|flame|interested, et
// un bouton "Sync" qui recopiait ça dans les favoris de tous). Passage au
// ── Séries d'images ──────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS image_series (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS image_series_members (
    series_id  INTEGER NOT NULL REFERENCES image_series(id)  ON DELETE CASCADE,
    gallery_id INTEGER NOT NULL REFERENCES gallery_images(id) ON DELETE CASCADE,
    position   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (series_id, gallery_id)
  );
  CREATE INDEX IF NOT EXISTS idx_series_members_gallery ON image_series_members(gallery_id);
`);

function createSeries(title) {
  const now = new Date().toISOString();
  return db.prepare("INSERT INTO image_series (title, created_at) VALUES (?, ?)").run(String(title || "").trim(), now).lastInsertRowid;
}
function deleteSeries(id) {
  db.prepare("DELETE FROM image_series WHERE id = ?").run(id);
}
function updateSeriesTitle(id, title) {
  db.prepare("UPDATE image_series SET title = ? WHERE id = ?").run(String(title || "").trim(), id);
}
function listSeries() {
  return db.prepare("SELECT id, title, created_at FROM image_series ORDER BY id DESC").all();
}
function getSeries(id) {
  return db.prepare("SELECT id, title FROM image_series WHERE id = ?").get(id) || null;
}
function getSeriesImages(seriesId) {
  return db.prepare(
    `SELECT gi.id, gi.image_paths, gi.title, gi.category, ism.position
     FROM image_series_members ism
     JOIN gallery_images gi ON gi.id = ism.gallery_id
     WHERE ism.series_id = ?
     ORDER BY ism.position ASC, gi.id ASC`
  ).all(seriesId).map((r) => ({
    id: r.id,
    imagePaths: (() => { try { return JSON.parse(r.image_paths || "[]"); } catch(_) { return []; } })(),
    title: r.title,
    category: r.category,
    position: r.position,
  }));
}
function getImageSeries(galleryId) {
  return db.prepare(
    `SELECT is2.id, is2.title, ism.position,
            (SELECT COUNT(*) FROM image_series_members WHERE series_id = is2.id) AS total
     FROM image_series_members ism
     JOIN image_series is2 ON is2.id = ism.series_id
     WHERE ism.gallery_id = ?
     ORDER BY is2.id ASC`
  ).all(galleryId);
}
// Retourne { seriesId, seriesTitle, position, total, prevId, nextId }
function getSeriesNav(galleryId, seriesId) {
  const members = db.prepare(
    `SELECT gallery_id FROM image_series_members WHERE series_id = ? ORDER BY position ASC, gallery_id ASC`
  ).all(seriesId);
  const idx = members.findIndex((m) => m.gallery_id === galleryId);
  if (idx === -1) return null;
  const series = getSeries(seriesId);
  return {
    seriesId,
    seriesTitle: series ? series.title : "",
    position: idx + 1,
    total: members.length,
    prevId: idx > 0 ? members[idx - 1].gallery_id : null,
    nextId: idx < members.length - 1 ? members[idx + 1].gallery_id : null,
  };
}
function addToSeries(seriesId, galleryId, position) {
  db.prepare("INSERT OR REPLACE INTO image_series_members (series_id, gallery_id, position) VALUES (?, ?, ?)").run(seriesId, galleryId, position ?? 0);
}
function removeFromSeries(seriesId, galleryId) {
  db.prepare("DELETE FROM image_series_members WHERE series_id = ? AND gallery_id = ?").run(seriesId, galleryId);
}
function reorderSeries(seriesId, orderedGalleryIds) {
  const stmt = db.prepare("UPDATE image_series_members SET position = ? WHERE series_id = ? AND gallery_id = ?");
  orderedGalleryIds.forEach((gid, i) => stmt.run(i, seriesId, gid));
}
// Retourne { galleryId: [{ seriesId, position }] } pour un ensemble d'IDs
function getSeriesMapForIds(galleryIds) {
  if (!galleryIds.length) return {};
  const placeholders = galleryIds.map(() => "?").join(",");
  const rows = db.prepare(
    `SELECT gallery_id, series_id, is2.title AS series_title, ism.position
     FROM image_series_members ism
     JOIN image_series is2 ON is2.id = ism.series_id
     WHERE gallery_id IN (${placeholders})`
  ).all(...galleryIds);
  const map = {};
  rows.forEach((r) => {
    if (!map[r.gallery_id]) map[r.gallery_id] = [];
    map[r.gallery_id].push({ seriesId: r.series_id, title: r.series_title, position: r.position });
  });
  return map;
}

// ── Collections personnelles (Galerie, images uniquement) ───────────────────
// Regroupement privé d'images choisies par un profil, strictement visible de
// lui/elle et de l'admin (jamais des autres profils, même en mode couple —
// pas demandé). Les images elles-mêmes restent visibles normalement partout
// dans la galerie : une collection n'est qu'un rangement en plus, pas un
// masquage. Foreign keys SQLite non activées dans ce projet (pas de PRAGMA
// foreign_keys), donc le nettoyage de collection_items à la suppression
// d'une image ou d'un compte se fait à la main (voir deleteGalleryImage,
// deleteUser).
db.exec(`
  CREATE TABLE IF NOT EXISTS collections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS collection_items (
    collection_id INTEGER NOT NULL,
    gallery_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (collection_id, gallery_id)
  );
  CREATE INDEX IF NOT EXISTS idx_collections_user ON collections (user_id);
  CREATE INDEX IF NOT EXISTS idx_collection_items_gallery ON collection_items (gallery_id);
`);

function rowToCollection(row) {
  let tags = [];
  try { tags = JSON.parse(row.tags || "[]"); } catch (_) {}
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    description: row.description || "",
    tags,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Résout la couverture (première image ajoutée la plus récente) et le
// nombre d'images de chaque collection en une passe, pour la grille "Mes
// collections" — évite une requête par carte.
function listCollections(userId) {
  const rows = db.prepare("SELECT * FROM collections WHERE user_id = ? ORDER BY updated_at DESC").all(userId);
  return rows.map((row) => {
    const c = rowToCollection(row);
    const countRow = db.prepare(
      `SELECT COUNT(*) AS n FROM collection_items ci
       JOIN gallery_images gi ON gi.id = ci.gallery_id
       WHERE ci.collection_id = ?`
    ).get(c.id);
    c.itemCount = countRow ? countRow.n : 0;
    const coverRow = db.prepare(
      `SELECT gi.image_paths, gi.filename FROM collection_items ci
       JOIN gallery_images gi ON gi.id = ci.gallery_id
       WHERE ci.collection_id = ? ORDER BY ci.created_at DESC LIMIT 1`
    ).get(c.id);
    if (coverRow) {
      let paths = [];
      try { paths = JSON.parse(coverRow.image_paths || "[]"); } catch (_) {}
      c.coverImg = paths[0] || coverRow.filename || null;
    } else {
      c.coverImg = null;
    }
    return c;
  });
}

function getCollection(id) {
  const row = db.prepare("SELECT * FROM collections WHERE id = ?").get(id);
  return row ? rowToCollection(row) : null;
}

function createCollection(userId, { title, description, tags }) {
  const now = new Date().toISOString();
  const info = db.prepare(
    "INSERT INTO collections (user_id, title, description, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(userId, String(title || "").trim(), String(description || "").trim(), JSON.stringify(tags || []), now, now);
  return info.lastInsertRowid;
}

function updateCollection(id, { title, description, tags }) {
  db.prepare(
    "UPDATE collections SET title = ?, description = ?, tags = ?, updated_at = ? WHERE id = ?"
  ).run(String(title || "").trim(), String(description || "").trim(), JSON.stringify(tags || []), new Date().toISOString(), id);
}

function deleteCollection(id) {
  db.prepare("DELETE FROM collection_items WHERE collection_id = ?").run(id);
  db.prepare("DELETE FROM collections WHERE id = ?").run(id);
}

function getCollectionImages(collectionId) {
  const rows = db.prepare(
    `SELECT gi.* FROM collection_items ci
     JOIN gallery_images gi ON gi.id = ci.gallery_id
     WHERE ci.collection_id = ?
     ORDER BY ci.created_at DESC`
  ).all(collectionId);
  return rows.map(rowToGalleryImage);
}

function addToCollection(collectionId, galleryId) {
  db.prepare(
    "INSERT OR IGNORE INTO collection_items (collection_id, gallery_id, created_at) VALUES (?, ?, ?)"
  ).run(collectionId, galleryId, new Date().toISOString());
  db.prepare("UPDATE collections SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), collectionId);
}

function removeFromCollection(collectionId, galleryId) {
  db.prepare("DELETE FROM collection_items WHERE collection_id = ? AND gallery_id = ?").run(collectionId, galleryId);
}

// Pour la popup "Ajouter à une collection" : les collections de l'utilisateur
// avec un booléen "contains" pour l'image en cours de consultation.
function listCollectionsForImagePopup(userId, galleryId) {
  return db.prepare(
    `SELECT c.id, c.title,
       EXISTS(SELECT 1 FROM collection_items ci WHERE ci.collection_id = c.id AND ci.gallery_id = ?) AS contains_img
     FROM collections c WHERE c.user_id = ? ORDER BY c.updated_at DESC`
  ).all(galleryId, userId).map((r) => ({ id: r.id, title: r.title, contains: !!r.contains_img }));
}

function deleteUserCollections(userId) {
  const ids = db.prepare("SELECT id FROM collections WHERE user_id = ?").all(userId).map((r) => r.id);
  ids.forEach((id) => deleteCollection(id));
}

// nouveau modele "un profil = ses propres reactions" (table
// content_reactions) : les vieilles colonnes partagees ne sont plus lues
// (voir rowToWikiPage/rowToGalleryImage), donc deja neutres. Ici on vide en
// plus les favoris et les notes perso existants, qui datent d'avant la
// correction et ne sont plus fiables. Marqueur pour ne s'executer qu'une
// seule fois (jamais au redemarrage suivant).
db.exec(`CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT)`);
(function resetReactionsAndFavoritesOnce() {
  const KEY = "reset_favorites_reactions_notes_v1";
  if (db.prepare("SELECT 1 FROM app_meta WHERE key = ?").get(KEY)) return;
  // Perimetre demande : wiki + galerie uniquement (le BD n'est pas concerne
  // par cette refonte, ses favoris existants restent intacts).
  db.exec("DELETE FROM favorites WHERE item_type IN ('wiki', 'gallery')");
  db.exec("DELETE FROM wiki_page_user_notes");
  db.exec("UPDATE wiki_pages SET rating = 0, flame = 0, interested = 0");
  db.exec("UPDATE gallery_images SET rating = 0, flame = 0, interested = 0");
  db.prepare("INSERT INTO app_meta (key, value) VALUES (?, ?)").run(KEY, new Date().toISOString());
})();

// Migration ponctuelle : chaque image du site doit avoir sa propre fiche
// galerie (voir syncExtraGalleryImages dans routes/wiki.js pour l'écriture
// au fil de l'eau côté création/édition). Jusqu'ici, les images de
// variantes/sous-variantes et l'image de scénario d'une page codex
// n'existaient que dans wiki_pages.meta — jamais comme vraie fiche
// gallery_images, donc jamais notables/masquables/collectionnables. On
// crée ici une fiche par image manquante pour tout le stock existant.
(function backfillExtraGalleryImagesOnce() {
  const KEY = "backfill_extra_gallery_images_v1";
  if (db.prepare("SELECT 1 FROM app_meta WHERE key = ?").get(KEY)) return;

  const pages = listWikiPages();
  const existingLinks = new Set(
    db.prepare("SELECT wiki_page_id, image_paths FROM gallery_images WHERE wiki_page_id IS NOT NULL").all()
      .map(function (r) {
        let paths = [];
        try { paths = JSON.parse(r.image_paths || "[]"); } catch (_) {}
        return paths.length === 1 ? (r.wiki_page_id + "::" + paths[0]) : null;
      }).filter(Boolean)
  );

  pages.forEach(function (page) {
    const items = [];
    const variantes = (page.meta && Array.isArray(page.meta.variantes)) ? page.meta.variantes : [];
    variantes.forEach(function (v) {
      (Array.isArray(v.images) ? v.images : []).forEach(function (p) { items.push({ path: p, label: v.nom || "" }); });
      (Array.isArray(v.variantes) ? v.variantes : []).forEach(function (sv) {
        (Array.isArray(sv.images) ? sv.images : []).forEach(function (p) { items.push({ path: p, label: sv.nom || "" }); });
      });
    });
    if (page.meta && page.meta.scenario_image) items.push({ path: page.meta.scenario_image, label: "" });
    if (!items.length) return;

    const titleTag = page.title.trim().toLowerCase();
    const seenPaths = new Set();
    items.forEach(function (it) {
      if (seenPaths.has(it.path)) return; // même image référencée deux fois sur la page
      seenPaths.add(it.path);
      if (existingLinks.has(page.id + "::" + it.path)) return;
      const tags = [titleTag];
      if (it.label) tags.push(it.label.toLowerCase());
      insertGalleryImage({ imagePaths: [it.path], title: page.title, tags, notes: "", category: "", wikiPageId: page.id });
    });
  });

  db.prepare("INSERT INTO app_meta (key, value) VALUES (?, ?)").run(KEY, new Date().toISOString());
})();

// Migration ponctuelle : une fiche galerie par image, y compris les images
// "principales" d'une page codex — jusqu'ici regroupées dans une seule
// fiche "album" multi-images (voir l'ancien syncGalleryRecord). Chaque
// image doit être indépendamment notable/masquable/collectionnable (voir
// syncPageGalleryImages dans routes/wiki.js pour l'écriture au fil de
// l'eau). Marque aussi comme "wiki_synced" les fiches par-image déjà
// présentes (ex. issues de la migration précédente sur les variantes), pour
// que la synchro sache lesquelles elle peut gérer sans jamais toucher à une
// fiche liée à la main depuis l'upload direct de la Galerie.
(function splitGalleryAlbumsToPerImageOnce() {
  const KEY = "gallery_per_image_v1";
  if (db.prepare("SELECT 1 FROM app_meta WHERE key = ?").get(KEY)) return;

  const pages = listWikiPages();
  pages.forEach(function (page) {
    const items = [];
    (page.imagePaths || []).forEach(function (p) { items.push({ path: p, label: "" }); });
    const variantes = (page.meta && Array.isArray(page.meta.variantes)) ? page.meta.variantes : [];
    variantes.forEach(function (v) {
      (Array.isArray(v.images) ? v.images : []).forEach(function (p) { items.push({ path: p, label: v.nom || "" }); });
      (Array.isArray(v.variantes) ? v.variantes : []).forEach(function (sv) {
        (Array.isArray(sv.images) ? sv.images : []).forEach(function (p) { items.push({ path: p, label: sv.nom || "" }); });
      });
    });
    if (page.meta && page.meta.scenario_image) items.push({ path: page.meta.scenario_image, label: "" });
    if (!items.length) return;

    const seenPaths = new Set();
    const dedupedItems = items.filter(function (it) {
      if (seenPaths.has(it.path)) return false;
      seenPaths.add(it.path);
      return true;
    });
    const desiredPaths = new Set(dedupedItems.map(function (it) { return it.path; }));
    const titleTag = page.title.trim().toLowerCase();

    const linked = db.prepare("SELECT * FROM gallery_images WHERE wiki_page_id = ?").all(page.id);
    const existingSinglePaths = new Set();
    linked.forEach(function (row) {
      let paths = [];
      try { paths = JSON.parse(row.image_paths || "[]"); } catch (_) {}
      if (paths.length === 1 && desiredPaths.has(paths[0])) {
        db.prepare("UPDATE gallery_images SET wiki_synced = 1 WHERE id = ?").run(row.id);
        existingSinglePaths.add(paths[0]);
      } else if (paths.length > 1) {
        // Ancienne fiche "album" (toutes ses images vont redevenir des fiches individuelles ci-dessous).
        deleteGalleryImage(row.id);
      }
      // paths.length === 1 mais hors desiredPaths : fiche liée à la main, on n'y touche pas.
    });

    dedupedItems.forEach(function (it) {
      if (existingSinglePaths.has(it.path)) return;
      const tags = [titleTag];
      if (it.label) tags.push(it.label.toLowerCase());
      const newId = insertGalleryImage({ imagePaths: [it.path], title: page.title, tags, notes: "", category: "", wikiPageId: page.id });
      setGalleryImageWikiSynced(newId, true);
    });
  });

  db.prepare("INSERT INTO app_meta (key, value) VALUES (?, ?)").run(KEY, new Date().toISOString());
})();

// Migration ponctuelle : CHAQUE image de la galerie est indépendante, sans
// exception — y compris celles ajoutées en sélectionnant plusieurs fichiers
// d'un coup dans le formulaire d'upload direct (avant cette migration,
// elles étaient regroupées dans une seule fiche multi-images). Le seul
// regroupement reste manuel et explicite, via les Séries — jamais
// automatique. Filet de sécurité universel après le passage ciblé
// ci-dessus (qui ne couvrait que les images liées à une page codex) :
// éclate ici toute fiche gallery_images encore multi-images, quelle que
// soit son origine, en gardant la première image sur la fiche existante
// (conserve ses notes/favoris/collections) et en créant une fiche à part
// pour chacune des suivantes.
(function splitAllGalleryAlbumsToPerImageOnce() {
  const KEY = "gallery_all_per_image_v1";
  if (db.prepare("SELECT 1 FROM app_meta WHERE key = ?").get(KEY)) return;

  const rows = db.prepare("SELECT * FROM gallery_images").all();
  rows.forEach(function (row) {
    let paths = [];
    try { paths = JSON.parse(row.image_paths || "[]"); } catch (_) {}
    if (paths.length <= 1) return;

    const now = new Date().toISOString();
    db.prepare("UPDATE gallery_images SET image_paths = ?, filename = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify([paths[0]]), paths[0], now, row.id);

    paths.slice(1).forEach(function (p) {
      db.prepare(
        `INSERT INTO gallery_images (filename, image_paths, title, tags, notes, category, wiki_page_id, author, parody, content_type, wiki_synced, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(p, JSON.stringify([p]), row.title, row.tags, row.notes, row.category, row.wiki_page_id, row.author, row.parody, row.content_type, row.wiki_synced, now, now);
    });
  });

  db.prepare("INSERT INTO app_meta (key, value) VALUES (?, ?)").run(KEY, new Date().toISOString());
})();

// Migration : catégorie "autre" fusionnée dans "fantasmes" (suppression du chapitre).
// Idempotent : après le premier passage il n'y a plus de lignes "autre".
db.prepare("UPDATE wiki_pages SET category = 'fantasmes' WHERE category = 'autre'").run();
// Nettoie aussi extra_categories qui pourraient contenir "autre".
db.prepare("SELECT id, extra_categories FROM wiki_pages WHERE extra_categories LIKE '%autre%'").all().forEach(function (row) {
  try {
    const cats = JSON.parse(row.extra_categories || "[]").filter(function (c) { return c !== "autre"; });
    db.prepare("UPDATE wiki_pages SET extra_categories = ? WHERE id = ?").run(JSON.stringify(cats), row.id);
  } catch (_) {}
});

function listSubmissions() {
  const rows = db
    .prepare(
      `SELECT s.id, s.created_at, s.scores, s.user_id, u.display_name
       FROM submissions s LEFT JOIN users u ON u.id = s.user_id
       ORDER BY s.id DESC`
    )
    .all();
  return rows.map((row) => ({
    id: row.id,
    createdAt: row.created_at,
    scores: JSON.parse(row.scores),
    userId: row.user_id,
    userDisplayName: row.display_name || null,
  }));
}

function getSubmission(id) {
  const row = db
    .prepare(
      `SELECT s.id, s.created_at, s.answers, s.scores, s.user_id, u.display_name
       FROM submissions s LEFT JOIN users u ON u.id = s.user_id
       WHERE s.id = ?`
    )
    .get(id);
  if (!row) return null;
  return {
    id: row.id,
    createdAt: row.created_at,
    answers: JSON.parse(row.answers),
    scores: JSON.parse(row.scores),
    userId: row.user_id,
    userDisplayName: row.display_name || null,
  };
}

function getAttempt(token) {
  const row = db.prepare("SELECT data, next_section, updated_at FROM attempts WHERE token = ?").get(token);
  if (!row) return null;
  return { data: JSON.parse(row.data), nextSection: row.next_section, updatedAt: row.updated_at };
}

function insertLink({ url, title, description, type, tags }) {
  const info = db
    .prepare(
      "INSERT INTO links (url, title, description, type, tags, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    )
    .run(url, title, description, type, JSON.stringify(tags), new Date().toISOString());
  return info.lastInsertRowid;
}

function listLinks() {
  const rows = db.prepare("SELECT * FROM links ORDER BY id DESC").all();
  return rows.map((row) => ({
    id: row.id,
    url: row.url,
    title: row.title,
    description: row.description,
    type: row.type,
    tags: JSON.parse(row.tags),
    createdAt: row.created_at,
  }));
}

function deleteLink(id) {
  db.prepare("DELETE FROM links WHERE id = ?").run(id);
}

function rowToWikiPage(row) {
  // Decay level 5 → 4 after 3 months (lazy, on read)
  if (row.maturity === 5 && row.maturity_set_at) {
    const THREE_MONTHS_MS = 3 * 30 * 24 * 60 * 60 * 1000;
    if (Date.now() - new Date(row.maturity_set_at).getTime() > THREE_MONTHS_MS) {
      db.prepare("UPDATE wiki_pages SET maturity = 4, maturity_set_at = NULL WHERE id = ?").run(row.id);
      row = Object.assign({}, row, { maturity: 4, maturity_set_at: null });
    }
  }
  let imagePaths = JSON.parse(row.image_paths || "[]");
  if (!imagePaths.length && row.image_path) imagePaths = [row.image_path];
  const sfwImagePaths = (() => { try { return JSON.parse(row.sfw_image_paths || "[]"); } catch (_) { return []; } })();
  return {
    id: row.id,
    slug: row.slug || null,
    title: row.title,
    category: row.category,
    content: row.content,
    tags: JSON.parse(row.tags),
    imagePaths,
    sfwImagePaths,
    owned: !!row.owned,
    meta: JSON.parse(row.meta || "{}"),
    // rating/flame/interested : propres a chaque profil, voir content_reactions.
    // Valeurs par defaut ici ; fusionnees avec la reaction du visiteur par les
    // routes via mergeUserReactions()/getUserReaction().
    rating: 0,
    flame: false,
    interested: false,
    views: row.views || 0,
    featured: !!row.featured,
    maturity: row.maturity || 0,
    maturitySetAt: row.maturity_set_at || null,
    extraCategories: (() => { try { return JSON.parse(row.extra_categories || "[]"); } catch (_) { return []; } })(),
    parody: row.parody || "",
    subParody: row.sub_parody || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    cardSummary: row.card_summary || null,
    cardRarity: row.card_rarity || 'rare',
    parentId: row.parent_id || null,
    stage: row.stage || 'published',
    publishAt: row.publish_at || null,
    publishedAt: row.published_at || null,
  };
}

function setWikiPageFeatured(id, featured) {
  db.prepare("UPDATE wiki_pages SET featured = ? WHERE id = ?").run(featured ? 1 : 0, id);
}

function setWikiPageMaturity(id, level) {
  const now = new Date().toISOString();
  const setAt = level === 5 ? now : null;
  db.prepare("UPDATE wiki_pages SET maturity = ?, maturity_set_at = ? WHERE id = ?").run(level, setAt, id);
}

function insertWikiPage({ title, category, content, tags, imagePaths, sfwImagePaths, owned, meta, extraCategories, parody, subParody, slug: rawSlug, parentId, stage, publishAt }) {
  const now = new Date().toISOString();
  const validStages = new Set(['published', 'draft', 'scheduled']);
  const finalStage = validStages.has(stage) ? stage : 'published';
  const finalPublishAt = finalStage === 'scheduled' && publishAt ? publishAt : null;
  const finalPublishedAt = finalStage === 'published' ? now : null;
  // Generate slug if not provided
  let base = rawSlug ? slugify(rawSlug) : slugify(title);
  if (!base) base = 'article';
  let slug = base;
  let n = 2;
  while (db.prepare("SELECT id FROM wiki_pages WHERE slug = ?").get(slug)) {
    slug = base + '-' + n++;
  }
  const info = db
    .prepare(
      `INSERT INTO wiki_pages (title, category, content, tags, image_paths, sfw_image_paths, owned, meta, extra_categories, parody, sub_parody, slug, parent_id, stage, publish_at, published_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(title, category, content, JSON.stringify(tags), JSON.stringify(imagePaths || []), JSON.stringify(sfwImagePaths || []), owned ? 1 : 0, JSON.stringify(meta || {}), JSON.stringify(extraCategories || []), parody || "", subParody || "", slug, parentId || null, finalStage, finalPublishAt, finalPublishedAt, now, now);
  return { id: info.lastInsertRowid, slug };
}

function listWikiPages() {
  const rows = db.prepare("SELECT * FROM wiki_pages ORDER BY id DESC").all();
  return rows.map(rowToWikiPage);
}

// Version légère : seulement les champs nécessaires au tri/filtrage/nav/suggestions.
// N'inclut PAS content (souvent >1 Ko par page) — 10-20× plus léger que listWikiPages().
// rating/flame/interested/hidden/owned ne sont PAS dans wiki_pages, ils viennent de
// content_reactions et sont fusionnés ensuite par mergeUserReactions().
let _listWikiPagesLightStmt = null;
function _getListWikiPagesLightStmt() {
  if (!_listWikiPagesLightStmt) {
    _listWikiPagesLightStmt = db.prepare(`
      SELECT id, title, slug, category, tags, extra_categories, meta, views,
             owned, maturity, maturity_set_at, created_at, updated_at, parody, sub_parody,
             image_path, image_paths, sfw_image_paths, featured, parent_id,
             stage, publish_at, published_at,
             CASE WHEN LENGTH(content) >= 100 THEN 1 ELSE 0 END AS has_content
      FROM wiki_pages ORDER BY title ASC
    `);
  }
  return _listWikiPagesLightStmt;
}
function searchWikiPages(query) {
  const q = '%' + String(query).replace(/%/g, '\\%').replace(/_/g, '\\_') + '%';
  return db.prepare(
    `SELECT id, title FROM wiki_pages
     WHERE title LIKE ? ESCAPE '\\'
       AND hidden = 0
     ORDER BY title ASC
     LIMIT 8`
  ).all(q);
}

function listWikiPagesLight() {
  return _getListWikiPagesLightStmt().all().map((row) => {
    let maturity = row.maturity || 0;
    if (maturity === 5 && row.maturity_set_at) {
      const THREE_MONTHS_MS = 3 * 30 * 24 * 60 * 60 * 1000;
      if (Date.now() - new Date(row.maturity_set_at).getTime() > THREE_MONTHS_MS) {
        db.prepare("UPDATE wiki_pages SET maturity = 4, maturity_set_at = NULL WHERE id = ?").run(row.id);
        maturity = 4;
      }
    }
    let imagePaths = (() => { try { return JSON.parse(row.image_paths || "[]"); } catch (_) { return []; } })();
    if (!imagePaths.length && row.image_path) imagePaths = [row.image_path];
    const sfwImagePaths = (() => { try { return JSON.parse(row.sfw_image_paths || "[]"); } catch (_) { return []; } })();
    return {
      id: row.id,
      slug: row.slug || null,
      title: row.title,
      category: row.category,
      tags: row.tags ? JSON.parse(row.tags) : [],
      extraCategories: (() => { try { return JSON.parse(row.extra_categories || "[]"); } catch (_) { return []; } })(),
      meta: (() => { try { return JSON.parse(row.meta || "{}"); } catch (_) { return {}; } })(),
      imagePaths,
      sfwImagePaths,
      views: row.views || 0,
      owned: !!row.owned,
      featured: !!row.featured,
      hasContent: !!row.has_content,
      maturity,
      parody: row.parody || "",
      subParody: row.sub_parody || "",
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      parentId: row.parent_id || null,
      stage: row.stage || 'published',
      publishAt: row.publish_at || null,
      publishedAt: row.published_at || null,
      // Valeurs par défaut fusionnées par mergeUserReactions()
      rating: 0, flame: false, interested: false, hidden: false, readLater: false, practiced: false,
    };
  });
}

// Comptage des tags dans les images galerie sans charger toutes les images.
const _tagImageCountsStmt = db.prepare("SELECT tags FROM gallery_images WHERE tags IS NOT NULL AND tags != '[]'");
function getTagImageCounts() {
  const counts = {};
  _tagImageCountsStmt.all().forEach((row) => {
    let tags;
    try { tags = JSON.parse(row.tags); } catch { return; }
    tags.forEach((t) => { counts[t] = (counts[t] || 0) + 1; });
  });
  return counts;
}

// Pool de pages codex "encore à explorer" pour un profil : jamais notées
// (content_reactions.rating > 0) ni mises en favori. Utilisé par le bouton
// "Explorer l'inconnu" (voir routes/wiki.js) — le filtrage ultra/irréaliste
// (specialTagOf) et blacklist se fait ensuite côté route.
function listUnexploredWikiPages(userId) {
  return db.prepare(
    `SELECT wp.id, wp.tags FROM wiki_pages wp
     WHERE NOT EXISTS (
       SELECT 1 FROM content_reactions cr
       WHERE cr.user_id = ? AND cr.item_type = 'wiki' AND cr.item_id = wp.id AND cr.rating > 0
     )
     AND NOT EXISTS (
       SELECT 1 FROM favorites f
       WHERE f.user_id = ? AND f.item_type = 'wiki' AND f.item_id = wp.id
     )
     AND NOT EXISTS (
       SELECT 1 FROM content_reactions cr2
       WHERE cr2.user_id = ? AND cr2.item_type = 'wiki' AND cr2.item_id = wp.id AND cr2.hidden = 1
     )`
  ).all(userId, userId, userId).map(function(r) {
    let tags = [];
    try { tags = JSON.parse(r.tags || "[]"); } catch (_) {}
    return { id: r.id, tags: tags };
  });
}

function getWikiPage(id) {
  const row = db.prepare("SELECT * FROM wiki_pages WHERE id = ?").get(id);
  if (!row) return null;
  return rowToWikiPage(row);
}

function getWikiPageBySlug(slug) {
  const row = db.prepare("SELECT * FROM wiki_pages WHERE slug = ?").get(slug);
  if (!row) return null;
  return rowToWikiPage(row);
}

function updateWikiPageSlug(id, rawSlug) {
  const base = slugify(rawSlug);
  if (!base) return false;
  let slug = base;
  let n = 2;
  while (true) {
    const conflict = db.prepare("SELECT id FROM wiki_pages WHERE slug = ? AND id != ?").get(slug, id);
    if (!conflict) break;
    slug = base + '-' + n++;
  }
  db.prepare("UPDATE wiki_pages SET slug = ? WHERE id = ?").run(slug, id);
  return slug;
}

function updateWikiPage(id, { title, category, content, tags, imagePaths, sfwImagePaths, owned, meta, extraCategories, parody, subParody, cardSummary, stage, publishAt }) {
  const existing = db.prepare("SELECT image_paths, image_path, sfw_image_paths, card_summary, stage, publish_at FROM wiki_pages WHERE id = ?").get(id);
  if (!existing) return false;
  let finalImagePaths = imagePaths;
  if (finalImagePaths === undefined) {
    finalImagePaths = JSON.parse(existing.image_paths || "[]");
    if (!finalImagePaths.length && existing.image_path) finalImagePaths = [existing.image_path];
  }
  const finalSfwPaths = sfwImagePaths !== undefined ? sfwImagePaths : JSON.parse(existing.sfw_image_paths || "[]");
  const validStages = new Set(['published', 'draft', 'scheduled']);
  const finalStage = stage !== undefined ? (validStages.has(stage) ? stage : existing.stage || 'published') : (existing.stage || 'published');
  const finalPublishAt = finalStage === 'scheduled' && publishAt ? publishAt : (finalStage === 'scheduled' ? (existing.publish_at || null) : null);
  // published_at : on le pose uniquement lors du premier passage à 'published'
  const wasPublished = (existing.stage || 'published') === 'published';
  const nowIso = new Date().toISOString();
  const finalPublishedAt = finalStage === 'published'
    ? (existing.published_at || (wasPublished ? existing.published_at : nowIso) || nowIso)
    : (existing.published_at || null);
  db.prepare(
    `UPDATE wiki_pages SET title = ?, category = ?, content = ?, tags = ?, image_paths = ?, sfw_image_paths = ?, owned = ?, meta = ?, extra_categories = ?, parody = ?, sub_parody = ?, card_summary = ?, stage = ?, publish_at = ?, published_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(title, category, content, JSON.stringify(tags), JSON.stringify(finalImagePaths), JSON.stringify(finalSfwPaths), owned ? 1 : 0, JSON.stringify(meta || {}), JSON.stringify(extraCategories || []), parody || "", subParody || "", cardSummary !== undefined ? (cardSummary || null) : existing.card_summary, finalStage, finalPublishAt, finalPublishedAt, nowIso, id);
  return true;
}

// Publie les articles programmés dont la date est passée. Retourne un tableau {id, title}.
// N'écrase pas updated_at (pas de changement de contenu) mais pose published_at.
function publishScheduledPages() {
  const now = new Date().toISOString();
  const rows = db.prepare(
    `SELECT id, title FROM wiki_pages WHERE stage = 'scheduled' AND publish_at IS NOT NULL AND publish_at <= ?`
  ).all(now);
  if (!rows.length) return [];
  const ph = rows.map(() => '?').join(',');
  db.prepare(
    `UPDATE wiki_pages SET stage = 'published', publish_at = NULL, published_at = COALESCE(published_at, ?) WHERE id IN (${ph})`
  ).run(now, ...rows.map(r => r.id));
  return rows;
}

// Liste admin : brouillons + programmés, triés par updated_at DESC
function listWikiDrafts() {
  return db.prepare(
    `SELECT id, title, slug, category, stage, publish_at, published_at, updated_at, created_at
     FROM wiki_pages WHERE stage IN ('draft','scheduled') ORDER BY updated_at DESC`
  ).all().map(row => ({
    id: row.id,
    title: row.title,
    slug: row.slug || null,
    category: row.category,
    stage: row.stage,
    publishAt: row.publish_at || null,
    publishedAt: row.published_at || null,
    updatedAt: row.updated_at,
    createdAt: row.created_at,
  }));
}

function getWikiSubPages(parentId) {
  const rows = db.prepare(
    `SELECT wp.* FROM wiki_pages wp
     JOIN wiki_page_parents wpp ON wpp.child_id = wp.id
     WHERE wpp.parent_id = ?
     ORDER BY wp.title ASC`
  ).all(parentId);
  return rows.map(rowToWikiPage);
}

// Fiches parentes d'une fiche (0 à 3), dans l'ordre choisi en édition.
function getWikiParents(childId) {
  const ids = db.prepare("SELECT parent_id FROM wiki_page_parents WHERE child_id = ? ORDER BY sort_order ASC").all(childId).map(r => r.parent_id);
  return ids.map(getWikiPage).filter(Boolean);
}

// Remplace la liste des parents d'une fiche (dédoublonnée, sans elle-même,
// 3 max). Garde wiki_pages.parent_id synchronisé sur le 1er parent.
function setWikiParents(childId, parentIds) {
  const clean = [];
  (parentIds || []).forEach((raw) => {
    const pid = Number(raw);
    if (pid && pid !== childId && clean.indexOf(pid) === -1) clean.push(pid);
  });
  const final = clean.slice(0, 3);
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM wiki_page_parents WHERE child_id = ?").run(childId);
    const ins = db.prepare("INSERT INTO wiki_page_parents (child_id, parent_id, sort_order) VALUES (?, ?, ?)");
    final.forEach((pid, i) => ins.run(childId, pid, i));
    db.prepare("UPDATE wiki_pages SET parent_id = ? WHERE id = ?").run(final[0] || null, childId);
  });
  tx();
  return final;
}

// ── Cache SFW images ─────────────────────────────────────────────────────────
// Permet au middleware uploads de vérifier en O(1) si une image est SFW,
// sans requête DB par requête image. Invalidé après chaque save.
let _sfwCache = null;
function getSfwSet() {
  if (_sfwCache) return _sfwCache;
  _sfwCache = new Set();
  const wikiRows = db.prepare("SELECT sfw_image_paths FROM wiki_pages WHERE sfw_image_paths != '[]'").all();
  for (const row of wikiRows) {
    try {
      for (const p of JSON.parse(row.sfw_image_paths || "[]")) {
        _sfwCache.add(p);
        _sfwCache.add(p.replace(/\.[a-zA-Z0-9]+$/, "-thumb.webp"));
      }
    } catch (_) {}
  }
  const galleryRows = db.prepare("SELECT image_paths FROM gallery_images WHERE safe = 1").all();
  for (const row of galleryRows) {
    try {
      for (const p of JSON.parse(row.image_paths || "[]")) {
        _sfwCache.add(p);
        _sfwCache.add(p.replace(/\.[a-zA-Z0-9]+$/, "-thumb.webp"));
      }
    } catch (_) {}
  }
  return _sfwCache;
}
function invalidateSfwSet() { _sfwCache = null; }

// Met à jour uniquement sfw_image_paths sans recharger toute la fiche.
function setWikiPageSfwPaths(id, sfwImagePaths) {
  db.prepare("UPDATE wiki_pages SET sfw_image_paths = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(sfwImagePaths || []), new Date().toISOString(), id);
  _sfwCache = null;
}

function updateWikiCardSummary(wikiPageId, summary) {
  db.prepare("UPDATE wiki_pages SET card_summary = ? WHERE id = ?").run(summary || null, wikiPageId);
}

function reactWikiPage(id, userId, { rating, flame, interested, readLater, hidden, practiced }) {
  setUserReaction(userId, "wiki", id, { rating, flame, interested, readLater, hidden, practiced });
}

function deleteWikiPage(id) {
  db.prepare("DELETE FROM wiki_pages WHERE id = ?").run(id);
}

function getWikiPageLinks(pageId) {
  return db.prepare(
    `SELECT w.id, w.title, w.category, w.slug, w.image_paths FROM wiki_page_links pl
     JOIN wiki_pages w ON w.id = pl.linked_page_id
     WHERE pl.page_id = ? ORDER BY w.title`
  ).all(pageId).map(rowToPageLink);
}

function getWikiBacklinks(pageId) {
  return db.prepare(
    `SELECT w.id, w.title, w.category, w.slug, w.image_paths FROM wiki_page_links pl
     JOIN wiki_pages w ON w.id = pl.page_id
     WHERE pl.linked_page_id = ? ORDER BY w.title`
  ).all(pageId).map(rowToPageLink);
}

function rowToPageLink(row) {
  let imagePaths = [];
  try { imagePaths = JSON.parse(row.image_paths || '[]'); } catch (_) {}
  return { id: row.id, title: row.title, category: row.category, slug: row.slug || null, imagePaths };
}

function addWikiPageLink(pageId, linkedPageId) {
  if (pageId === linkedPageId) return;
  db.prepare("INSERT OR IGNORE INTO wiki_page_links (page_id, linked_page_id) VALUES (?, ?)").run(pageId, linkedPageId);
}

function removeWikiPageLink(pageId, linkedPageId) {
  db.prepare("DELETE FROM wiki_page_links WHERE page_id = ? AND linked_page_id = ?").run(pageId, linkedPageId);
}

// ── Wishlist d'achat (legacy) ─────────────────────────────────────────────────
function getWishlistForPage(userId, wikiPageId) {
  return db.prepare("SELECT link_url FROM wiki_wishlist WHERE user_id=? AND wiki_page_id=?")
    .all(userId, wikiPageId).map(r => r.link_url);
}
function addWishlistItem(userId, wikiPageId, linkUrl) {
  db.prepare("INSERT OR IGNORE INTO wiki_wishlist (user_id, wiki_page_id, link_url) VALUES (?,?,?)")
    .run(userId, wikiPageId, linkUrl);
}
function removeWishlistItem(userId, wikiPageId, linkUrl) {
  db.prepare("DELETE FROM wiki_wishlist WHERE user_id=? AND wiki_page_id=? AND link_url=?")
    .run(userId, wikiPageId, linkUrl);
}

// ── Statut achat par carte (possède / souhaite) ───────────────────────────────
function getBuyStatuses(userId, wikiPageId) {
  const rows = db.prepare("SELECT link_url, status FROM wiki_buy_status WHERE user_id=? AND wiki_page_id=?")
    .all(userId, wikiPageId);
  const out = {};
  rows.forEach(r => { out[r.link_url] = r.status; });
  return out;
}
function setBuyStatus(userId, wikiPageId, linkUrl, status) {
  db.prepare("INSERT OR REPLACE INTO wiki_buy_status (user_id, wiki_page_id, link_url, status) VALUES (?,?,?,?)")
    .run(userId, wikiPageId, linkUrl, status);
}
function clearBuyStatus(userId, wikiPageId, linkUrl) {
  db.prepare("DELETE FROM wiki_buy_status WHERE user_id=? AND wiki_page_id=? AND link_url=?")
    .run(userId, wikiPageId, linkUrl);
}

function getWikiQuestionLinks(wikiPageId) {
  return db.prepare("SELECT section_key, question_id FROM wiki_question_links WHERE wiki_page_id = ? ORDER BY id").all(wikiPageId);
}

function addWikiQuestionLink(wikiPageId, sectionKey, questionId) {
  db.prepare("INSERT OR IGNORE INTO wiki_question_links (wiki_page_id, section_key, question_id) VALUES (?, ?, ?)").run(wikiPageId, sectionKey, questionId);
}

function removeWikiQuestionLink(wikiPageId, sectionKey, questionId) {
  db.prepare("DELETE FROM wiki_question_links WHERE wiki_page_id = ? AND section_key = ? AND question_id = ?").run(wikiPageId, sectionKey, questionId);
}

// Sens inverse : depuis une question du quizz, quelles pages wiki y sont liées.
function getPagesForQuestion(sectionKey, questionId) {
  return db.prepare(`
    SELECT wp.id, wp.title, wp.category
    FROM wiki_question_links wql
    JOIN wiki_pages wp ON wp.id = wql.wiki_page_id
    WHERE wql.section_key = ? AND wql.question_id = ?
    ORDER BY wp.title COLLATE NOCASE
  `).all(sectionKey, questionId);
}

function incrementWikiViews(id, userId) {
  db.prepare("UPDATE wiki_pages SET views = views + 1 WHERE id = ?").run(id);
  db.prepare("INSERT INTO wiki_page_views (page_id, user_id, created_at) VALUES (?, ?, ?)").run(id, userId || null, new Date().toISOString());
}

function logGalleryView(galleryId, userId) {
  db.prepare("INSERT INTO gallery_views (gallery_id, user_id, created_at) VALUES (?, ?, ?)").run(galleryId, userId || null, new Date().toISOString());
}

function logBdView(bookId, userId) {
  db.prepare("INSERT INTO bd_views (book_id, user_id, created_at) VALUES (?, ?, ?)").run(bookId, userId || null, new Date().toISOString());
}

function getUserDetail(id) {
  const user = getUserById(id);
  if (!user) return null;
  const favorites = db.prepare(
    `SELECT f.item_type, f.item_id, f.created_at,
       COALESCE(wp.title, gi.title, bb.title, '') AS title,
       wp.image_paths AS wiki_img, wp.category AS wiki_category,
       gi.image_paths AS gal_img,
       bb.image_paths AS bd_img
     FROM favorites f
     LEFT JOIN wiki_pages wp ON f.item_type = 'wiki' AND f.item_id = wp.id
     LEFT JOIN gallery_images gi ON f.item_type = 'gallery' AND f.item_id = gi.id
     LEFT JOIN bd_books bb ON f.item_type = 'bd' AND f.item_id = bb.id
     WHERE f.user_id = ? ORDER BY f.id DESC`
  ).all(id).map(function(r) {
    const wikiImgs = r.wiki_img ? (function(){ try { return JSON.parse(r.wiki_img); } catch(_){ return []; } })() : [];
    const galImgs  = r.gal_img  ? (function(){ try { return JSON.parse(r.gal_img);  } catch(_){ return []; } })() : [];
    const bdImgs   = r.bd_img   ? (function(){ try { return JSON.parse(r.bd_img);   } catch(_){ return []; } })() : [];
    const coverImg = r.item_type === "wiki" ? wikiImgs[0] : r.item_type === "gallery" ? galImgs[0] : bdImgs[0];
    return {
      itemType: r.item_type,
      itemId:   r.item_id,
      createdAt: r.created_at,
      title:    r.title || "",
      coverImg: coverImg || null,
      category: r.wiki_category || null,
    };
  });
  const notes = db.prepare(
    `SELECT wpun.page_id, wpun.content, wpun.updated_at, wp.title
     FROM wiki_page_user_notes wpun JOIN wiki_pages wp ON wp.id = wpun.page_id
     WHERE wpun.user_id = ? AND wpun.content != ''
     ORDER BY wpun.updated_at DESC`
  ).all(id).map(function(r) {
    return { pageId: r.page_id, title: r.title, content: r.content, updatedAt: r.updated_at };
  });
  const recentWikiViews = db.prepare(
    `SELECT wpv.created_at, wp.id AS page_id, wp.title
     FROM wiki_page_views wpv JOIN wiki_pages wp ON wp.id = wpv.page_id
     WHERE wpv.user_id = ? ORDER BY wpv.id DESC LIMIT 30`
  ).all(id).map(function(r) {
    return { createdAt: r.created_at, pageId: r.page_id, title: r.title };
  });
  // Top wiki pages by view count for this user
  const wikiViewCounts = db.prepare(
    `SELECT wp.id AS page_id, wp.title, COUNT(*) AS view_count
     FROM wiki_page_views wpv JOIN wiki_pages wp ON wp.id = wpv.page_id
     WHERE wpv.user_id = ? GROUP BY wpv.page_id ORDER BY view_count DESC LIMIT 20`
  ).all(id).map(function(r) {
    return { pageId: r.page_id, title: r.title, viewCount: r.view_count };
  });
  const recentGalViews = db.prepare(
    `SELECT gv.created_at, gi.id AS gallery_id, gi.title, gi.image_paths
     FROM gallery_views gv JOIN gallery_images gi ON gi.id = gv.gallery_id
     WHERE gv.user_id = ? ORDER BY gv.id DESC LIMIT 30`
  ).all(id).map(function(r) {
    const paths = JSON.parse(r.image_paths || '[]');
    return { createdAt: r.created_at, galleryId: r.gallery_id, title: r.title, imagePath: paths[0] || null };
  });
  // Top gallery items by view count for this user
  const galViewCounts = db.prepare(
    `SELECT gi.id AS gallery_id, gi.title, COUNT(*) AS view_count
     FROM gallery_views gv JOIN gallery_images gi ON gi.id = gv.gallery_id
     WHERE gv.user_id = ? GROUP BY gv.gallery_id ORDER BY view_count DESC LIMIT 20`
  ).all(id).map(function(r) {
    return { galleryId: r.gallery_id, title: r.title, viewCount: r.view_count };
  });
  const recentBdViews = db.prepare(
    `SELECT bv.created_at, bb.id AS book_id, bb.title
     FROM bd_views bv JOIN bd_books bb ON bb.id = bv.book_id
     WHERE bv.user_id = ? ORDER BY bv.id DESC LIMIT 30`
  ).all(id).map(function(r) {
    return { createdAt: r.created_at, bookId: r.book_id, title: r.title };
  });
  const bdViewCounts = db.prepare(
    `SELECT bb.id AS book_id, bb.title, COUNT(*) AS view_count
     FROM bd_views bv JOIN bd_books bb ON bb.id = bv.book_id
     WHERE bv.user_id = ? GROUP BY bv.book_id ORDER BY view_count DESC LIMIT 20`
  ).all(id).map(function(r) {
    return { bookId: r.book_id, title: r.title, viewCount: r.view_count };
  });
  return { user, favorites, notes, recentWikiViews, wikiViewCounts, recentGalViews, galViewCounts, recentBdViews, bdViewCounts };
}

function getImageLinks(src) {
  return db.prepare(
    `SELECT w.id, w.title, w.category FROM wiki_image_links il
     JOIN wiki_pages w ON w.id = il.page_id
     WHERE il.src = ? ORDER BY w.title`
  ).all(src);
}

function addImageLink(src, pageId) {
  db.prepare("INSERT OR IGNORE INTO wiki_image_links (src, page_id) VALUES (?, ?)").run(src, pageId);
}

function removeImageLink(src, pageId) {
  db.prepare("DELETE FROM wiki_image_links WHERE src = ? AND page_id = ?").run(src, pageId);
}

function rowToBdBook(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description || "",
    tags: JSON.parse(row.tags || "[]"),
    imagePaths: JSON.parse(row.image_paths || "[]"),
    // rating/flame/interested : desormais propres a chaque profil (comme
    // wiki/galerie), et non plus une valeur unique partagee sur la ligne.
    // Valeurs par defaut ici ; fusionnees avec la reaction du visiteur par
    // les routes via mergeUserReactions()/getUserReaction().
    rating: 0,
    flame: false,
    interested: false,
    langue: row.langue || "",
    parody: row.parody || "",
    subParody: row.sub_parody || "",
    protagonistIds: (() => { try { return JSON.parse(row.protagonist_ids || "[]"); } catch (_) { return []; } })(),
    chapters: (() => { try { return JSON.parse(row.chapters || "[]"); } catch (_) { return []; } })(),
    categories: (() => { try { return JSON.parse(row.categories || "[]"); } catch (_) { return []; } })(),
    author: row.author || "",
    coverPath: row.cover_path || "",
    finition: Number(row.finition) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function listBdBooks() {
  return db.prepare("SELECT * FROM bd_books ORDER BY updated_at DESC").all().map(rowToBdBook);
}

function getBdBook(id) {
  const row = db.prepare("SELECT * FROM bd_books WHERE id = ?").get(id);
  return row ? rowToBdBook(row) : null;
}

function insertBdBook({ title, description, tags, imagePaths, langue, parody, subParody, protagonistIds, chapters, categories, author, coverPath, finition }) {
  const now = new Date().toISOString();
  const info = db.prepare(
    `INSERT INTO bd_books (title, description, tags, image_paths, langue, parody, sub_parody, protagonist_ids, chapters, categories, author, cover_path, finition, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(title, description, JSON.stringify(tags || []), JSON.stringify(imagePaths || []), langue || "", parody || "", subParody || "", JSON.stringify(protagonistIds || []), JSON.stringify(chapters || []), JSON.stringify(categories || []), author || "", coverPath || "", finition || 0, now, now);
  return info.lastInsertRowid;
}

function updateBdBook(id, { title, description, tags, imagePaths, langue, parody, subParody, protagonistIds, chapters, categories, author, coverPath, finition }) {
  const newPaths = imagePaths || [];
  // Une page retirée (checkbox "Supprimer cette page", voir bd-form.ejs)
  // n'a plus lieu d'avoir une réaction en base, pour aucun profil — sinon
  // la ligne reste orpheline indéfiniment (page_src ne pointe plus vers
  // rien dans le livre).
  const existing = db.prepare("SELECT image_paths FROM bd_books WHERE id = ?").get(id);
  if (existing) {
    let oldPaths = [];
    try { oldPaths = JSON.parse(existing.image_paths || "[]"); } catch (_) {}
    const newSet = new Set(newPaths);
    oldPaths.filter((p) => !newSet.has(p)).forEach((src) => {
      db.prepare("DELETE FROM bd_page_reactions WHERE book_id = ? AND page_src = ?").run(id, src);
    });
  }
  db.prepare(
    `UPDATE bd_books SET title = ?, description = ?, tags = ?, image_paths = ?, langue = ?, parody = ?, sub_parody = ?, protagonist_ids = ?, chapters = ?, categories = ?, author = ?, cover_path = ?, finition = ?, updated_at = ? WHERE id = ?`
  ).run(title, description, JSON.stringify(tags || []), JSON.stringify(newPaths), langue || "", parody || "", subParody || "", JSON.stringify(protagonistIds || []), JSON.stringify(chapters || []), JSON.stringify(categories || []), author || "", coverPath || "", finition || 0, new Date().toISOString(), id);
}

function deleteBdBook(id) {
  db.prepare("DELETE FROM bd_page_reactions WHERE book_id = ?").run(id);
  db.prepare("DELETE FROM bd_books WHERE id = ?").run(id);
}

function reactBdBook(id, userId, { rating, flame, interested, hidden }) {
  setUserReaction(userId, "bd", id, { rating, flame, interested, hidden });
}

// { pageIndex: { rating, flame, hidden } } pour un profil donné, indexé par
// POSITION actuelle dans book.imagePaths (pratique pour le lecteur) mais
// stocké en base par chemin d'image (page_src, stable) — voir le
// commentaire sur la table plus haut.
function getBdPageReactionsMap(userId, book) {
  if (!userId || !book) return {};
  const rows = db.prepare(
    "SELECT page_src, rating, flame, hidden FROM bd_page_reactions WHERE user_id = ? AND book_id = ?"
  ).all(userId, book.id);
  const bySrc = {};
  rows.forEach((r) => { bySrc[r.page_src] = { rating: r.rating, flame: !!r.flame, hidden: !!r.hidden }; });
  const map = {};
  book.imagePaths.forEach((src, i) => { if (bySrc[src]) map[i] = bySrc[src]; });
  return map;
}

function reactBdPage(book, pageIndex, userId, { rating, flame, hidden }) {
  const src = book.imagePaths[pageIndex];
  if (!src) return null;
  const current = db.prepare(
    "SELECT rating, flame, hidden FROM bd_page_reactions WHERE user_id = ? AND book_id = ? AND page_src = ?"
  ).get(userId, book.id, src) || { rating: 0, flame: 0, hidden: 0 };
  const r = rating !== undefined ? Math.max(0, Math.min(5, Number(rating) || 0)) : current.rating;
  const f = flame !== undefined ? !!flame : !!current.flame;
  const h = hidden !== undefined ? !!hidden : !!current.hidden;
  db.prepare(
    `INSERT INTO bd_page_reactions (user_id, book_id, page_src, rating, flame, hidden, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, book_id, page_src) DO UPDATE SET
       rating = excluded.rating, flame = excluded.flame, hidden = excluded.hidden, updated_at = excluded.updated_at`
  ).run(userId, book.id, src, r, f ? 1 : 0, h ? 1 : 0, new Date().toISOString());

  // Agrégat livre entier dérivé des pages (voir commentaire sur la table
  // plus haut) : ne touche jamais "interested" ni le "hidden" livre entier,
  // qui restent gérés indépendamment au niveau du livre. Le favori (🔖,
  // distinct du j'adore par page) suit le même principe : le livre reste
  // en favoris tant qu'au moins une de ses pages est aimée.
  const agg = db.prepare(
    "SELECT MAX(rating) AS maxRating, MAX(flame) AS anyFlame FROM bd_page_reactions WHERE user_id = ? AND book_id = ?"
  ).get(userId, book.id);
  setUserReaction(userId, "bd", book.id, { rating: agg.maxRating || 0, flame: !!agg.anyFlame });
  if (agg.anyFlame) addFavorite(userId, "bd", book.id);
  else removeFavorite(userId, "bd", book.id);

  return { rating: r, flame: f, hidden: h };
}

// Pages masquées individuellement, tous livres confondus, pour /favoris/masques.
// La page a pu être retirée du livre depuis (voir updateBdBook, qui purge
// alors sa réaction) : indexOf renvoie -1 dans ce cas, filtré ci-dessous.
function listHiddenBdPages(userId) {
  if (!userId) return [];
  const rows = db.prepare(
    `SELECT bpr.page_src, bb.id AS book_id, bb.title, bb.image_paths
     FROM bd_page_reactions bpr JOIN bd_books bb ON bb.id = bpr.book_id
     WHERE bpr.user_id = ? AND bpr.hidden = 1
     ORDER BY bpr.updated_at DESC`
  ).all(userId);
  return rows.map((r) => {
    let paths = [];
    try { paths = JSON.parse(r.image_paths || "[]"); } catch (_) {}
    const pageIndex = paths.indexOf(r.page_src);
    return pageIndex === -1 ? null : { bookId: r.book_id, pageIndex, bookTitle: r.title };
  }).filter(Boolean);
}

function rowToGalleryImage(row) {
  let imagePaths = [];
  try { imagePaths = JSON.parse(row.image_paths || "[]"); } catch (_) {}
  if (!imagePaths.length && row.filename) imagePaths = [row.filename];
  return {
    id: row.id,
    filename: imagePaths[0] || row.filename,
    imagePaths,
    title: row.title || "",
    category: row.category || "",
    tags: (() => { try { return JSON.parse(row.tags || "[]"); } catch(_) { return []; } })(),
    notes: row.notes || "",
    author: row.author || "",
    parody: row.parody || "",
    subParody: row.sub_parody || "",
    // rating/flame/interested : propres a chaque profil, voir content_reactions
    // (memes remarques que rowToWikiPage ci-dessus).
    rating: 0,
    flame: false,
    interested: false,
    wikiPageId: row.wiki_page_id || null,
    wikiSynced: !!row.wiki_synced,
    titleVisible: !!row.title_visible,
    processed: !!row.processed,
    featured: !!row.featured,
    protagonistIds: (() => { try { return JSON.parse(row.protagonist_ids || "[]"); } catch(_) { return []; } })(),
    protagonistEvos: (() => { try { return JSON.parse(row.protagonist_evos || "{}"); } catch(_) { return {}; } })(),
    aiSuspected: !!row.ai_suspected,
    safe: !!row.safe,
    rarity: row.rarity || 'common',
    lootboxExcluded: !!row.lootbox_excluded,
    isBanner: !!row.is_banner,
    bannerPanX: typeof row.banner_pan_x === 'number' ? row.banner_pan_x : 0.5,
    bannerPanY: typeof row.banner_pan_y === 'number' ? row.banner_pan_y : 0.5,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function listGalleryImages() {
  return db.prepare("SELECT * FROM gallery_images ORDER BY created_at DESC").all().map(rowToGalleryImage);
}

// Pool d'images "encore à explorer" pour un profil : jamais notées ni mises
// en favori. Utilisé par le bouton "Explorer l'inconnu" (voir
// routes/gallery.js) — le filtrage ultra/irréaliste (specialTagOf) et
// blacklist se fait ensuite côté route.
function listUnexploredGalleryImages(userId) {
  return db.prepare(
    `SELECT gi.id, gi.tags FROM gallery_images gi
     WHERE NOT EXISTS (
       SELECT 1 FROM content_reactions cr
       WHERE cr.user_id = ? AND cr.item_type = 'gallery' AND cr.item_id = gi.id AND cr.rating > 0
     )
     AND NOT EXISTS (
       SELECT 1 FROM favorites f
       WHERE f.user_id = ? AND f.item_type = 'gallery' AND f.item_id = gi.id
     )
     AND NOT EXISTS (
       SELECT 1 FROM content_reactions cr2
       WHERE cr2.user_id = ? AND cr2.item_type = 'gallery' AND cr2.item_id = gi.id AND cr2.hidden = 1
     )`
  ).all(userId, userId, userId).map(function(r) {
    let tags = [];
    try { tags = JSON.parse(r.tags || "[]"); } catch (_) {}
    return { id: r.id, tags: tags };
  });
}

function getGalleryImage(id) {
  const row = db.prepare("SELECT * FROM gallery_images WHERE id = ?").get(id);
  return row ? rowToGalleryImage(row) : null;
}

function insertGalleryImage({ imagePaths, title, titleVisible, tags, notes, category, wikiPageId, author, parody, subParody, protagonistIds }) {
  const now = new Date().toISOString();
  const paths = imagePaths || [];
  const info = db.prepare(
    `INSERT INTO gallery_images (filename, image_paths, title, title_visible, tags, notes, category, wiki_page_id, author, parody, sub_parody, protagonist_ids, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(paths[0] || "", JSON.stringify(paths), title || "", titleVisible ? 1 : 0, JSON.stringify(tags || []), notes || "", category || "", wikiPageId || null, author || "", parody || "", subParody || "", JSON.stringify(protagonistIds || []), now, now);
  return info.lastInsertRowid;
}

// Marque une fiche comme gérée par la synchro codex (voir syncPageGalleryImages) :
// seules ces fiches sont recréées/supprimées automatiquement, jamais une
// fiche liée à la main depuis le formulaire d'upload de la Galerie.
function setGalleryImageWikiSynced(id, synced) {
  db.prepare("UPDATE gallery_images SET wiki_synced = ? WHERE id = ?").run(synced ? 1 : 0, id);
}

function updateGalleryImage(id, updates) {
  const row = db.prepare("SELECT * FROM gallery_images WHERE id = ?").get(id);
  if (!row) return false;
  const img = rowToGalleryImage(row);
  // Chaque champ utilise la valeur fournie, sinon conserve la valeur existante.
  const u = updates || {};
  const title          = u.title          !== undefined ? (u.title          || "")  : img.title;
  const titleVisible   = u.titleVisible   !== undefined ? u.titleVisible             : img.titleVisible;
  const category       = u.category       !== undefined ? (u.category       || "")  : img.category;
  const tags           = u.tags           !== undefined ? (u.tags           || [])  : img.tags;
  const notes          = u.notes          !== undefined ? (u.notes          || "")  : img.notes;
  const author         = u.author         !== undefined ? (u.author         || "")  : img.author;
  const parody         = u.parody         !== undefined ? (u.parody         || "")  : img.parody;
  const subParody      = u.subParody      !== undefined ? (u.subParody      || "")  : img.subParody;
  const protagonistIds = u.protagonistIds !== undefined ? (u.protagonistIds || [])  : img.protagonistIds;
  const wikiPageId     = u.wikiPageId     !== undefined ? u.wikiPageId               : img.wikiPageId;
  let imagePaths       = u.imagePaths     !== undefined ? u.imagePaths               : img.imagePaths;
  const safe           = u.safe           !== undefined ? u.safe                     : img.safe;
  db.prepare(
    `UPDATE gallery_images SET title = ?, title_visible = ?, category = ?, tags = ?, notes = ?, filename = ?, image_paths = ?, wiki_page_id = ?, author = ?, parody = ?, sub_parody = ?, protagonist_ids = ?, safe = ?, updated_at = ?
     WHERE id = ?`
  ).run(title, titleVisible ? 1 : 0, category, JSON.stringify(tags), notes, imagePaths[0] || "", JSON.stringify(imagePaths), wikiPageId || null, author, parody, subParody, JSON.stringify(protagonistIds), safe ? 1 : 0, new Date().toISOString(), id);
  return true;
}

function reactGalleryImage(id, userId, { rating, flame, interested, hidden }) {
  setUserReaction(userId, "gallery", id, { rating, flame, interested, hidden });
}

function deleteGalleryImage(id) {
  // Foreign keys SQLite non activées (pas de PRAGMA foreign_keys) : nettoyage
  // manuel des tables qui référencent une image par id, sinon lignes orphelines.
  db.prepare("DELETE FROM collection_items WHERE gallery_id = ?").run(id);
  db.prepare("DELETE FROM image_series_members WHERE gallery_id = ?").run(id);
  db.prepare("DELETE FROM gallery_images WHERE id = ?").run(id);
}

function listGalleryAuthors() {
  return db.prepare("SELECT DISTINCT author FROM gallery_images WHERE author != '' ORDER BY author COLLATE NOCASE").all().map(r => r.author);
}
function listGalleryParodies() {
  return db.prepare("SELECT DISTINCT parody FROM gallery_images WHERE parody != '' ORDER BY parody COLLATE NOCASE").all().map(r => r.parody);
}
function listAllParodies() {
  const set = new Set();
  [
    "SELECT DISTINCT parody FROM gallery_images WHERE parody != ''",
    "SELECT DISTINCT parody FROM bd_books WHERE parody != ''",
    "SELECT DISTINCT parody FROM nouvelles WHERE parody != ''",
    "SELECT DISTINCT parody FROM wiki_pages WHERE parody != ''",
    "SELECT DISTINCT parody FROM protagonistes WHERE parody != ''",
  ].forEach(q => db.prepare(q).all().forEach(r => set.add(r.parody)));
  return [...set].sort((a, b) => a.localeCompare(b, "fr", { sensitivity: "base" }));
}

function listBdAuthors() {
  return db.prepare("SELECT DISTINCT author FROM bd_books WHERE author != '' ORDER BY author COLLATE NOCASE").all().map(r => r.author);
}

function listAllSubParodies(mainParody, q) {
  var set = new Set();
  [
    "SELECT DISTINCT sub_parody FROM gallery_images WHERE parody = ? AND sub_parody != ''",
    "SELECT DISTINCT sub_parody FROM bd_books WHERE parody = ? AND sub_parody != ''",
    "SELECT DISTINCT sub_parody FROM nouvelles WHERE parody = ? AND sub_parody != ''",
    "SELECT DISTINCT sub_parody FROM wiki_pages WHERE parody = ? AND sub_parody != ''",
    "SELECT DISTINCT sub_parody FROM protagonistes WHERE parody = ? AND sub_parody != ''",
  ].forEach(function(sql) { db.prepare(sql).all(mainParody).forEach(function(r) { set.add(r.sub_parody); }); });
  var subs = Array.from(set).sort(function(a, b) { return a.localeCompare(b, 'fr', { sensitivity: 'base' }); });
  if (q) { var ql = q.toLowerCase(); subs = subs.filter(function(s) { return s.toLowerCase().indexOf(ql) !== -1; }); }
  return subs;
}

function listAllParodiesWithCounts() {
  var tables = [
    { name: 'gallery',      table: 'gallery_images' },
    { name: 'bd',           table: 'bd_books'       },
    { name: 'nouvelles',    table: 'nouvelles'      },
    { name: 'wiki',         table: 'wiki_pages'     },
    { name: 'protagonistes',table: 'protagonistes'  },
  ];
  var mainMap = new Map();
  tables.forEach(function(entry) {
    db.prepare("SELECT parody, sub_parody, COUNT(*) as n FROM " + entry.table + " WHERE parody != '' GROUP BY parody, sub_parody").all().forEach(function(r) {
      if (!mainMap.has(r.parody)) {
        mainMap.set(r.parody, { counts: { gallery:0, bd:0, nouvelles:0, wiki:0, protagonistes:0, total:0 }, subs: new Map() });
      }
      var main = mainMap.get(r.parody);
      main.counts[entry.name] = (main.counts[entry.name] || 0) + r.n;
      main.counts.total += r.n;
      if (r.sub_parody) {
        if (!main.subs.has(r.sub_parody)) main.subs.set(r.sub_parody, { gallery:0, bd:0, nouvelles:0, wiki:0, protagonistes:0, total:0 });
        var sub = main.subs.get(r.sub_parody);
        sub[entry.name] = (sub[entry.name] || 0) + r.n;
        sub.total += r.n;
      }
    });
  });
  return Array.from(mainMap.entries())
    .sort(function(a, b) { return a[0].localeCompare(b[0], 'fr', { sensitivity: 'base' }); })
    .map(function(entry) {
      return {
        parody: entry[0],
        counts: entry[1].counts,
        subs: Array.from(entry[1].subs.entries())
          .sort(function(a, b) { return a[0].localeCompare(b[0], 'fr', { sensitivity: 'base' }); })
          .map(function(s) { return { sub: s[0], counts: s[1] }; }),
      };
    });
}

function getContentByParody(parody, subParody) {
  var sf = subParody ? " AND sub_parody = ?" : "";
  function q(sql) { return subParody ? db.prepare(sql + sf).all(parody, subParody) : db.prepare(sql + sf).all(parody); }
  var gallery = q("SELECT * FROM gallery_images WHERE parody = ? ORDER BY created_at DESC").map(rowToGalleryImage);
  var bd = q("SELECT id, title, image_paths, sub_parody FROM bd_books WHERE parody = ? ORDER BY updated_at DESC").map(function(r) {
    try { r.image_paths = JSON.parse(r.image_paths || "[]"); } catch(_) { r.image_paths = []; }
    return r;
  });
  var nouvelles = q("SELECT id, title, summary, author, word_count, sub_parody FROM nouvelles WHERE parody = ? ORDER BY updated_at DESC");
  var wiki = q("SELECT id, title, category, image_paths, sub_parody FROM wiki_pages WHERE parody = ? ORDER BY updated_at DESC").map(function(r) {
    try { r.image_paths = JSON.parse(r.image_paths || "[]"); } catch(_) { r.image_paths = []; }
    return r;
  });
  var protagonistes = q("SELECT id, name, description, sub_parody, image_path, gender, nature FROM protagonistes WHERE parody = ? ORDER BY name COLLATE NOCASE");
  return { gallery, bd, nouvelles, wiki, protagonistes };
}

function updateGalleryImageMeta(id, { tags, author, parody, subParody, title, notes, processed, protagonistIds, protagonistEvos, aiSuspected } = {}) {
  const sets = ["updated_at = ?"];
  const params = [new Date().toISOString()];
  // Chaque champ n'est mis à jour QUE s'il est explicitement fourni — évite
  // d'écraser des données existantes quand seul un sous-ensemble est passé
  // (ex : POST /processed qui ne passe que { processed } ne doit pas vider les tags).
  if (tags          !== undefined) { sets.unshift("tags = ?");        params.unshift(JSON.stringify(tags || [])); }
  if (author        !== undefined) { sets.unshift("author = ?");      params.unshift(author || ""); }
  if (parody        !== undefined) { sets.unshift("parody = ?");      params.unshift(parody || ""); }
  if (subParody     !== undefined) { sets.unshift("sub_parody = ?");  params.unshift(subParody || ""); }
  if (title          !== undefined) { sets.splice(sets.length - 1, 0, "title = ?");           params.splice(params.length - 1, 0, title); }
  if (notes          !== undefined) { sets.splice(sets.length - 1, 0, "notes = ?");           params.splice(params.length - 1, 0, notes); }
  if (typeof processed === "number") { sets.splice(sets.length - 1, 0, "processed = ?");      params.splice(params.length - 1, 0, processed); }
  if (protagonistIds !== undefined) { sets.splice(sets.length - 1, 0, "protagonist_ids = ?"); params.splice(params.length - 1, 0, JSON.stringify(protagonistIds || [])); }
  if (protagonistEvos !== undefined) { sets.splice(sets.length - 1, 0, "protagonist_evos = ?"); params.splice(params.length - 1, 0, JSON.stringify(protagonistEvos || {})); }
  if (typeof aiSuspected === "boolean") { sets.splice(sets.length - 1, 0, "ai_suspected = ?"); params.splice(params.length - 1, 0, aiSuspected ? 1 : 0); }
  params.push(id);
  db.prepare(`UPDATE gallery_images SET ${sets.join(", ")} WHERE id = ?`).run(...params);
  return true;
}

// ── Tag metadata ──────────────────────────────────────────────────────────
const VALID_TAG_TYPES = new Set(["normal", "ultra", "irrealiste"]);

function getValidTagCategories() {
  try {
    const rows = db.prepare("SELECT key FROM tag_categories").all();
    return new Set(rows.map(r => r.key));
  } catch (_) { return new Set(["objet","femme","homme","rapport","lieu","relation","autre"]); }
}
function getValidTagSubcategories(categoryKey) {
  try {
    const rows = categoryKey
      ? db.prepare("SELECT key FROM tag_subcategories WHERE category_key=?").all(categoryKey)
      : db.prepare("SELECT DISTINCT key FROM tag_subcategories").all();
    return new Set([...rows.map(r => r.key), ""]);
  } catch (_) { return new Set(["physique","ethnie","fantastique","vetements",""]); }
}

function getAllCategories() {
  return db.prepare("SELECT key, label, has_subcats, sort_order FROM tag_categories ORDER BY sort_order, key").all();
}
// Retourne {categoryKey: [{key, label, sort_order}]}
function getAllSubcategoriesByCategory() {
  const rows = db.prepare("SELECT key, category_key, label, sort_order FROM tag_subcategories ORDER BY category_key, sort_order, label").all();
  const result = {};
  rows.forEach(r => {
    if (!result[r.category_key]) result[r.category_key] = [];
    result[r.category_key].push({ key: r.key, label: r.label, sort_order: r.sort_order });
  });
  return result;
}
// Retourne les catégories avec leurs sous-catégories intégrées
function getAllCategoriesWithSubs() {
  const cats = getAllCategories();
  const subsMap = getAllSubcategoriesByCategory();
  return cats.map(c => Object.assign({}, c, { subcategories: subsMap[c.key] || [] }));
}
// Tags déjà classés, regroupés par catégorie (et sous-catégorie pour
// Femme/Homme) — alimente le sélecteur de tags guidé (Images/BD/Histoires,
// voir partials/cat-tags-widget). Les tags remontés viennent de tout le
// site (wiki/galerie/bd/nouvelles), comme pour la page /tags.
function getTagsGroupedByCategory() {
  const cats = getAllCategoriesWithSubs();
  const result = {};
  cats.forEach((c) => {
    result[c.key] = { label: c.label, hasSubcats: !!c.has_subcats, subcategories: c.subcategories, tags: [] };
  });
  db.prepare("SELECT tag, category, subcategory FROM tag_meta").all().forEach((r) => {
    const cat = r.category || "autre";
    if (!result[cat]) result[cat] = { label: cat, hasSubcats: false, subcategories: [], tags: [] };
    result[cat].tags.push({ tag: r.tag, subcategory: r.subcategory || "" });
  });
  return result;
}
// Regroupe une liste de tags déjà connue (ex. les tags utilisés dans la
// galerie, la BD ou les histoires) par catégorie puis sous-catégorie —
// alimente l'affichage "classé par catégorie" des volets de filtre publics.
// Ne retourne que les catégories ayant au moins un tag dans la liste
// fournie, dans l'ordre de tri des catégories (tag_categories.sort_order).
function groupTagListByCategory(tagList) {
  const cats = getAllCategoriesWithSubs();
  const catOf = getAllTagCategories();
  const subOf = getAllTagSubcategories();
  const byKey = {};
  cats.forEach((c) => {
    byKey[c.key] = { key: c.key, label: c.label, hasSubcats: !!c.has_subcats, subcategories: c.subcategories, tags: [] };
  });
  (tagList || []).forEach((t) => {
    const cat = catOf[t] || "autre";
    if (!byKey[cat]) byKey[cat] = { key: cat, label: cat, hasSubcats: false, subcategories: [], tags: [] };
    byKey[cat].tags.push({ tag: t, subcategory: subOf[t] || "" });
  });
  const extraKeys = Object.keys(byKey).filter((k) => !cats.some((c) => c.key === k));
  return cats.map((c) => byKey[c.key]).concat(extraKeys.map((k) => byKey[k])).filter((g) => g.tags.length > 0);
}
function getAllSubcategoriesList(categoryKey) {
  if (categoryKey) {
    return db.prepare("SELECT key, label, sort_order FROM tag_subcategories WHERE category_key=? ORDER BY sort_order, label").all(categoryKey);
  }
  return db.prepare("SELECT key, category_key, label, sort_order FROM tag_subcategories ORDER BY category_key, sort_order, label").all();
}
function createCategory(key, label, has_subcats) {
  const k = String(key || "").toLowerCase().trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!k) return false;
  const n = db.prepare("SELECT MAX(sort_order) as m FROM tag_categories").get().m || 0;
  db.prepare("INSERT OR IGNORE INTO tag_categories (key, label, has_subcats, sort_order) VALUES (?,?,?,?)").run(k, String(label||k), has_subcats ? 1 : 0, n + 1);
  return k;
}
function updateCategory(key, label, has_subcats) {
  db.prepare("UPDATE tag_categories SET label=?, has_subcats=? WHERE key=?").run(String(label||key), has_subcats ? 1 : 0, key);
}
function deleteCategory(key) {
  if (key === 'autre') return false;
  const used = db.prepare("SELECT COUNT(*) as n FROM tag_meta WHERE category=?").get(key);
  if (used && used.n > 0) return false;
  db.prepare("DELETE FROM tag_categories WHERE key=?").run(key);
  db.prepare("DELETE FROM tag_subcategories WHERE category_key=?").run(key);
  return true;
}
function createSubcategoryEntry(key, label, categoryKey) {
  const k = String(key || "").toLowerCase().trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!k || !categoryKey) return false;
  const n = (db.prepare("SELECT MAX(sort_order) as m FROM tag_subcategories WHERE category_key=?").get(categoryKey).m || 0);
  db.prepare("INSERT OR IGNORE INTO tag_subcategories (key, category_key, label, sort_order) VALUES (?,?,?,?)").run(k, categoryKey, String(label||k), n + 1);
  return k;
}
function updateSubcategoryEntry(key, categoryKey, label) {
  db.prepare("UPDATE tag_subcategories SET label=? WHERE key=? AND category_key=?").run(String(label||key), key, categoryKey);
}
function deleteSubcategoryEntry(key, categoryKey) {
  const used = db.prepare("SELECT COUNT(*) as n FROM tag_meta WHERE subcategory=? AND category=?").get(key, categoryKey);
  if (used && used.n > 0) return false;
  db.prepare("DELETE FROM tag_subcategories WHERE key=? AND category_key=?").run(key, categoryKey);
  return true;
}
// Migration : les tags en type "fantaisie" rejoignent "irrealiste"
try { db.exec("UPDATE tag_meta SET type='irrealiste' WHERE type='fantaisie'"); } catch (_) {}

function getAllTagMeta() {
  const rows = db.prepare("SELECT tag, type FROM tag_meta").all();
  const result = {};
  rows.forEach((r) => { result[r.tag] = r.type; });
  return result;
}

function getAllTagCategories() {
  const rows = db.prepare("SELECT tag, category FROM tag_meta").all();
  const result = {};
  rows.forEach((r) => { result[r.tag] = r.category || "autre"; });
  return result;
}

function getAllTagParents() {
  const rows = db.prepare("SELECT tag, parent FROM tag_meta WHERE parent != ''").all();
  const result = {};
  rows.forEach((r) => { result[r.tag] = r.parent; });
  return result;
}

function normalizeTagStr(t) {
  return String(t || "").toLowerCase().trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

const INHERITED_TYPES = new Set(["ultra", "irrealiste"]);

function setTagParent(tag, parent) {
  const t = normalizeTagStr(tag);
  const p = normalizeTagStr(parent);
  if (!t) return;
  db.prepare("INSERT INTO tag_meta (tag, type, category, parent) VALUES (?, 'normal', 'autre', ?) ON CONFLICT(tag) DO UPDATE SET parent = excluded.parent").run(t, p);
  // Héritage du type : si le parent est ultra/irréaliste, le sous-tag l'est forcément aussi
  if (p) {
    const parentMeta = db.prepare("SELECT type FROM tag_meta WHERE tag=?").get(p);
    if (parentMeta && INHERITED_TYPES.has(parentMeta.type)) {
      db.prepare("UPDATE tag_meta SET type=? WHERE tag=?").run(parentMeta.type, t);
    }
  }
}

const VALID_SUBCATEGORIES = new Set(["physique", "ethnie", "fantastique", "vetements", "autre", ""]);

function getAllTagSubcategories() {
  const rows = db.prepare("SELECT tag, subcategory FROM tag_meta WHERE subcategory != ''").all();
  const result = {};
  rows.forEach((r) => { result[r.tag] = r.subcategory; });
  return result;
}

function setTagSubcategory(tag, subcategory, categoryKey) {
  const t = normalizeTagStr(tag);
  if (!t) return;
  // Si categoryKey fourni par l'appelant, l'utiliser directement (évite une lecture stale)
  let catKey = categoryKey != null ? String(categoryKey).toLowerCase().trim() : null;
  if (catKey === null) {
    const meta = db.prepare("SELECT category FROM tag_meta WHERE tag=?").get(t);
    catKey = meta ? meta.category : '';
  }
  const validSubs = getValidTagSubcategories(catKey);
  const s = validSubs.has(subcategory) ? subcategory : "";
  db.prepare("INSERT INTO tag_meta (tag, type, category, subcategory) VALUES (?, 'normal', 'autre', ?) ON CONFLICT(tag) DO UPDATE SET subcategory = excluded.subcategory").run(t, s);
}

function setTagType(tag, type) {
  const t = normalizeTagStr(tag);
  if (!t) return;
  if (!VALID_TAG_TYPES.has(type)) type = "normal";
  db.prepare("INSERT INTO tag_meta (tag, type, category) VALUES (?, ?, 'autre') ON CONFLICT(tag) DO UPDATE SET type = excluded.type").run(t, type);
  // Cascade vers les sous-tags : si ultra/irréaliste, les enfants héritent
  if (INHERITED_TYPES.has(type)) {
    db.prepare("UPDATE tag_meta SET type=? WHERE parent=?").run(type, t);
  }
}

function setTagCategory(tag, category) {
  const t = normalizeTagStr(tag);
  if (!t) return;
  if (!getValidTagCategories().has(category)) category = "autre";
  db.prepare("INSERT INTO tag_meta (tag, type, category) VALUES (?, 'normal', ?) ON CONFLICT(tag) DO UPDATE SET category = excluded.category").run(t, category);
}

function createStandaloneTag(tag, category) {
  const t = normalizeTagStr(tag);
  if (!t) return false;
  const cat = getValidTagCategories().has(category) ? category : "autre";
  db.prepare("INSERT OR IGNORE INTO tag_meta (tag, type, category) VALUES (?, 'normal', ?)").run(t, cat);
  return true;
}

// Supprime définitivement un compte et tout ce qui lui appartient — utilisé
// par l'admin (profil tiers, voir routes/admin.js) et en self-service par
// le profil lui-même (voir /favoris/parametres > "Supprimer le compte").
// Casse d'abord une éventuelle liaison mode couple (voir setCouplePartners)
// pour ne pas laisser le/la partenaire avec un partner_id fantôme.
function deleteUser(id) {
  clearCouplePartner(id);
  deleteUserCollections(id);
  db.prepare("DELETE FROM favorites WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM content_reactions WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM bd_page_reactions WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM wiki_page_user_notes WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM tag_blacklist WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM filter_profiles WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM activity_pings WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM connection_logs WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM wiki_page_views WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM gallery_views WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM bd_views WHERE user_id = ?").run(id);
  db.prepare("UPDATE submissions SET user_id = NULL WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM attempts WHERE token = ?").run("user:" + id);
  db.prepare("DELETE FROM users WHERE id = ?").run(id);
}

// Réinitialise le contenu personnel d'un profil (notes/étoiles/j'adore/
// intéressé/à lire plus tard/masqué, commentaires texte, favoris) sans
// toucher au compte lui-même (identité, mot de passe, réglages) — voir
// /favoris/parametres > "Réinitialiser le compte".
function resetUserContent(userId) {
  db.prepare("DELETE FROM content_reactions WHERE user_id = ?").run(userId);
  db.prepare("DELETE FROM bd_page_reactions WHERE user_id = ?").run(userId);
  db.prepare("DELETE FROM wiki_page_user_notes WHERE user_id = ?").run(userId);
  db.prepare("DELETE FROM favorites WHERE user_id = ?").run(userId);
}

function getUserFavoritesWithDetails(userId) {
  return db.prepare(
    `SELECT f.item_type, f.item_id, f.created_at,
       COALESCE(wp.title, gi.title, '') AS title
     FROM favorites f
     LEFT JOIN wiki_pages wp ON f.item_type = 'wiki' AND f.item_id = wp.id
     LEFT JOIN gallery_images gi ON f.item_type = 'gallery' AND f.item_id = gi.id
     WHERE f.user_id = ?
     ORDER BY f.id DESC`
  ).all(userId).map(function(r) {
    return { itemType: r.item_type, itemId: r.item_id, createdAt: r.created_at, title: r.title || "" };
  });
}

function logConnection(userId, ip, userAgent) {
  logSecurityEvent(userId, "login", ip, userAgent);
}

// Événement générique de sécurité, même table que les connexions : voir
// event_type pour les valeurs possibles ('login', 'login_failed',
// 'password_reset_requested', 'password_changed').
function logSecurityEvent(userId, eventType, ip, userAgent) {
  db.prepare(
    "INSERT INTO connection_logs (user_id, ip, user_agent, created_at, event_type) VALUES (?, ?, ?, ?, ?)"
  ).run(userId || null, ip || "", userAgent || "", new Date().toISOString(), eventType || "login");
}

function listConnectionLogs(limit) {
  return db.prepare(
    `SELECT cl.id, cl.user_id, cl.ip, cl.user_agent, cl.created_at, cl.event_type, u.display_name
     FROM connection_logs cl
     LEFT JOIN users u ON u.id = cl.user_id
     ORDER BY cl.id DESC LIMIT ?`
  ).all(limit || 200).map(function(r) {
    return { id: r.id, userId: r.user_id, ip: r.ip, userAgent: r.user_agent, createdAt: r.created_at, eventType: r.event_type, userDisplayName: r.display_name || null };
  });
}

function listConnectionLogsForUser(userId, limit) {
  return db.prepare(
    "SELECT id, ip, user_agent, created_at, event_type FROM connection_logs WHERE user_id = ? ORDER BY id DESC LIMIT ?"
  ).all(userId, limit || 20).map(function(r) {
    return { id: r.id, ip: r.ip, userAgent: r.user_agent, createdAt: r.created_at, eventType: r.event_type };
  });
}

// ── Cartes Codex ──────────────────────────────────────────────────────────────
const CARD_EXCLUDED_CATEGORIES = ['fantasme', 'biologie'];

function _buildCardPool() {
  // Pool de base : toutes les pages wiki éligibles (le stacking est autorisé, pas de filtre owned)
  const placeholders = CARD_EXCLUDED_CATEGORIES.map(() => '?').join(',');
  const pages = db.prepare(
    `SELECT id, title, category, card_rarity, card_summary, image_paths, NULL as variant_id, NULL as variant_title FROM wiki_pages
     WHERE category NOT IN (${placeholders})
     ORDER BY RANDOM() LIMIT 120`
  ).all(...CARD_EXCLUDED_CATEGORIES);
  // Variants : même sélection aléatoire
  const variants = db.prepare(
    `SELECT wcv.id as variant_id, wcv.title as variant_title, wcv.card_summary, wcv.card_rarity,
            wp.id, wp.category, wp.image_paths
     FROM wiki_card_variants wcv
     JOIN wiki_pages wp ON wp.id = wcv.wiki_page_id
     WHERE wp.category NOT IN (${placeholders})
     ORDER BY RANDOM() LIMIT 60`
  ).all(...CARD_EXCLUDED_CATEGORIES).map(v => ({
    id: v.id, title: v.variant_title, category: v.category,
    card_rarity: v.card_rarity, card_summary: v.card_summary,
    image_paths: v.image_paths, variant_id: v.variant_id
  }));
  return [...pages, ...variants];
}

function _grantCardReward(userId, rarity) {
  // 30% chance d'une carte personnage si la pool est non vide
  const _pPool = _buildPersonnageCardPool(userId);
  if (_pPool.length && Math.random() < 0.30) {
    return _grantPersonnageCardReward(userId, rarity);
  }
  const pool = _buildCardPool();
  const now = new Date().toISOString();
  if (!pool.length) {
    const coins = COINS_BY_RARITY[rarity] || COINS_BY_RARITY.rare;
    db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(coins, userId);
    return { isCoins: true, coins, rarity: rarity || 'rare' };
  }
  // Préférer une carte de la rareté tirée, sinon n'importe laquelle
  const rarityPool = pool.filter(p => p.card_rarity === rarity);
  const chosen = (rarityPool.length ? rarityPool : pool)[Math.floor(Math.random() * (rarityPool.length || pool.length))];
  const cardRarity = chosen.card_rarity || rarity || 'rare';
  // Stacking autorisé : INSERT direct (pas OR IGNORE)
  let imagePaths = []; try { imagePaths = JSON.parse(chosen.image_paths || '[]'); } catch(_) {}
  db.prepare(
    "INSERT INTO user_cards (user_id, wiki_page_id, variant_id, rarity, obtained_at) VALUES (?, ?, ?, ?, ?)"
  ).run(userId, chosen.id, chosen.variant_id || null, cardRarity, now);
  return { isCard: true, wikiPageId: chosen.id, variantId: chosen.variant_id || null, title: chosen.title, category: chosen.category, rarity: cardRarity, thumb: imagePaths[0] || null, cardSummary: chosen.card_summary || null };
}

function getUserCards(userId) {
  return db.prepare(
    `SELECT uc.id as entry_id, uc.wiki_page_id, uc.variant_id, uc.rarity, uc.obtained_at,
            COALESCE(wcv.title, wp.title) as title,
            COALESCE(wcv.card_summary, wp.card_summary) as card_summary,
            wp.title as base_title, wp.category, wp.image_paths
     FROM user_cards uc
     JOIN wiki_pages wp ON wp.id = uc.wiki_page_id
     LEFT JOIN wiki_card_variants wcv ON wcv.id = uc.variant_id
     WHERE uc.user_id = ?
     ORDER BY uc.obtained_at DESC`
  ).all(userId).map(r => {
    let imagePaths = []; try { imagePaths = JSON.parse(r.image_paths || '[]'); } catch(_) {}
    return { entryId: r.entry_id, wikiPageId: r.wiki_page_id, variantId: r.variant_id || null, rarity: r.rarity, obtainedAt: r.obtained_at, title: r.title, baseTitle: r.base_title, category: r.category, summary: r.card_summary || null, thumb: imagePaths[0] || null, isVariant: !!r.variant_id };
  });
}

function createCardVariant(wikiPageId, { title, cardSummary, cardRarity }) {
  const valid = ['common','rare','epic','legendary','mythic'];
  const r = db.prepare(
    "INSERT INTO wiki_card_variants (wiki_page_id, title, card_summary, card_rarity) VALUES (?, ?, ?, ?)"
  ).run(wikiPageId, String(title || '').trim(), cardSummary || null, valid.includes(cardRarity) ? cardRarity : 'rare');
  return r.lastInsertRowid;
}

function updateCardVariantRarity(variantId, rarity) {
  const valid = ['common','rare','epic','legendary','mythic'];
  if (!valid.includes(rarity)) return false;
  db.prepare("UPDATE wiki_card_variants SET card_rarity = ? WHERE id = ?").run(rarity, variantId);
  return true;
}

function updateCardVariantSummary(variantId, summary) {
  db.prepare("UPDATE wiki_card_variants SET card_summary = ? WHERE id = ?").run(summary || null, variantId);
}

function updateCardVariantTitle(variantId, title) {
  db.prepare("UPDATE wiki_card_variants SET title = ? WHERE id = ?").run(String(title || '').trim(), variantId);
}

function deleteCardVariant(variantId) {
  db.prepare("DELETE FROM wiki_card_variants WHERE id = ?").run(variantId);
  db.prepare("DELETE FROM user_cards WHERE variant_id = ?").run(variantId);
}

function _buildPersonnageCardPool(userId) {
  const ownedIds = new Set(
    db.prepare("SELECT protagoniste_id FROM user_personnage_cards WHERE user_id = ?").all(userId).map(r => r.protagoniste_id)
  );
  const prots = db.prepare(
    `SELECT id, name, description, gender, nature, parody, image_path, card_rarity FROM protagonistes ORDER BY RANDOM() LIMIT 50`
  ).all();
  return prots.filter(p => !ownedIds.has(p.id));
}

function _grantPersonnageCardReward(userId, rarity) {
  const pool = _buildPersonnageCardPool(userId);
  const now = new Date().toISOString();
  if (!pool.length) {
    const coins = COINS_BY_RARITY[rarity] || COINS_BY_RARITY.rare;
    db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(coins, userId);
    return { isCoins: true, coins, rarity: rarity || 'rare' };
  }
  const rarityPool = pool.filter(p => p.card_rarity === rarity);
  const chosen = (rarityPool.length ? rarityPool : pool)[Math.floor(Math.random() * (rarityPool.length || pool.length))];
  const cardRarity = chosen.card_rarity || rarity || 'rare';
  const ins = db.prepare(
    "INSERT OR IGNORE INTO user_personnage_cards (user_id, protagoniste_id, rarity, obtained_at) VALUES (?, ?, ?, ?)"
  ).run(userId, chosen.id, cardRarity, now);
  if (ins.changes === 0) {
    const cfg = getLootboxConfig();
    const coins = Math.ceil((cfg.buyPrices[cardRarity] || RARITY_BUY_PRICE[cardRarity] || RARITY_BUY_PRICE.common) / 4);
    db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(coins, userId);
    return { isCoins: true, coins, rarity: cardRarity };
  }
  return { isPersonnageCard: true, protagonisteId: chosen.id, title: chosen.name, description: chosen.description || '', gender: chosen.gender || '', nature: chosen.nature || '', parody: chosen.parody || '', thumb: chosen.image_path || null, rarity: cardRarity };
}

function getUserPersonnageCards(userId) {
  return db.prepare(
    `SELECT upc.protagoniste_id, upc.obtained_at,
            p.name, p.description, p.gender, p.nature, p.parody, p.image_path,
            p.vitesse, p.defense, p.dom_sub, p.orientation,
            p.action_prelim_name, p.action_prelim_power,
            p.action_acte_name, p.action_acte_power,
            p.action_finition_name, p.action_finition_power
     FROM user_personnage_cards upc
     JOIN protagonistes p ON p.id = upc.protagoniste_id
     WHERE upc.user_id = ? AND p.is_ultra = 0
     ORDER BY upc.obtained_at DESC`
  ).all(userId).map(r => ({
    protagonisteId: r.protagoniste_id, obtainedAt: r.obtained_at,
    title: r.name, description: r.description || '', gender: r.gender || '',
    nature: r.nature || '', parody: r.parody || '', thumb: r.image_path || null,
    vitesse: r.vitesse ?? 5, defense: r.defense ?? 5,
    domSub: r.dom_sub ?? 0, orientation: r.orientation || 'bi',
    actionPrelimName: r.action_prelim_name || '', actionPrelimPower: r.action_prelim_power ?? 3,
    actionActeName: r.action_acte_name || '', actionActePower: r.action_acte_power ?? 7,
    actionFinitionName: r.action_finition_name || '', actionFinitionPower: r.action_finition_power ?? 20,
  }));
}

function listProtagonistesForCards() {
  return db.prepare(
    `SELECT p.id, p.name, p.description, p.gender, p.nature, p.parody, p.image_path,
            p.vitesse, p.defense, p.dom_sub, p.orientation, p.pv,
            p.passif, p.affinites,
            p.action_prelim_name, p.action_prelim_power, p.action_prelim_effet,
            p.action_acte_name, p.action_acte_power, p.action_acte_effet,
            p.action_finition_name, p.action_finition_power, p.action_finition_effet,
            p.is_base_deck, p.is_ultra, p.card_rarity,
            p.classeur_id, cl.name AS classeur_name, cl.color AS classeur_color
     FROM protagonistes p
     LEFT JOIN classeurs cl ON cl.id = p.classeur_id
     ORDER BY p.name COLLATE NOCASE`
  ).all().map(r => {
    let affinites = [];
    try { affinites = JSON.parse(r.affinites || '[]'); } catch { affinites = []; }
    return {
      id: r.id, title: r.name, description: r.description || '',
      gender: r.gender || '', nature: r.nature || '', parody: r.parody || '',
      thumb: r.image_path || null,
      vitesse: r.vitesse ?? 5, defense: r.defense ?? 5,
      domSub: r.dom_sub ?? 0, orientation: r.orientation || 'bi',
      pv: r.pv ?? 100,
      passif: r.passif || '',
      affinites,
      actionPrelimName: r.action_prelim_name || '', actionPrelimPower: r.action_prelim_power ?? 3, actionPrelimEffet: r.action_prelim_effet || '',
      actionActeName: r.action_acte_name || '', actionActePower: r.action_acte_power ?? 7, actionActeEffet: r.action_acte_effet || '',
      actionFinitionName: r.action_finition_name || '', actionFinitionPower: r.action_finition_power ?? 20, actionFinitionEffet: r.action_finition_effet || '',
      isBaseDeck: r.is_base_deck ?? 1, isUltra: r.is_ultra ?? 0,
      cardRarity: r.card_rarity || 'rare',
      classeurId: r.classeur_id || null,
      classeurName: r.classeur_name || '',
      classeurColor: r.classeur_color || '',
    };
  });
}

function setPersonnageDescription(protagonisteId, description) {
  db.prepare("UPDATE protagonistes SET description = ? WHERE id = ?").run(String(description || '').trim(), protagonisteId);
}

function setPersonnageCardStats(protagonisteId, { vitesse, defense, domSub, orientation, pv,
    passif, affinites,
    actionPrelimName, actionPrelimPower, actionPrelimEffet,
    actionActeName, actionActePower, actionActeEffet,
    actionFinitionName, actionFinitionPower, actionFinitionEffet }) {
  const clamp = (v, min, max) => Math.max(min, Math.min(max, parseInt(v) || 0));
  const validPassifs = PASSIFS.map(p => p.id);
  const validEffets  = ACTION_EFFETS.map(e => e.id);
  const affinitesJson = JSON.stringify(
    (Array.isArray(affinites) ? affinites : String(affinites || '').split(','))
      .map(s => String(s).trim()).filter(Boolean)
  );
  db.prepare(`UPDATE protagonistes SET
    vitesse=?, defense=?, dom_sub=?, orientation=?, pv=?,
    passif=?, affinites=?,
    action_prelim_name=?, action_prelim_power=?, action_prelim_effet=?,
    action_acte_name=?, action_acte_power=?, action_acte_effet=?,
    action_finition_name=?, action_finition_power=?, action_finition_effet=?
    WHERE id=?`).run(
    clamp(vitesse, 1, 10), clamp(defense, 1, 10), clamp(domSub, -50, 50),
    ['hetero','homo','bi','pan'].includes(orientation) ? orientation : 'bi',
    clamp(pv, 1, 999),
    validPassifs.includes(passif) ? passif : '',
    affinitesJson,
    String(actionPrelimName || '').trim(), clamp(actionPrelimPower, 1, 99), validEffets.includes(actionPrelimEffet) ? actionPrelimEffet : '',
    String(actionActeName || '').trim(), clamp(actionActePower, 1, 99), validEffets.includes(actionActeEffet) ? actionActeEffet : '',
    String(actionFinitionName || '').trim(), clamp(actionFinitionPower, 1, 99), validEffets.includes(actionFinitionEffet) ? actionFinitionEffet : '',
    protagonisteId
  );
  return true;
}

function setPersonnageFlags(protagonisteId, { isBaseDeck, isUltra }) {
  db.prepare("UPDATE protagonistes SET is_base_deck = ?, is_ultra = ? WHERE id = ?").run(
    isBaseDeck ? 1 : 0, isUltra ? 1 : 0, protagonisteId
  );
  return true;
}

function setWikiCardRarity(wikiPageId, rarity) {
  const valid = ['common','rare','epic','legendary','mythic'];
  if (!valid.includes(rarity)) return false;
  db.prepare("UPDATE wiki_pages SET card_rarity = ? WHERE id = ?").run(rarity, wikiPageId);
  return true;
}

function getCardStats() {
  const placeholders = CARD_EXCLUDED_CATEGORIES.map(() => '?').join(',');
  const total = db.prepare(`SELECT COUNT(*) as n FROM wiki_pages WHERE category NOT IN (${placeholders})`).get(...CARD_EXCLUDED_CATEGORIES).n;
  const byRarity = db.prepare(`SELECT card_rarity as rarity, COUNT(*) as n FROM wiki_pages WHERE category NOT IN (${placeholders}) GROUP BY card_rarity`).all(...CARD_EXCLUDED_CATEGORIES);
  return { total, byRarity };
}

function listWikiPagesForCards() {
  const placeholders = CARD_EXCLUDED_CATEGORIES.map(() => '?').join(',');
  const pages = db.prepare(
    `SELECT w.id, w.title, w.category, w.card_rarity, w.card_summary, w.image_paths,
            w.classeur_id, c.name AS classeur_name, c.color AS classeur_color,
            w.created_at, w.updated_at
     FROM wiki_pages w
     LEFT JOIN classeurs c ON c.id = w.classeur_id
     WHERE w.category NOT IN (${placeholders})
     ORDER BY w.category, w.title`
  ).all(...CARD_EXCLUDED_CATEGORIES).map(r => {
    let imagePaths = []; try { imagePaths = JSON.parse(r.image_paths || '[]'); } catch(_) {}
    const variants = db.prepare(
      "SELECT id, title, card_summary, card_rarity FROM wiki_card_variants WHERE wiki_page_id = ? ORDER BY id"
    ).all(r.id);
    return {
      id: r.id, title: r.title, category: r.category, cardRarity: r.card_rarity || 'rare',
      cardSummary: r.card_summary || null, thumb: imagePaths[0] || null, variants,
      classeurId: r.classeur_id || null, classeurName: r.classeur_name || null, classeurColor: r.classeur_color || null,
      createdAt: r.created_at || null, updatedAt: r.updated_at || null,
    };
  });
  return pages;
}

// Identifiant court et stable pour un visiteur anonyme (8 hex = 16M combinaisons),
// basé sur IP + User-Agent. Pas réversible, pas de données perso en clair.
function anonVisitorId(ip, userAgent) {
  return crypto.createHash('md5').update((ip || '') + '|' + (userAgent || '')).digest('hex').slice(0, 8);
}

// Classifie un user-agent en catégorie de visiteur.
function classifyUA(ua) {
  if (!ua) return 'bot_unknown';
  // User-Agent contenant du HTML (ex. "<span...") : jamais envoyé par un
  // vrai navigateur, signe quasi certain d'un bot/scanner mal configuré.
  if (/<[a-z]|&lt;/i.test(ua)) return 'bot_unknown';
  // AI crawlers
  if (/GPTBot|ChatGPT-User|Claude-Web|ClaudeBot|Anthropic|PerplexityBot|YouBot|cohere-ai|Bytespider/i.test(ua)) return 'bot_ai';
  // SEO/indexing bots
  if (/Googlebot|Bingbot|DuckDuckBot|AhrefsBot|SemrushBot|MJ12bot|Sogou|YandexBot|Baiduspider|facebookexternalhit/i.test(ua)) return 'bot_seo';
  // Monitoring/uptime bots
  if (/UptimeRobot|Pingdom|StatusCake|Site24x7|Datadog/i.test(ua)) return 'bot_monitor';
  // SDK/programmatic
  if (/python-requests|axios|Go-http-client|Java\/|curl\/|wget\/|SDK|WebLanguage|okhttp|Dart\//i.test(ua)) return 'bot_sdk';
  // Modern browsers
  if (/Chrome\/|Firefox\/|Safari\/|Edg\/|OPR\/|Opera/i.test(ua)) return 'human';
  // Anything else automated-looking
  return 'bot_unknown';
}

// Chemins suspects typiques des bots/scanners de vulnérabilités
const SCAN_PATH_PATTERNS = [
  // Dossiers cachés / outils cloud
  /^\/(\.env|\.git|\.DS_Store|\.vscode|\.htaccess|wp-|phpmy|adminer)/i,
  /^\/(\.aws|\.ssh|\.docker|\.kube|\.azure|\.gcp|\.terraform|\.streamlit|\.netrc|\.npmrc|\.ovh|\.fofa|\.censys|\.shodan|\.hcloud|\.svn|\.s3cfg)(\/|$)/i,
  // Répertoires système / home Linux
  /^\/(proc\/self|etc\/(passwd|shadow|aws)|root\/|var\/www\/|opt\/app\/)/i,
  /^\/home\/[^/]+/i,
  // Path traversal — séquences ../  et encodages URL (%2f, %252f, @fs/)
  /\.\.(\/|%2f|%252f)/i,
  /%2f\.\.|%252f\.\.|@fs\//i,
  // Aucune route /admin dans cette app
  /^\/admin(\/|$)/i,
  // Extensions de fichiers de config / clés / build
  /\.(php|asp|aspx|jsp|cgi|sh|sql|bak|cfg|ini|xml|yaml|yml|log|pem|key|pfx|p12|tf|tfstate|tfvars|rb|py|toml|gradle|lock|zip|tar|gz|conf|ovhrc)$/i,
  // Fichiers de secrets nommés explicitement
  /\/(credentials|secrets?|auth|api[_-]?keys?|private[_-]?key|deploy[_-]?key|master\.key|service[_-]?account|firebase|azure|gcp|openai|censys|shodan)(\.json|\.ya?ml|\.ini|\.cfg|\.env|\.txt|\.pem|\.key|\.db)?$/i,
  // Endpoints d'infra / frameworks — aucun de ceux-là n'existe dans cette app
  // Endpoints d'infra — aucun dans cette app
  /^\/(actuator|swagger(?:-ui)?|openapi|v[23]\/api-docs)([/?.]|$)/i,
  /^\/(v1\/(?:sys|kv|secret|agent|models|chat|images|audio|files|runs|assistants|user|fine_tuning|dataset|datasets|system)|v1$)/i,
  /^\/(minio|grafana|prometheus|horizon|telescope|ollama|_cat|realms|containers|images)([/?]|$)/i,
  /^\/(console|web-console|server-status|nginx_status|debug|healthz|livez|readiness|ready|liveness|__debug__)([/?]|$)/i,
  // Noms de fichiers cloud/secrets courants (sans répertoire précis)
  /\/(google[_-]cloud[_-]?key|firebase[_-]?adminsdk|gcp[_-]?credentials?|service[_-]?account|azure[_-]?credentials?)(\.json|\.ya?ml|\.p12|\.pfx)?$/i,
  // Clés / certificats sans extension (id_rsa, id_ed25519, deploy_key…)
  /^\/(id_rsa|id_ed25519|id_ecdsa|deploy_?key|private_?key|privatekey|aws_credentials|s3cfg|netrc|ovh\.conf|rclone\.conf|inventory)(\.txt|\.pem|\.key)?$/i,
  // Hash-like paths
  /^\/[0-9a-f]{16,}$/i,
];

function isScanPath(p) {
  return SCAN_PATH_PATTERNS.some(function(re) { return re.test(p); });
}

// ── IP Logger ────────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS ip_logs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ip         TEXT NOT NULL,
    path       TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    user_id    INTEGER,
    created_at TEXT NOT NULL
  )
`);
// Métadonnées manuelles par IP : type forcé + statut "analysé"
db.exec(`
  CREATE TABLE IF NOT EXISTS ip_meta (
    ip           TEXT PRIMARY KEY,
    manual_type  TEXT,
    analysed     INTEGER NOT NULL DEFAULT 0,
    updated_at   TEXT NOT NULL
  )
`);

function getIpMeta(ip) {
  return db.prepare(`SELECT manual_type, analysed, needs_review FROM ip_meta WHERE ip = ?`).get(ip) || {};
}

function setIpMeta(ip, { manualType, analysed, needsReview }) {
  db.prepare(`
    INSERT INTO ip_meta (ip, manual_type, analysed, needs_review, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(ip) DO UPDATE SET
      manual_type  = excluded.manual_type,
      analysed     = excluded.analysed,
      needs_review = excluded.needs_review,
      updated_at   = excluded.updated_at
  `).run(ip, manualType || null, analysed ? 1 : 0, needsReview ? 1 : 0, new Date().toISOString());
}

// Notes manuelles sur une IP (ou un appareil spécifique via device_key)
db.exec(`
  CREATE TABLE IF NOT EXISTS ip_notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ip         TEXT NOT NULL,
    device_key TEXT NOT NULL DEFAULT '',
    note       TEXT NOT NULL,
    created_at TEXT NOT NULL
  )
`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_ip_notes_ip ON ip_notes (ip)`);

// ── IP Blacklist ──────────────────────────────────────────────────────────────
db.exec(`CREATE TABLE IF NOT EXISTS ip_blacklist (
  ip         TEXT PRIMARY KEY,
  reason     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
)`);
// Bloc temporaire : expires_at non null = expiration automatique
try { db.exec("ALTER TABLE ip_blacklist ADD COLUMN expires_at TEXT"); } catch (_) {}

// ── OTP email pour 2FA admin ──────────────────────────────────────────────────
db.exec(`CREATE TABLE IF NOT EXISTS admin_otp (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  code_hash  TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
)`);
// email_otp_enabled : l'admin peut activer la 2FA par email (alternative au TOTP)
try { db.exec("ALTER TABLE users ADD COLUMN email_otp_enabled INTEGER NOT NULL DEFAULT 0"); } catch (_) {}

// Cache séparé : IPs exactes (Set O(1)) + plages CIDR (tableau, O(n) mais
// parcouru seulement si l'IP n'est pas dans le Set exact).
let _blExact    = new Set();          // permanent
let _blCidr     = [];                 // permanent CIDRs
let _blTempExact = new Map();         // temp IPs : ip → expiresTs (ms)

function _ip4ToInt(ip) {
  const p = ip.split('.');
  if (p.length !== 4) return null;
  return p.reduce((acc, o) => ((acc << 8) + (parseInt(o, 10) & 0xff)) >>> 0, 0);
}
function _inCidr(ipInt, { rangeInt, mask }) {
  return (ipInt & mask) === (rangeInt & mask);
}
function _parseCidr(cidr) {
  const [range, bitsStr] = cidr.split('/');
  const bits = parseInt(bitsStr, 10);
  if (isNaN(bits) || bits < 0 || bits > 32) return null;
  const rangeInt = _ip4ToInt(range);
  if (rangeInt === null) return null;
  const mask = bits === 0 ? 0 : ((~((1 << (32 - bits)) - 1)) >>> 0);
  return { cidr, rangeInt, mask };
}

function _reloadBlacklist() {
  const rows = db.prepare("SELECT ip, expires_at FROM ip_blacklist").all();
  _blExact = new Set(); _blCidr = []; _blTempExact = new Map();
  const now = new Date().toISOString();
  for (const r of rows) {
    if (r.expires_at) {
      if (r.expires_at <= now) continue;  // expiré, on ignore au boot
      _blTempExact.set(r.ip, new Date(r.expires_at).getTime());
    } else if (r.ip.includes('/')) {
      const c = _parseCidr(r.ip); if (c) _blCidr.push(c);
    } else {
      _blExact.add(r.ip);
    }
  }
}
_reloadBlacklist();

function isBlacklisted(ip) {
  if (_blExact.has(ip)) return true;
  const tempExp = _blTempExact.get(ip);
  if (tempExp !== undefined) {
    if (tempExp > Date.now()) return true;
    _blTempExact.delete(ip);  // expiré — nettoyage lazy
  }
  if (_blCidr.length === 0) return false;
  const ipInt = _ip4ToInt(ip);
  if (ipInt === null) return false;
  return _blCidr.some(c => _inCidr(ipInt, c));
}

function addToBlacklist(ip, reason) {
  db.prepare("INSERT OR REPLACE INTO ip_blacklist (ip, reason, created_at) VALUES (?, ?, datetime('now'))").run(ip, String(reason || '').slice(0, 200));
  if (ip.includes('/')) { const c = _parseCidr(ip); if (c) _blCidr.push(c); }
  else _blExact.add(ip);
}

/** Bloc temporaire (secondes). Utilisé par honeypots et challenge JS. */
function addTempBlock(ip, reason, seconds) {
  const exp = new Date(Date.now() + seconds * 1000).toISOString();
  db.prepare("INSERT OR REPLACE INTO ip_blacklist (ip, reason, created_at, expires_at) VALUES (?, ?, datetime('now'), ?)")
    .run(ip, String(reason || '').slice(0, 200), exp);
  _blTempExact.set(ip, Date.now() + seconds * 1000);
}

function removeFromBlacklist(ip) {
  db.prepare("DELETE FROM ip_blacklist WHERE ip = ?").run(ip);
  if (ip.includes('/')) { _blCidr = _blCidr.filter(c => c.cidr !== ip); }
  else { _blExact.delete(ip); _blTempExact.delete(ip); }
}

function listBlacklist() {
  return db.prepare("SELECT ip, reason, created_at, expires_at FROM ip_blacklist ORDER BY created_at DESC").all();
}
db.exec(`CREATE INDEX IF NOT EXISTS idx_ip_logs_ip   ON ip_logs (ip)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_ip_logs_date ON ip_logs (created_at)`);
try { db.exec("ALTER TABLE ip_logs ADD COLUMN referer            TEXT NOT NULL DEFAULT ''"); } catch(_) {}
try { db.exec("ALTER TABLE ip_logs ADD COLUMN accept_language    TEXT NOT NULL DEFAULT ''"); } catch(_) {}
try { db.exec("ALTER TABLE ip_logs ADD COLUMN sec_ch_ua          TEXT NOT NULL DEFAULT ''"); } catch(_) {}
try { db.exec("ALTER TABLE ip_logs ADD COLUMN sec_ch_ua_platform TEXT NOT NULL DEFAULT ''"); } catch(_) {}
try { db.exec("ALTER TABLE ip_logs ADD COLUMN device_key                 TEXT NOT NULL DEFAULT ''"); } catch(_) {}
try { db.exec("ALTER TABLE ip_logs ADD COLUMN is_private                 INTEGER"); } catch(_) {}
try { db.exec("ALTER TABLE ip_logs ADD COLUMN status_code                INTEGER NOT NULL DEFAULT 0"); } catch(_) {}
try { db.exec("ALTER TABLE ip_logs ADD COLUMN sec_ch_ua_mobile           TEXT NOT NULL DEFAULT ''"); } catch(_) {}
try { db.exec("ALTER TABLE ip_logs ADD COLUMN sec_ch_ua_platform_version TEXT NOT NULL DEFAULT ''"); } catch(_) {}
try { db.exec("ALTER TABLE ip_meta ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0"); } catch(_) {}

// Rétroactif : tout IP dont un referer commence par "<span class=" → bot_unknown (priorité absolue)
try {
  db.exec(`
    INSERT INTO ip_meta (ip, manual_type, analysed, updated_at)
    SELECT DISTINCT ip, 'bot_unknown', 0, datetime('now')
    FROM ip_logs
    WHERE referer LIKE '<span class=%'
    ON CONFLICT(ip) DO UPDATE SET
      manual_type = 'bot_unknown',
      updated_at  = datetime('now')
  `);
} catch(_) {}

// Hash court (8 chars) dérivé du User-Agent pour distinguer les appareils
// d'une même IP. Pas cryptographique — juste un discriminant stable.
function _deviceKey(ua) {
  if (!ua) return '';
  return _crypto.createHash('sha1').update(ua).digest('hex').slice(0, 8);
}

function setIpPrivate(ip) {
  if (!ip) return;
  db.prepare(`UPDATE ip_logs SET is_private = 1 WHERE ip = ? AND created_at >= datetime('now', '-15 minutes') AND (is_private IS NULL OR is_private = 0)`).run(ip);
}

function recordIpLog(ip, path, userAgent, userId, referer, acceptLanguage, secChUa, secChUaPlatform, statusCode = 0, secChUaMobile = '', secChUaPlatformVersion = '') {
  if (!ip) return;
  // Throttle : 1 log max par IP+path toutes les 5 minutes
  const dk = _deviceKey(userAgent);
  db.prepare(
    `INSERT INTO ip_logs (ip, path, user_agent, user_id, created_at, referer, accept_language, sec_ch_ua, sec_ch_ua_platform, device_key, status_code, sec_ch_ua_mobile, sec_ch_ua_platform_version)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     WHERE NOT EXISTS (
       SELECT 1 FROM ip_logs
       WHERE ip = ? AND path = ? AND created_at > datetime('now', '-5 minutes')
     )`
  ).run(
    ip, path, userAgent || '', userId || null, new Date().toISOString(),
    referer || '', acceptLanguage || '', secChUa || '', secChUaPlatform || '', dk, statusCode || 0,
    secChUaMobile || '', secChUaPlatformVersion || '',
    ip, path
  );
  // Referer contenant du HTML ("<span class=...") → bot certain, priorité absolue
  if (referer && referer.startsWith('<span class=')) {
    db.prepare(
      `INSERT INTO ip_meta (ip, manual_type, analysed, updated_at) VALUES (?, 'bot_unknown', 0, datetime('now'))
       ON CONFLICT(ip) DO UPDATE SET manual_type = 'bot_unknown', updated_at = datetime('now')`
    ).run(ip);
  }
}

// ── Saisies formulaires par IP (login username, recherches) ──────────────────
db.exec(`CREATE TABLE IF NOT EXISTS ip_form_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ip          TEXT NOT NULL,
  form_type   TEXT NOT NULL,
  input_value TEXT NOT NULL,
  path        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
)`);
db.exec(`CREATE INDEX IF NOT EXISTS idx_ip_form_logs_ip ON ip_form_logs (ip)`);

function recordFormInput(ip, formType, inputValue, path) {
  if (!ip || !inputValue) return;
  db.prepare(
    `INSERT INTO ip_form_logs (ip, form_type, input_value, path, created_at)
     VALUES (?, ?, ?, ?, datetime('now'))`
  ).run(ip, String(formType).slice(0, 20), String(inputValue).slice(0, 500), String(path || '').slice(0, 200));
}

function getFormInputsForIp(ip) {
  return db.prepare(
    `SELECT form_type, input_value, path, created_at FROM ip_form_logs
     WHERE ip = ? ORDER BY created_at DESC LIMIT 100`
  ).all(ip);
}

const IP_SUMMARY_PAGE_SIZE = 25;

const _VALID_IP_TYPES = new Set(['all','confirmed','human','legit','scraper','strange','ai']);
const _SORT_COLS = { hits:'hits', pages:'path_count', ip:'ip', analysed:'analysed', type:'computed_type', recent:'last_seen' };

// Génère l'expression CASE SQL de classification UA.
// h = nombre d'heures de référence pour le ratio hits/h (entier validé 1-720 ou 24 pour daily).
function _buildClassifyExpr(h) {
  return `CASE
    WHEN has_span_referer = 1 THEN 'scraper'
    WHEN user_id IS NOT NULL  THEN 'confirmed'
    WHEN manual_type IN ('strange','scraper','legit','human','confirmed','ai') THEN manual_type
    WHEN manual_type IS NOT NULL THEN 'scraper'
    WHEN has_scan_path = 1 THEN 'strange'
    WHEN has_llms_path = 1 THEN 'ai'
    WHEN referer <> '' AND referer NOT LIKE 'http://%' AND referer NOT LIKE 'https://%' THEN 'strange'
    WHEN lower(user_agent) LIKE '%googlebot%' OR lower(user_agent) LIKE '%bingbot%'
      OR lower(user_agent) LIKE '%ahrefsbot%' OR lower(user_agent) LIKE '%semrushbot%'
      OR lower(user_agent) LIKE '%uptimerobot%' OR lower(user_agent) LIKE '%pingdom%'
      OR lower(user_agent) LIKE '%censysinspect%' OR lower(user_agent) LIKE '%yandexbot%'
      OR lower(user_agent) LIKE '%duckduckbot%' OR lower(user_agent) LIKE '%facebookexternalhit%'
      OR lower(user_agent) LIKE '%twitterbot%' OR lower(user_agent) LIKE '%linkedinbot%'
      OR lower(user_agent) LIKE '%gptbot%' OR lower(user_agent) LIKE '%claudebot%'
      OR lower(user_agent) LIKE '%anthropic-ai%' OR lower(user_agent) LIKE '%perplexitybot%'
      OR lower(user_agent) LIKE '%reflectionbot%' OR lower(user_agent) LIKE '%applebot%'
      OR lower(user_agent) LIKE '%bot/%' OR lower(user_agent) LIKE '%spider/%'
      OR lower(user_agent) LIKE '%crawler/%' THEN 'legit'
    WHEN user_agent = '' OR lower(user_agent) LIKE 'curl/%' OR lower(user_agent) LIKE 'wget/%'
      OR lower(user_agent) LIKE 'python/%' OR lower(user_agent) LIKE 'python-requests%'
      OR lower(user_agent) LIKE '%go-http-client%' OR lower(user_agent) LIKE '%aiohttp%'
      OR lower(user_agent) LIKE '%scrapy%' OR lower(user_agent) LIKE 'java/%'
      OR lower(user_agent) LIKE 'libwww-perl%' THEN 'scraper'
    WHEN lower(user_agent) LIKE '%mozilla/5.0%'
      AND user_id IS NULL
      AND path_count > 80 THEN 'scraper'
    WHEN lower(user_agent) LIKE '%mozilla/5.0%'
      AND user_id IS NULL
      AND active_hit_rate > 120 THEN 'scraper'
    WHEN lower(user_agent) LIKE '%mozilla/5.0%'
      AND lower(user_agent) NOT LIKE '%mobile%'
      AND lower(user_agent) NOT LIKE '%iphone%'
      AND lower(user_agent) NOT LIKE '%android%'
      AND CAST(hits AS REAL) / ${h} > 10 THEN 'scraper'
    WHEN lower(user_agent) LIKE '%chrome/%'
      AND CAST(SUBSTR(lower(user_agent), INSTR(lower(user_agent), 'chrome/') + 7,
               INSTR(SUBSTR(lower(user_agent), INSTR(lower(user_agent), 'chrome/') + 7), '.') - 1
             ) AS INTEGER) > 150 THEN 'strange'
    ELSE 'human'
  END`;
}

function getIpSummary(hours, page, filters = {}) {
  const h       = Math.min(720, Math.max(1, parseInt(hours) || 48));
  const pg      = Math.max(1, parseInt(page) || 1);
  // Support multi-types : filters.types = array, ou filters.type = single string legacy
  const rawTypes = Array.isArray(filters.types) ? filters.types : (filters.type ? [filters.type] : []);
  const validTypes = rawTypes.filter(t => _VALID_IP_TYPES.has(t) && t !== 'all');
  const sortCol = _SORT_COLS[filters.sort] || 'last_seen';
  const sortDir = filters.dir === 'asc' ? 'ASC' : 'DESC';
  const offset  = (pg - 1) * IP_SUMMARY_PAGE_SIZE;

  // Classification SQL — miroir de classifyUA() côté client
  // h est un entier validé 1-720, injection impossible
  const classifyExpr = _buildClassifyExpr(h);

  // validTypes contient uniquement des valeurs de la whitelist, interpolation sûre
  const typeFilter = validTypes.length === 0 ? '' :
    `AND computed_type IN (${validTypes.map(t => `'${t}'`).join(',')})`;

  const _NAV_FILTERS = { home: 'AND has_non_home_path = 0', explored: 'AND has_non_home_path = 1' };
  const _FLAG_FILTERS = {
    review:        'AND needs_review = 1',
    'admin-attempt': 'AND has_admin_attempt = 1',
    'admin-access':  'AND has_admin_access = 1',
    'admin-flag':    'AND admin_login_count >= 2',
  };
  const navFilter  = _NAV_FILTERS[filters.nav]  || '';
  const flagFilter = _FLAG_FILTERS[filters.flag] || '';

  const cteSql = `
    WITH raw AS (
      SELECT l.ip,
             COUNT(*) AS hits,
             MIN(l.created_at) AS first_seen,
             MAX(l.created_at) AS last_seen,
             MAX(l.user_agent) AS user_agent,
             MAX(l.user_id)    AS user_id,
             COUNT(DISTINCT l.path) AS path_count,
             GROUP_CONCAT(DISTINCT l.path) AS paths_raw,
             MAX(l.referer)         AS referer,
             MAX(l.accept_language) AS accept_language,
             MAX(l.sec_ch_ua)       AS sec_ch_ua,
             MAX(l.sec_ch_ua_platform) AS sec_ch_ua_platform,
             MAX(CASE WHEN l.is_private = 1 THEN 1 ELSE 0 END) AS is_private,
             MAX(CASE WHEN l.referer LIKE '<span class=%' THEN 1 ELSE 0 END) AS has_span_referer,
             MAX(CASE WHEN l.path = '/ponhgup' THEN 1 ELSE 0 END) AS has_admin_attempt,
             MAX(CASE WHEN l.path LIKE '/ponhgup/%' THEN 1 ELSE 0 END) AS has_admin_access,
             MAX(CASE WHEN l.path LIKE '/llms%' THEN 1 ELSE 0 END) AS has_llms_path,
             MAX(CASE WHEN l.path LIKE '/admin/%' OR l.path LIKE '/admin'
                       OR l.path LIKE '/.aws/%' OR l.path LIKE '/.ssh/%' OR l.path LIKE '/.env%'
                       OR l.path LIKE '/.git/%' OR l.path LIKE '/etc/%'
                       OR l.path LIKE '/wp-admin%' OR l.path LIKE '/phpinfo%'
                       OR l.path LIKE '/phpmyadmin%' OR l.path LIKE '/.htaccess%'
                       OR l.path LIKE '/config.php%' OR l.path LIKE '/xmlrpc.php%'
                       OR l.path LIKE '%.log' OR l.path LIKE '%credentials%'
                       OR l.path LIKE '%/secrets%' OR l.path LIKE '%/auth.json%'
                  THEN 1 ELSE 0 END) AS has_scan_path,
             m.manual_type AS manual_type,
             COALESCE(m.analysed, 0) AS analysed,
             COALESCE(m.needs_review, 0) AS needs_review,
             SUM(CASE WHEN l.path = '/ponhgup/85zapnte' OR l.path = '/ponhgup' THEN 1 ELSE 0 END) AS admin_login_count,
             CASE
               WHEN (julianday(MAX(l.created_at)) - julianday(MIN(l.created_at))) * 24 > 0
               THEN CAST(COUNT(*) AS REAL) / ((julianday(MAX(l.created_at)) - julianday(MIN(l.created_at))) * 24)
               ELSE CAST(COUNT(*) AS REAL) * 60
             END AS active_hit_rate,
             MAX(CASE WHEN l.path <> '/' THEN 1 ELSE 0 END) AS has_non_home_path
      FROM ip_logs l
      LEFT JOIN ip_meta m ON m.ip = l.ip
      WHERE l.created_at >= datetime('now', '-' || ? || ' hours')
        AND l.ip NOT IN (SELECT ip FROM ip_blacklist)
      GROUP BY l.ip
    ),
    classified AS (SELECT *, ${classifyExpr} AS computed_type FROM raw)
    SELECT * FROM classified WHERE 1=1 ${typeFilter}${navFilter}${flagFilter}`;

  const { total } = db.prepare(`SELECT COUNT(*) AS total FROM (${cteSql})`).get(h);
  const rows = filters.noLimit
    ? db.prepare(`${cteSql} ORDER BY ${sortCol} ${sortDir}`).all(h)
    : db.prepare(`${cteSql} ORDER BY ${sortCol} ${sortDir} LIMIT ? OFFSET ?`).all(h, IP_SUMMARY_PAGE_SIZE, offset);

  const userIds = [...new Set(rows.map(r => r.user_id).filter(Boolean))];
  const userMap = {};
  if (userIds.length) {
    const stmt = db.prepare("SELECT id, display_name FROM users WHERE id = ?");
    for (const id of userIds) { const u = stmt.get(id); if (u) userMap[id] = u.display_name; }
  }
  return {
    rows: rows.map(r => ({
      ip: r.ip,
      hits: r.hits,
      first_seen: r.first_seen,
      last_seen: r.last_seen,
      user_agent: r.user_agent,
      user_id: r.user_id,
      user_display_name: r.user_id ? (userMap[r.user_id] || null) : null,
      path_count: r.path_count,
      paths: r.paths_raw ? r.paths_raw.split(',').filter(Boolean).slice(0, 30) : [],
      referer: r.referer || '',
      accept_language: r.accept_language || '',
      sec_ch_ua: r.sec_ch_ua || '',
      sec_ch_ua_platform: r.sec_ch_ua_platform || '',
      computed_type: r.computed_type || 'human',
      manual_type: r.manual_type || null,
      analysed: !!r.analysed,
      is_private: r.is_private === 1,
      needs_review: r.needs_review === 1,
      admin_login_count: r.admin_login_count || 0,
      is_blacklisted: isBlacklisted(r.ip),
      only_home: !r.paths_raw || r.paths_raw.split(',').filter(p => p && p !== '/').length === 0,
      has_admin_attempt: r.has_admin_attempt === 1,
      has_admin_access:  r.has_admin_access  === 1,
    })),
    total,
    page: pg,
    pages: Math.max(1, Math.ceil(total / IP_SUMMARY_PAGE_SIZE)),
  };
}

// Comptage par type sur la période courante (pour les badges de stats)
function getIpTypeCounts(hours) {
  const h = Math.min(720, Math.max(1, parseInt(hours) || 48));
  const classifyExpr = _buildClassifyExpr(h);
  const rows = db.prepare(`
    WITH raw AS (
      SELECT l.ip,
             COUNT(*) AS hits,
             COUNT(DISTINCT l.path) AS path_count,
             MAX(l.user_agent) AS user_agent,
             MAX(l.user_id) AS user_id,
             MAX(l.referer) AS referer,
             MAX(CASE WHEN l.referer LIKE '<span class=%' THEN 1 ELSE 0 END) AS has_span_referer,
             MAX(CASE WHEN l.path LIKE '/llms%' THEN 1 ELSE 0 END) AS has_llms_path,
             MAX(CASE WHEN l.path LIKE '/admin/%' OR l.path LIKE '/admin'
                       OR l.path LIKE '/.aws/%' OR l.path LIKE '/.ssh/%' OR l.path LIKE '/.env%'
                       OR l.path LIKE '/.git/%' OR l.path LIKE '/etc/%'
                       OR l.path LIKE '/wp-admin%' OR l.path LIKE '/phpinfo%'
                       OR l.path LIKE '/phpmyadmin%' OR l.path LIKE '/.htaccess%'
                       OR l.path LIKE '/config.php%' OR l.path LIKE '/xmlrpc.php%'
                       OR l.path LIKE '%.log' OR l.path LIKE '%credentials%'
                       OR l.path LIKE '%/secrets%' OR l.path LIKE '%/auth.json%'
                  THEN 1 ELSE 0 END) AS has_scan_path,
             m.manual_type AS manual_type,
             CASE
               WHEN (julianday(MAX(l.created_at)) - julianday(MIN(l.created_at))) * 24 > 0
               THEN CAST(COUNT(*) AS REAL) / ((julianday(MAX(l.created_at)) - julianday(MIN(l.created_at))) * 24)
               ELSE CAST(COUNT(*) AS REAL) * 60
             END AS active_hit_rate
      FROM ip_logs l
      LEFT JOIN ip_meta m ON m.ip = l.ip
      WHERE l.created_at >= datetime('now', '-' || ? || ' hours')
        AND l.ip NOT IN (SELECT ip FROM ip_blacklist)
      GROUP BY l.ip
    ),
    classified AS (SELECT *, ${classifyExpr} AS computed_type FROM raw)
    SELECT computed_type, COUNT(*) AS cnt FROM classified GROUP BY computed_type
  `).all(h);
  const counts = { human: 0, confirmed: 0, legit: 0, scraper: 0, strange: 0, ai: 0 };
  for (const r of rows) if (r.computed_type in counts) counts[r.computed_type] = r.cnt;
  return counts;
}

// Données pour le graphique 7 jours (IP uniques par jour par type)
function getIpWeeklyChart() {
  const classifyExpr = _buildClassifyExpr(24);
  const rows = db.prepare(`
    WITH day_ip AS (
      SELECT date(l.created_at, 'localtime') AS day,
             l.ip,
             COUNT(*) AS hits,
             COUNT(DISTINCT l.path) AS path_count,
             MAX(l.user_agent) AS user_agent,
             MAX(l.user_id) AS user_id,
             MAX(l.referer) AS referer,
             MAX(CASE WHEN l.referer LIKE '<span class=%' THEN 1 ELSE 0 END) AS has_span_referer,
             MAX(CASE WHEN l.path LIKE '/llms%' THEN 1 ELSE 0 END) AS has_llms_path,
             MAX(CASE WHEN l.path LIKE '/admin/%' OR l.path LIKE '/admin'
                       OR l.path LIKE '/.aws/%' OR l.path LIKE '/.ssh/%' OR l.path LIKE '/.env%'
                       OR l.path LIKE '/.git/%' OR l.path LIKE '/etc/%'
                       OR l.path LIKE '/wp-admin%' OR l.path LIKE '/phpinfo%'
                       OR l.path LIKE '/phpmyadmin%' OR l.path LIKE '/.htaccess%'
                       OR l.path LIKE '/config.php%' OR l.path LIKE '/xmlrpc.php%'
                       OR l.path LIKE '%.log' OR l.path LIKE '%credentials%'
                       OR l.path LIKE '%/secrets%' OR l.path LIKE '%/auth.json%'
                  THEN 1 ELSE 0 END) AS has_scan_path,
             m.manual_type AS manual_type,
             CASE
               WHEN (julianday(MAX(l.created_at)) - julianday(MIN(l.created_at))) * 24 > 0
               THEN CAST(COUNT(*) AS REAL) / ((julianday(MAX(l.created_at)) - julianday(MIN(l.created_at))) * 24)
               ELSE CAST(COUNT(*) AS REAL) * 60
             END AS active_hit_rate
      FROM ip_logs l
      LEFT JOIN ip_meta m ON m.ip = l.ip
      WHERE l.created_at >= datetime('now', '-7 days')
        AND l.ip NOT IN (SELECT ip FROM ip_blacklist)
      GROUP BY date(l.created_at, 'localtime'), l.ip
    ),
    classified AS (SELECT *, ${classifyExpr} AS computed_type FROM day_ip)
    SELECT day, computed_type, COUNT(*) AS cnt
    FROM classified
    GROUP BY day, computed_type
    ORDER BY day
  `).all();

  // Génère les 7 derniers jours (localtime)
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }
  const result = days.map(day => ({
    day,
    human: 0, confirmed: 0, legit: 0, scraper: 0, strange: 0,
  }));
  for (const r of rows) {
    const entry = result.find(e => e.day === r.day);
    if (entry && r.computed_type in entry) entry[r.computed_type] = r.cnt;
  }
  return result;
}

function getIpDetail(ip, limit) {
  const lim = Math.min(500, Math.max(1, parseInt(limit) || 300));
  return db.prepare(
    `SELECT path, user_agent, user_id, created_at,
            referer, accept_language, sec_ch_ua, sec_ch_ua_platform, device_key,
            COALESCE(status_code, 0) AS status_code,
            COALESCE(sec_ch_ua_mobile, '') AS sec_ch_ua_mobile,
            COALESCE(sec_ch_ua_platform_version, '') AS sec_ch_ua_platform_version
     FROM ip_logs
     WHERE ip = ?
     ORDER BY created_at DESC
     LIMIT ?`
  ).all(ip, lim);
}

// Appareils distincts vus pour une IP (groupé par device_key)
function getIpDevices(ip) {
  return db.prepare(
    `SELECT device_key,
            MAX(user_agent) AS user_agent,
            MAX(sec_ch_ua)  AS sec_ch_ua,
            MAX(sec_ch_ua_platform) AS sec_ch_ua_platform,
            MAX(user_id)    AS user_id,
            COUNT(*)        AS hits,
            MIN(created_at) AS first_seen,
            MAX(created_at) AS last_seen
     FROM ip_logs
     WHERE ip = ? AND device_key != ''
     GROUP BY device_key
     ORDER BY last_seen DESC`
  ).all(ip);
}

// Notes sur une IP
function getIpNotes(ip) {
  return db.prepare(
    `SELECT id, device_key, note, created_at FROM ip_notes WHERE ip = ? ORDER BY created_at DESC`
  ).all(ip);
}

function addIpNote(ip, deviceKey, note) {
  db.prepare(
    `INSERT INTO ip_notes (ip, device_key, note, created_at) VALUES (?, ?, ?, ?)`
  ).run(ip, deviceKey || '', note.trim(), new Date().toISOString());
}

function deleteIpNote(id) {
  db.prepare(`DELETE FROM ip_notes WHERE id = ?`).run(id);
}

function recordAnonVisit(path, ip, userAgent) {
  const visitorId = anonVisitorId(ip, userAgent);
  const visitorType = classifyUA(userAgent);
  // Throttle : 1 enregistrement max par IP+path toutes les 10 minutes
  db.prepare(
    `INSERT INTO anon_page_visits (path, ip, user_agent, visitor_id, visitor_type, created_at)
     SELECT ?, ?, ?, ?, ?, ?
     WHERE NOT EXISTS (
       SELECT 1 FROM anon_page_visits
       WHERE path = ? AND ip = ? AND created_at > datetime('now', '-10 minutes')
     )`
  ).run(path, ip || '', userAgent || '', visitorId, visitorType, new Date().toISOString(), path, ip || '');
}

function getAnonStats(days, pathQ) {
  const d = Math.max(1, Math.min(365, parseInt(days) || 7));
  const filter = pathQ ? '%' + pathQ + '%' : null;
  const rows = db.prepare(
    `SELECT path,
            COUNT(*) as views,
            COUNT(DISTINCT ip) as unique_ips,
            COUNT(DISTINCT visitor_id) as unique_visitors,
            GROUP_CONCAT(DISTINCT visitor_id) as visitor_ids_raw,
            MAX(created_at) as last_seen,
            SUM(CASE WHEN visitor_type = 'human' THEN 1 ELSE 0 END) as cnt_human,
            SUM(CASE WHEN visitor_type = 'bot_ai' THEN 1 ELSE 0 END) as cnt_bot_ai,
            SUM(CASE WHEN visitor_type = 'bot_seo' THEN 1 ELSE 0 END) as cnt_bot_seo,
            SUM(CASE WHEN visitor_type = 'bot_sdk' THEN 1 ELSE 0 END) as cnt_bot_sdk,
            SUM(CASE WHEN visitor_type = 'bot_monitor' THEN 1 ELSE 0 END) as cnt_bot_monitor,
            SUM(CASE WHEN visitor_type = 'bot_unknown' OR visitor_type = 'unknown' THEN 1 ELSE 0 END) as cnt_bot_unknown
     FROM anon_page_visits
     WHERE created_at >= datetime('now', '-' || ? || ' days')
       AND (? IS NULL OR path LIKE ?)
     GROUP BY path
     ORDER BY views DESC
     LIMIT 200`
  ).all(d, filter, filter).map(function(r) {
    const visitorIds = r.visitor_ids_raw
      ? r.visitor_ids_raw.split(',').filter(Boolean).slice(0, 8) // max 8 badges
      : [];
    return {
      path: r.path,
      label: pathToLabel(r.path),
      isScan: isScanPath(r.path),
      views: r.views,
      unique_ips: r.unique_ips,
      unique_visitors: r.unique_visitors,
      visitor_ids: visitorIds,
      last_seen: r.last_seen,
      types: {
        human: r.cnt_human || 0,
        bot_ai: r.cnt_bot_ai || 0,
        bot_seo: r.cnt_bot_seo || 0,
        bot_sdk: r.cnt_bot_sdk || 0,
        bot_monitor: r.cnt_bot_monitor || 0,
        bot_unknown: r.cnt_bot_unknown || 0,
      },
    };
  });
  const daily = db.prepare(
    `SELECT DATE(created_at) as day, COUNT(*) as views, COUNT(DISTINCT ip) as unique_ips
     FROM anon_page_visits
     WHERE created_at >= datetime('now', '-' || ? || ' days')
     GROUP BY day
     ORDER BY day DESC`
  ).all(d);
  return { rows, daily };
}

function getVisitorProfile(visitorId) {
  if (!visitorId) return null;
  const visits = db.prepare(
    `SELECT id, path, created_at, visitor_type
     FROM anon_page_visits
     WHERE visitor_id = ?
     ORDER BY created_at ASC
     LIMIT 500`
  ).all(visitorId);
  if (!visits.length) return null;
  const uaRow = db.prepare(
    `SELECT user_agent FROM anon_page_visits WHERE visitor_id = ? AND user_agent != '' LIMIT 1`
  ).get(visitorId);
  const paths = visits.map(function(v) { return v.path; });
  const uniquePaths = new Set(paths);
  return {
    visitorId: visitorId,
    visits: visits,
    firstSeen: visits[0].created_at,
    lastSeen: visits[visits.length - 1].created_at,
    totalPages: visits.length,
    uniquePages: uniquePaths.size,
    userAgent: uaRow ? uaRow.user_agent : '',
  };
}

function getAnonVisitorList(days) {
  const d = Math.max(1, Math.min(365, parseInt(days) || 30));
  return db.prepare(
    `SELECT visitor_id as visitorId,
            COUNT(*) as totalPages,
            COUNT(DISTINCT path) as uniquePages,
            MIN(created_at) as firstSeen,
            MAX(created_at) as lastSeen,
            MAX(visitor_type) as visitorType,
            MAX(user_agent) as userAgent
     FROM anon_page_visits
     WHERE created_at >= datetime('now', '-' || ? || ' days')
     GROUP BY visitor_id
     ORDER BY lastSeen DESC
     LIMIT 100`
  ).all(d);
}

// connection_logs ne trace que les connexions explicites (saisie du mot de
// passe). Pour savoir aussi quand un profil est "juste sur le site", on
// enregistre un ping discret à chaque requête dynamique (voir server.js),
// throttlé pour ne pas remplir la table à chaque clic.
const ACTIVITY_PING_THROTTLE_MS = 3 * 60 * 1000; // 1 ping max toutes les 3 min / profil
const ACTIVITY_SESSION_GAP_MS = 30 * 60 * 1000; // > 30 min sans ping = nouvelle session

try { db.exec("ALTER TABLE activity_pings ADD COLUMN page_label TEXT NOT NULL DEFAULT ''"); } catch (_) {}

// Convertit un chemin URL en libellé lisible pour les logs admin.
// Pour les pages dynamiques (/wiki/:id, /recompenses/:id), fait une requête DB.
function pathToLabel(path) {
  if (!path) return 'Inconnu';
  // Normalise : retire query string et trailing slash
  const clean = path.split('?')[0].replace(/\/$/, '') || '/';

  if (clean.startsWith('/uploads/')) return null; // asset statique, ne pas logger

  // ── Endpoints API / background — jamais de vraies pages, ne pas logger ────
  if (clean === '/lootbox/status') return null;
  if (clean.startsWith('/lootbox/')) return null;
  if (clean === '/set-lang') return null;
  if (clean.startsWith('/messages/friends')) return null;
  if (clean.startsWith('/favoris/parametres')) return null;
  if (clean.startsWith('/favoris/bienvenue')) return null;
  if (clean.startsWith('/ponhgup/')) return null;   // actions admin
  if (/\/(save|flag|status|autosave|settings)(\/|$)/.test(clean)) return null;
  // ─────────────────────────────────────────────────────────────────────────

  if (clean === '/') return 'Accueil';
  if (clean === '/wiki') return 'Accueil Codex';
  if (clean === '/jeux') return 'Jeu / Arcade';
  if (clean === '/galerie') return 'Galerie';
  if (clean === '/bd') return 'BD';
  if (clean === '/histoires') return 'Histoires';
  if (clean === '/quiz') return 'Quiz';
  if (clean === '/quizz') return 'Quiz';

  const quizzMatch = clean.match(/^\/quizz\/(\d+)/);
  if (quizzMatch) {
    const row = db.prepare("SELECT title FROM custom_quizzes WHERE id = ?").get(Number(quizzMatch[1]));
    return row ? 'Quiz : ' + row.title : 'Quiz';
  }

  if (clean === '/profil') return 'Profil';
  if (clean === '/favoris') return 'Navigation téléphone principal';
  if (clean === '/favoris/coffre') return 'Coffre';
  if (clean === '/ponhgup') return 'Admin';

  const wikiMatch = clean.match(/^\/wiki\/(\d+)/);
  if (wikiMatch) {
    const row = db.prepare("SELECT title FROM wiki_pages WHERE id = ?").get(Number(wikiMatch[1]));
    return row ? 'Codex : ' + row.title : 'Codex';
  }

  const recompMatch = clean.match(/^\/recompenses\/(\d+)/);
  if (recompMatch) {
    const row = db.prepare("SELECT name FROM protagonistes WHERE id = ?").get(Number(recompMatch[1]));
    return row ? 'Carte : ' + row.name : 'Récompenses';
  }

  const bdMatch = clean.match(/^\/bd\/(\d+)/);
  if (bdMatch) {
    const row = db.prepare("SELECT title FROM bd_books WHERE id = ?").get(Number(bdMatch[1])) ||
                db.prepare("SELECT title FROM bd_chapters WHERE id = ?").get(Number(bdMatch[1]));
    return row ? 'BD : ' + row.title : 'BD';
  }

  const histMatch = clean.match(/^\/histoires\/(\d+)/);
  if (histMatch) {
    const row = db.prepare("SELECT title FROM stories WHERE id = ?").get(Number(histMatch[1]));
    return row ? 'Histoire : ' + row.title : 'Histoires';
  }

  const protMatch = clean.match(/^\/protagonistes\/(\d+)/);
  if (protMatch) {
    const row = db.prepare("SELECT name FROM protagonistes WHERE id = ?").get(Number(protMatch[1]));
    return row ? 'Personnage : ' + row.name : 'Personnages';
  }
  if (clean === '/protagonistes') return 'Personnages';

  const nouvelleMatch = clean.match(/^\/histoires\/(\d+)/);
  if (nouvelleMatch) {
    const row = db.prepare("SELECT title FROM nouvelles WHERE id = ?").get(Number(nouvelleMatch[1]));
    return row ? 'Histoire : ' + row.title : 'Histoires';
  }

  const parodyMatch = clean.match(/^\/parodies\/([^/]+)/);
  if (parodyMatch) {
    const name = decodeURIComponent(parodyMatch[1]);
    return 'Parodie : ' + name;
  }
  if (clean === '/parodies') return 'Parodies';

  // Fallback : nettoie le chemin pour qu'il soit lisible
  return clean.replace(/^\//, '').split('/').map(function(s) {
    return s.charAt(0).toUpperCase() + s.slice(1);
  }).join(' / ');
}

function recordActivityPing(userId, path) {
  if (!userId) return;
  const last = db
    .prepare("SELECT created_at, page_label FROM activity_pings WHERE user_id = ? ORDER BY id DESC LIMIT 1")
    .get(userId);
  const now = Date.now();
  const label = pathToLabel(path);
  if (!label) return; // asset statique, on ignore
  // Throttle uniquement si c'est la même page que la dernière ; un changement
  // de page est toujours enregistré pour ne pas perdre de transitions.
  if (last &&
      last.page_label === label &&
      now - new Date(last.created_at).getTime() < ACTIVITY_PING_THROTTLE_MS) return;
  const iso = new Date(now).toISOString();
  db.prepare("INSERT INTO activity_pings (user_id, created_at, page_label) VALUES (?, ?, ?)").run(userId, iso, label);
  db.prepare("UPDATE users SET last_active_at = ?, last_path = ? WHERE id = ?").run(iso, path || null, userId);
}

// Regroupe les pings bruts en "sessions" de présence : deux pings séparés de
// plus de ACTIVITY_SESSION_GAP_MS appartiennent à deux passages distincts sur
// le site. La durée d'une session est l'écart entre son premier et son
// dernier ping (sous-estimée pour une session à un seul ping, faute de mieux).
function listActivitySessions(userId, limit) {
  const pings = db
    .prepare("SELECT created_at, page_label FROM activity_pings WHERE user_id = ? ORDER BY id DESC LIMIT 1000")
    .all(userId)
    .map(function(r) { return { t: new Date(r.created_at).getTime(), label: r.page_label || '' }; })
    .sort(function(a, b) { return a.t - b.t; });

  const sessions = [];
  pings.forEach(function(p) {
    const current = sessions[sessions.length - 1];
    if (current && p.t - current.end <= ACTIVITY_SESSION_GAP_MS) {
      current.end = p.t;
      current.pings += 1;
      if (p.label && !current.pages.includes(p.label)) current.pages.push(p.label);
    } else {
      sessions.push({ start: p.t, end: p.t, pings: 1, pages: p.label ? [p.label] : [] });
    }
  });

  return sessions.reverse().slice(0, limit || 30).map(function(s) {
    return {
      start: new Date(s.start).toISOString(),
      end: new Date(s.end).toISOString(),
      durationMinutes: Math.max(1, Math.round((s.end - s.start) / 60000)),
      pings: s.pings,
      pages: s.pages,
    };
  });
}

// Retourne les pings récents d'un utilisateur filtrés par type de page
function listPagePingsForUser(userId, limit) {
  const rows = db.prepare(
    "SELECT created_at, page_label FROM activity_pings WHERE user_id = ? AND page_label != '' ORDER BY id DESC LIMIT ?"
  ).all(userId, (limit || 200));
  // Déduplique : garde seulement le ping le plus récent par label
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    if (!seen.has(r.page_label)) {
      seen.add(r.page_label);
      out.push({ label: r.page_label, at: r.created_at });
    }
  }
  return out;
}

function getRecentActivity(userId) {
  const sessions = listActivitySessions(userId, 4); // déjà trié récent en premier
  const user = db.prepare("SELECT last_active_at, last_path, last_login_at FROM users WHERE id = ?").get(userId);
  const lastActiveAt = user ? (user.last_active_at || user.last_login_at || null) : null;
  return {
    // start/end convertis en ms pour le client (listActivitySessions retourne des ISO strings)
    sessions: sessions.map(function(s) { return { start: new Date(s.start).getTime(), end: new Date(s.end).getTime() }; }),
    lastActiveAt: lastActiveAt,
    lastPath: user ? (user.last_path || null) : null,
  };
}

function setGalleryImageFeatured(id, featured) {
  db.prepare("UPDATE gallery_images SET featured = ? WHERE id = ?").run(featured ? 1 : 0, id);
}

function renameTagEverywhere(oldTag, newTag) {
  const now = new Date().toISOString();
  const tables = [
    { name: "wiki_pages",      hasUpdatedAt: true  },
    { name: "gallery_images",  hasUpdatedAt: true  },
    { name: "bd_books",        hasUpdatedAt: true  },
    { name: "links",           hasUpdatedAt: false },
  ];
  for (const { name, hasUpdatedAt } of tables) {
    const rows = db.prepare(`SELECT id, tags FROM ${name}`).all();
    for (const row of rows) {
      try {
        const tags = JSON.parse(row.tags || "[]");
        const normOld = normalizeTagStr(oldTag);
        const idx = tags.findIndex((t) => normalizeTagStr(t) === normOld);
        if (idx === -1) continue;
        tags[idx] = newTag;
        if (hasUpdatedAt) {
          db.prepare(`UPDATE ${name} SET tags = ?, updated_at = ? WHERE id = ?`)
            .run(JSON.stringify(tags), now, row.id);
        } else {
          db.prepare(`UPDATE ${name} SET tags = ? WHERE id = ?`)
            .run(JSON.stringify(tags), row.id);
        }
      } catch (_) {}
    }
  }
  // Déplace les métadonnées vers le nouveau nom
  const meta = db.prepare("SELECT type, category, parent, subcategory FROM tag_meta WHERE tag = ?").get(oldTag);
  if (meta) {
    db.prepare("DELETE FROM tag_meta WHERE tag = ?").run(oldTag);
    db.prepare("INSERT OR IGNORE INTO tag_meta (tag, type, category, parent, subcategory) VALUES (?, ?, ?, ?, ?)").run(newTag, meta.type, meta.category || "autre", meta.parent || "", meta.subcategory || "");
  }
  // Si oldTag était un parent, mettre à jour toutes les déclinaisons qui le référencent
  db.prepare("UPDATE tag_meta SET parent = ? WHERE parent = ?").run(newTag, oldTag);
}

// ── Custom Quizzes ───────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS custom_quizzes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT DEFAULT '',
    featured INTEGER DEFAULT 0,
    created_at INTEGER DEFAULT (unixepoch()),
    updated_at INTEGER DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS custom_quiz_parts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quiz_id INTEGER NOT NULL REFERENCES custom_quizzes(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS custom_quiz_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quiz_id INTEGER NOT NULL REFERENCES custom_quizzes(id) ON DELETE CASCADE,
    part_id INTEGER REFERENCES custom_quiz_parts(id) ON DELETE SET NULL,
    position INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'gradient',
    options TEXT DEFAULT '[]'
  );
  CREATE TABLE IF NOT EXISTS custom_quiz_answers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    quiz_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    answers TEXT DEFAULT '{}',
    completed INTEGER DEFAULT 0,
    updated_at INTEGER DEFAULT (unixepoch()),
    UNIQUE(quiz_id, user_id)
  );
`);
// Migration : ajouter part_id si la colonne n'existe pas encore
if (!db.prepare("SELECT * FROM pragma_table_info('custom_quiz_questions') WHERE name='part_id'").get()) {
  db.exec("ALTER TABLE custom_quiz_questions ADD COLUMN part_id INTEGER REFERENCES custom_quiz_parts(id) ON DELETE SET NULL");
}
if (!db.prepare("SELECT * FROM pragma_table_info('custom_quizzes') WHERE name='duration'").get()) {
  db.exec("ALTER TABLE custom_quizzes ADD COLUMN duration INTEGER DEFAULT NULL");
}
if (!db.prepare("SELECT * FROM pragma_table_info('custom_quizzes') WHERE name='category'").get()) {
  db.exec("ALTER TABLE custom_quizzes ADD COLUMN category TEXT NOT NULL DEFAULT 'fondements'");
}
if (!db.prepare("SELECT * FROM pragma_table_info('custom_quiz_questions') WHERE name='has_sides'").get()) {
  db.exec("ALTER TABLE custom_quiz_questions ADD COLUMN has_sides INTEGER DEFAULT 0");
}
// "Tendance" de la question ('positive'/'negative'/NULL) : petite flèche
// verte/rouge affichée à côté du texte pour lever toute ambiguïté sur le
// sens d'une question (aimer / ne pas aimer), sans avoir à la reformuler.
if (!db.prepare("SELECT * FROM pragma_table_info('custom_quiz_questions') WHERE name='tendency'").get()) {
  db.exec("ALTER TABLE custom_quiz_questions ADD COLUMN tendency TEXT DEFAULT NULL");
}
if (!db.prepare("SELECT * FROM pragma_table_info('custom_quiz_answers') WHERE name='practiced'").get()) {
  db.exec("ALTER TABLE custom_quiz_answers ADD COLUMN practiced TEXT DEFAULT '{}'");
}
if (!db.prepare("SELECT * FROM pragma_table_info('custom_quiz_answers') WHERE name='interested'").get()) {
  db.exec("ALTER TABLE custom_quiz_answers ADD COLUMN interested TEXT DEFAULT '{}'");
}
if (!db.prepare("SELECT * FROM pragma_table_info('custom_quiz_questions') WHERE name='subtype'").get()) {
  db.exec("ALTER TABLE custom_quiz_questions ADD COLUMN subtype TEXT DEFAULT NULL");
}
if (!db.prepare("SELECT * FROM pragma_table_info('custom_quiz_questions') WHERE name='wiki_link_id'").get()) {
  db.exec("ALTER TABLE custom_quiz_questions ADD COLUMN wiki_link_id INTEGER DEFAULT NULL");
}

// ── Profil Quiz ─────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS profil_quiz_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS profil_quiz_axes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type_id INTEGER NOT NULL REFERENCES profil_quiz_types(id) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    name TEXT NOT NULL,
    pole1_code TEXT NOT NULL,
    pole1_label TEXT NOT NULL,
    pole2_code TEXT NOT NULL,
    pole2_label TEXT NOT NULL,
    is_position INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS profil_quiz_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type_id INTEGER NOT NULL REFERENCES profil_quiz_types(id) ON DELETE CASCADE,
    axis_id INTEGER NOT NULL REFERENCES profil_quiz_axes(id) ON DELETE CASCADE,
    pole INTEGER NOT NULL DEFAULT 1,
    text TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS profil_quiz_archetypes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type_id INTEGER NOT NULL REFERENCES profil_quiz_types(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    world TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS profil_quiz_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type_id INTEGER NOT NULL REFERENCES profil_quiz_types(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL,
    answers TEXT NOT NULL DEFAULT '{}',
    scores TEXT NOT NULL DEFAULT '{}',
    result_code TEXT NOT NULL DEFAULT '',
    result_position TEXT NOT NULL DEFAULT '',
    result_archetype TEXT NOT NULL DEFAULT '',
    completed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Migration : dédoublonne les termes_dérivés dans wiki_pages.meta (one-time, idempotent)
(function deduplicateDerivedTerms() {
  try {
    const rows = db.prepare("SELECT id, meta FROM wiki_pages WHERE meta IS NOT NULL AND meta != '{}'").all();
    const upd  = db.prepare("UPDATE wiki_pages SET meta=? WHERE id=?");
    for (const row of rows) {
      try {
        const meta = JSON.parse(row.meta);
        if (!Array.isArray(meta.termes_derives) || meta.termes_derives.length === 0) continue;
        const seen = new Set();
        const deduped = meta.termes_derives.reduce((acc, t) => {
          const isStr = typeof t === "string";
          const term  = (isStr ? t : (t.term || "")).toLowerCase();
          if (!term || seen.has(term)) return acc;
          seen.add(term);
          acc.push(isStr ? term : { ...t, term });
          return acc;
        }, []);
        const changed = deduped.length !== meta.termes_derives.length
          || deduped.some((t, i) => {
            const orig = meta.termes_derives[i];
            const origTerm = typeof orig === "string" ? orig : (orig.term || "");
            const newTerm  = typeof t    === "string" ? t    : (t.term    || "");
            return origTerm !== newTerm;
          });
        if (changed) {
          meta.termes_derives = deduped;
          upd.run(JSON.stringify(meta), row.id);
        }
      } catch (_) {}
    }
  } catch (_) {}
})();

// Migration : normalise tous les tags existants (minuscules + séparateurs → tirets)
(function normalizeExistingTags() {
  function _norm(t) {
    return String(t || "").toLowerCase().trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  }
  const tagTables = ['wiki_pages', 'gallery_images', 'bd_books', 'links', 'nouvelles', 'protagonistes'];
  for (const table of tagTables) {
    try {
      const rows = db.prepare(`SELECT id, tags FROM ${table} WHERE tags IS NOT NULL AND tags != '[]'`).all();
      const upd  = db.prepare(`UPDATE ${table} SET tags=? WHERE id=?`);
      for (const row of rows) {
        try {
          const arr  = JSON.parse(row.tags);
          const seen = new Set();
          const norm = JSON.stringify(arr.map(_norm).filter(t => {
            if (!t) return false;
            const k = t.replace(/-/g, '');
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          }));
          if (norm !== row.tags) upd.run(norm, row.id);
        } catch (_) {}
      }
    } catch (_) {}
  }
  // Normalise aussi les clés de tag_meta
  try {
    const metaRows = db.prepare("SELECT tag FROM tag_meta").all();
    for (const row of metaRows) {
      const n = _norm(row.tag);
      if (n !== row.tag) {
        db.prepare("UPDATE tag_meta SET tag=? WHERE tag=?").run(n, row.tag);
      }
    }
  } catch (_) {}
})();

// Seed "Profil principal"
(function seedProfilPrincipal() {
  db.prepare("INSERT OR IGNORE INTO profil_quiz_types (slug, name, description) VALUES (?,?,?)").run(
    'principal', 'Profil principal', "Découvrez votre façon de vivre le désir à travers cinq axes."
  );
  const typeRow = db.prepare("SELECT id FROM profil_quiz_types WHERE slug='principal'").get();
  if (!typeRow) return;
  const typeId = typeRow.id;

  const axesDef = [
    { slug: 'rythme',    name: 'Rythme',    pole1_code: 'D', pole1_label: 'Doux',             pole2_code: 'B', pole2_label: 'Brutal',           is_position: 0, sort_order: 0 },
    { slug: 'moteur',    name: 'Moteur',    pole1_code: 'L', pole1_label: 'Lien',              pole2_code: 'P', pole2_label: 'Physique',          is_position: 0, sort_order: 1 },
    { slug: 'nouveaute', name: 'Nouveauté', pole1_code: 'C', pole1_label: 'Confort',           pole2_code: 'E', pole2_label: 'Expérimental',      is_position: 0, sort_order: 2 },
    { slug: 'scenario',  name: 'Scénario',  pole1_code: 'S', pole1_label: 'Spontané',          pole2_code: 'M', pole2_label: 'Mise en scène',     is_position: 0, sort_order: 3 },
    { slug: 'plaisir',   name: 'Plaisir',   pole1_code: 'O', pole1_label: 'Offrir',            pole2_code: 'R', pole2_label: 'Recevoir',          is_position: 0, sort_order: 4 },
    { slug: 'position',  name: 'Position',  pole1_code: 'D', pole1_label: 'Mener',             pole2_code: 'S', pole2_label: 'Se laisser mener',  is_position: 1, sort_order: 5 },
  ];
  const axesCount = db.prepare("SELECT COUNT(*) as n FROM profil_quiz_axes WHERE type_id=?").get(typeId).n;
  if (axesCount === 0) {
    const insertAxis = db.prepare("INSERT INTO profil_quiz_axes (type_id, slug, name, pole1_code, pole1_label, pole2_code, pole2_label, is_position, sort_order) VALUES (?,?,?,?,?,?,?,?,?)");
    for (const a of axesDef) {
      insertAxis.run(typeId, a.slug, a.name, a.pole1_code, a.pole1_label, a.pole2_code, a.pole2_label, a.is_position, a.sort_order);
    }
  }

  function axisId(slug) { return db.prepare("SELECT id FROM profil_quiz_axes WHERE type_id=? AND slug=?").get(typeId, slug).id; }

  const qCount = db.prepare("SELECT COUNT(*) as n FROM profil_quiz_questions WHERE type_id=?").get(typeId).n;
  if (qCount === 0) {
    const insertQ = db.prepare("INSERT INTO profil_quiz_questions (type_id, axis_id, pole, text, sort_order) VALUES (?,?,?,?,?)");
    const questions = [
      // Rythme pole 1
      { slug: 'rythme', pole: 1, text: "J'aime que chaque geste prenne son temps." },
      { slug: 'rythme', pole: 1, text: "La douceur me touche plus que la force." },
      { slug: 'rythme', pole: 1, text: "J'ai besoin de me sentir libre de mes mouvements, sans rien qui me retienne." },
      { slug: 'rythme', pole: 1, text: "Même une légère douleur suffit à me couper l'envie." },
      // Rythme pole 2
      { slug: 'rythme', pole: 2, text: "J'aime quand l'intensité monte vite." },
      { slug: 'rythme', pole: 2, text: "Un peu de rudesse me plaît plus qu'une douceur constante." },
      { slug: 'rythme', pole: 2, text: "Être tenu fermement, ou tenir l'autre, m'excite." },
      { slug: 'rythme', pole: 2, text: "Une pointe de douleur peut renforcer mon plaisir." },
      // Moteur pole 1
      { slug: 'moteur', pole: 1, text: "Sans confiance construite avec l'autre, le désir ne vient pas." },
      { slug: 'moteur', pole: 1, text: "Je ne peux pas avoir envie de quelqu'un que je connais mal." },
      { slug: 'moteur', pole: 1, text: "Ce qui me touche le plus dans l'acte, c'est ce qui nous lie." },
      { slug: 'moteur', pole: 1, text: "La complicité avec l'autre compte plus que son physique." },
      // Moteur pole 2
      { slug: 'moteur', pole: 2, text: "Une forte attirance physique suffit à me donner envie, même sans bien connaître la personne." },
      { slug: 'moteur', pole: 2, text: "Je peux désirer quelqu'un sans éprouver de sentiments pour lui." },
      { slug: 'moteur', pole: 2, text: "Le désir peut naître d'un regard, d'une silhouette, d'un contact de peau." },
      { slug: 'moteur', pole: 2, text: "Pour que l'acte me plaise, une relation construite n'est pas nécessaire." },
      // Nouveauté pole 1
      { slug: 'nouveaute', pole: 1, text: "Je retrouve toujours avec plaisir ce que nous connaissons déjà." },
      { slug: 'nouveaute', pole: 1, text: "Je préfère approfondir ce qui marche plutôt que chercher autre chose." },
      { slug: 'nouveaute', pole: 1, text: "Savoir à l'avance ce qui va se passer me met à l'aise." },
      { slug: 'nouveaute', pole: 1, text: "Un geste répété avec attention vaut mieux qu'une nouveauté incertaine." },
      // Nouveauté pole 2
      { slug: 'nouveaute', pole: 2, text: "Je m'ennuie si l'on refait toujours la même chose." },
      { slug: 'nouveaute', pole: 2, text: "L'idée d'essayer quelque chose que je n'ai jamais fait m'attire." },
      { slug: 'nouveaute', pole: 2, text: "J'aime être surpris, même au risque d'être déçu." },
      { slug: 'nouveaute', pole: 2, text: "Chercher de nouvelles façons de faire fait partie de mon plaisir." },
      // Scénario pole 1
      { slug: 'scenario', pole: 1, text: "Les meilleurs moments sont ceux que personne n'avait prévus." },
      { slug: 'scenario', pole: 1, text: "Je préfère que l'envie naisse de l'instant plutôt que d'un plan." },
      { slug: 'scenario', pole: 1, text: "Préparer à l'avance refroidit mon envie." },
      { slug: 'scenario', pole: 1, text: "J'aime que tout se passe sans mise en place, au gré de l'humeur." },
      // Scénario pole 2
      { slug: 'scenario', pole: 2, text: "J'aime attendre un moment fixé à l'avance." },
      { slug: 'scenario', pole: 2, text: "Un cadre pensé (lieu, ambiance, tenue) fait monter mon désir." },
      { slug: 'scenario', pole: 2, text: "J'aime imaginer un scénario ou un rôle avec l'autre." },
      { slug: 'scenario', pole: 2, text: "L'attente et la préparation font partie de mon plaisir." },
      // Plaisir pole 1
      { slug: 'plaisir', pole: 1, text: "Voir l'autre prendre du plaisir est ce qui me plaît le plus." },
      { slug: 'plaisir', pole: 1, text: "Je suis plus heureux quand l'autre est comblé que quand je le suis." },
      { slug: 'plaisir', pole: 1, text: "Je suis plus attentif aux réactions de l'autre qu'aux miennes." },
      { slug: 'plaisir', pole: 1, text: "Mon plaisir vient surtout de celui que je donne." },
      // Plaisir pole 2
      { slug: 'plaisir', pole: 2, text: "Mon propre plaisir est ce que je cherche en premier." },
      { slug: 'plaisir', pole: 2, text: "J'aime me concentrer sur mes propres sensations." },
      { slug: 'plaisir', pole: 2, text: "J'ai besoin de me sentir comblé pour être pleinement présent." },
      { slug: 'plaisir', pole: 2, text: "Je sais dire ce que j'aime, et j'aime le recevoir." },
      // Position pole 1
      { slug: 'position', pole: 1, text: "J'aime proposer et décider de la suite." },
      { slug: 'position', pole: 1, text: "J'aime que l'autre compte sur moi pour donner le cap." },
      { slug: 'position', pole: 1, text: "Prendre l'initiative me procure du plaisir." },
      { slug: 'position', pole: 1, text: "J'aime guider ce qui se passe." },
      // Position pole 2
      { slug: 'position', pole: 2, text: "J'aime laisser l'autre décider à ma place." },
      { slug: 'position', pole: 2, text: "Lâcher prise et me confier est un vrai plaisir." },
      { slug: 'position', pole: 2, text: "J'aime que l'autre prenne l'initiative." },
      { slug: 'position', pole: 2, text: "Me laisser guider me détend." },
    ];
    questions.forEach((q, i) => insertQ.run(typeId, axisId(q.slug), q.pole, q.text, i));
  }

  const archetypesDef = [
    // Eau (DL)
    { code: 'DLCSO', name: 'Dauphin',       world: 'Eau', description: "Préfère rester sur ce qui est connu. L'acte n'est pas préparé, il vient naturellement, comme un jeu. Le plaisir de l'autre passe en premier : le Dauphin offre une présence joyeuse et chaleureuse, un guide fidèle qui reste à ses côtés dans les eaux qu'ils connaissent bien." },
    { code: 'DLCSR', name: 'Tortue marine', world: 'Eau', description: "Préfère rester sur ce qui est connu. L'acte n'est pas préparé, il vient naturellement, sans hâte. Son propre plaisir compte d'abord, et il le savoure avec sérénité, comme la tortue retrouve chaque année la plage qui l'a vue naître." },
    { code: 'DLCMO', name: 'Loutre',         world: 'Eau', description: "Préfère rester sur ce qui est connu, mais soigne les moments qui comptent. Comme les loutres qui s'enroulent dans les algues et se tiennent par la patte pour ne pas se perdre, le plaisir offert au partenaire est fait d'attention et d'attachement." },
    { code: 'DLCMR', name: 'Cygne',          world: 'Eau', description: "Préfère rester sur ce qui est connu, mais apprécie beaucoup les mises en scène et les préparations soignées. Comme le cygne qui forme un couple durable, savoure son propre plaisir au cœur d'un cérémonial élégant, auprès d'un partenaire de confiance." },
    { code: 'DLESO', name: 'Hippocampe',     world: 'Eau', description: "Sans préparation, aime explorer de nouvelles choses et emmener son partenaire vers de nouveaux rivages pour les lui offrir, comme l'hippocampe des légendes qui porte ses passagers à travers les mers." },
    { code: 'DLESR', name: 'Carpe-dragon',   world: 'Eau', description: "Sans préparation, aime expérimenter de nouvelles choses pour de nouvelles sensations, porté par le rêve de se transformer, comme la carpe qui remonte la cascade pour devenir dragon." },
    { code: 'DLEMO', name: 'Dragon des mers',world: 'Eau', description: "Invente une histoire pour l'autre : expérimente de nouvelles choses, prépare la mise en scène et la lui offre, comme le dragon des légendes qui bâtit un palais de corail pour son invité." },
    { code: 'DLEMR', name: 'Licorne des mers',world:'Eau', description: "Aime expérimenter et savourer une mise en scène nouvelle, personnage rare et précieux d'un récit où son propre plaisir est au centre, à l'image du narval que les légendes ont pris pour une licorne." },
    // Air (DP)
    { code: 'DPCSO', name: 'Colibri',        world: 'Air', description: "Préfère rester sur ce qui est connu. L'acte n'est pas préparé, il vient naturellement, avec légèreté. Le plaisir de l'autre passe en premier : comme le colibri qui s'arrête en plein vol pour effleurer chaque fleur." },
    { code: 'DPCSR', name: 'Chouette',       world: 'Air', description: "Préfère rester sur ce qui est connu. L'acte n'est pas préparé, dans le silence et la douceur d'un plumage de velours. Son propre plaisir compte d'abord : savoure chaque sensation, comme la chouette qui glisse sans un bruit." },
    { code: 'DPCMO', name: 'Oiseau jardinier',world:'Air', description: "Préfère rester sur ce qui est connu, mais soigne chaque détail de la préparation pour offrir à son partenaire des sensations précises. Comme l'oiseau jardinier qui orne son berceau de fleurs et d'objets choisis." },
    { code: 'DPCMR', name: 'Flamant rose',   world: 'Air', description: "Préfère rester sur ce qui est connu, mais apprécie les préparations et les cadres soignés. Y savoure son propre plaisir, sans se presser, avec l'élégance du flamant qui danse en équilibre dans l'eau tiède." },
    { code: 'DPESO', name: 'Pégase',          world: 'Air', description: "Sans préparation, aime expérimenter de nouvelles sensations et emmener son partenaire vers des hauteurs inconnues, offertes comme un envol." },
    { code: 'DPESR', name: 'Zéphyr',         world: 'Air', description: "Sans préparation, butine de nouvelles sensations au gré de l'instant, comme le vent doux qui effleure tout sur son passage. Son plaisir est dans la découverte." },
    { code: 'DPEMO', name: 'Hippogriffe',    world: 'Air', description: "Compose pour l'autre une expérience sensorielle nouvelle et la prépare comme une mise en scène à lui offrir, à l'image de l'hippogriffe des légendes, monture de l'inspiration poétique." },
    { code: 'DPEMR', name: 'Oiseau de paradis',world:'Air',description: "Aime expérimenter et savourer une mise en scène sensorielle élaborée, où son propre plaisir est au centre, comme l'oiseau que les légendes disaient vivant dans l'air et nourri de rosée." },
    // Terre (BL)
    { code: 'BLCSO', name: 'Loup',           world: 'Terre', description: "Préfère rester sur ce qui est connu. L'acte n'est pas préparé, avec intensité. Le plaisir de l'autre passe en premier : comme le loup fidèle à sa meute, offre toute son ardeur à son partenaire, avec une loyauté sans faille." },
    { code: 'BLCSR', name: 'Ours',           world: 'Terre', description: "Préfère rester sur ce qui est connu. L'acte n'est pas préparé, avec force. Son propre plaisir compte d'abord, et il le savoure pleinement dans la sécurité d'un lieu et d'un partenaire connus, comme l'ours dans sa tanière." },
    { code: 'BLCMO', name: 'Éléphant',       world: 'Terre', description: "Préfère rester sur ce qui est connu, mais prépare avec soin les moments pour offrir à son partenaire une intensité façonnée avec patience, comme l'éléphant qui n'oublie rien et veille sur les siens." },
    { code: 'BLCMR', name: 'Cerf',           world: 'Terre', description: "Préfère rester sur ce qui est connu, mais apprécie les rendez-vous et les rituels préparés. Y vit son propre plaisir avec ferveur, comme le cerf qui retrouve chaque automne la clairière du brame." },
    { code: 'BLESO', name: 'Griffon',        world: 'Terre', description: "Sans préparation, aime expérimenter de nouvelles choses intenses, qu'il ouvre à son partenaire comme des chemins vers des trésors cachés, à l'image du griffon qui veille sur l'or des montagnes." },
    { code: 'BLESR', name: 'Kitsune',        world: 'Terre', description: "Sans préparation, aime expérimenter de nouvelles choses intenses pour vivre ses propres sensations fortes, comme le renard-esprit aux neuf queues, curieux et fidèle à ceux qu'il aime." },
    { code: 'BLEMO', name: 'Sphinx',         world: 'Terre', description: "Écrit pour l'autre une histoire intense : expérimente de nouvelles choses, prépare la mise en scène et la lui offre, avec la tension d'une énigme, comme le sphinx qui garde son mystère." },
    { code: 'BLEMR', name: 'Qilin',          world: 'Terre', description: "Aime expérimenter et vivre une mise en scène intense et nouvelle, où son propre plaisir est au centre, comme le qilin rare et majestueux dont l'apparition marque les grands moments." },
    // Feu (BP)
    { code: 'BPCSO', name: 'Tigre',          world: 'Feu', description: "Préfère rester sur ce qui est connu. L'acte n'est pas préparé, avec force. Le plaisir de l'autre passe en premier : comme le tigre qui évolue avec aisance sur un territoire qu'il connaît, offre à son partenaire une puissance solide et sûre." },
    { code: 'BPCSR', name: 'Lion',           world: 'Feu', description: "Préfère rester sur ce qui est connu. L'acte n'est pas préparé, avec force. Son propre plaisir compte d'abord, et il le savoure pleinement, avec l'assurance du lion qui se prélasse au soleil." },
    { code: 'BPCMO', name: 'Lynx',           world: 'Feu', description: "Préfère rester sur ce qui est connu, mais prépare le moment avec patience pour offrir à son partenaire une intensité précise, au bon instant, comme le lynx dont le regard ne manque aucun détail." },
    { code: 'BPCMR', name: 'Léopard',        world: 'Feu', description: "Préfère rester sur ce qui est connu, mais apprécie les rendez-vous et les cadres préparés. Y savoure son propre plaisir avec une intensité concentrée, comme le léopard qui retrouve son arbre et y prend tout son temps." },
    { code: 'BPESO', name: 'Salamandre',     world: 'Feu', description: "Sans préparation, aime expérimenter de nouvelles choses intenses, audacieuses et inattendues, et les offrir à son partenaire, comme la salamandre des légendes qui traverse les flammes sans crainte." },
    { code: 'BPESR', name: 'Dragon',         world: 'Feu', description: "Sans préparation, aime expérimenter de nouvelles sensations fortes pour son propre plaisir, avec la puissance et l'envol du dragon." },
    { code: 'BPEMO', name: 'Oiseau de feu',  world: 'Feu', description: "Imagine pour l'autre une aventure intense et nouvelle : expérimente, prépare la mise en scène et la lui offre, comme l'oiseau de feu des contes dont une plume lumineuse ouvre la quête." },
    { code: 'BPEMR', name: 'Phénix',         world: 'Feu', description: "Aime expérimenter et vivre une mise en scène intense et élaborée, où son propre plaisir est au centre, se consumant dans l'histoire pour en ressortir renouvelé, comme le phénix." },
  ];
  const insertArch = db.prepare("INSERT OR IGNORE INTO profil_quiz_archetypes (type_id, code, name, world, description) SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM profil_quiz_archetypes WHERE type_id=? AND code=?)");
  for (const a of archetypesDef) {
    insertArch.run(typeId, a.code, a.name, a.world, a.description, typeId, a.code);
  }
})();

db.exec(`
  CREATE TABLE IF NOT EXISTS ai_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    fantasmes TEXT NOT NULL DEFAULT '[]',
    age TEXT NOT NULL DEFAULT '',
    sexe TEXT NOT NULL DEFAULT '',
    physical_desc TEXT NOT NULL DEFAULT '',
    relation_type TEXT NOT NULL DEFAULT '',
    created_at INTEGER DEFAULT (unixepoch()),
    updated_at INTEGER DEFAULT (unixepoch())
  )
`);
// Migrations pour les profils IA existants
try { db.exec("ALTER TABLE ai_profiles ADD COLUMN age TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE ai_profiles ADD COLUMN sexe TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE ai_profiles ADD COLUMN physical_desc TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE ai_profiles ADD COLUMN relation_type TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE ai_profiles ADD COLUMN sex_fantasmes TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE ai_profiles ADD COLUMN sex_practiced TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE ai_profiles ADD COLUMN sex_details TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE ai_profiles ADD COLUMN image_path TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE ai_profiles ADD COLUMN custom_prompt TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE ai_profiles ADD COLUMN status TEXT NOT NULL DEFAULT 'invisible'"); } catch (_) {}

db.exec(`
  CREATE TABLE IF NOT EXISTS nouvelles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    category TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    featured INTEGER NOT NULL DEFAULT 0,
    word_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER DEFAULT (unixepoch()),
    updated_at INTEGER DEFAULT (unixepoch())
  )
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS nouvelle_series (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    created_at INTEGER DEFAULT (unixepoch()),
    updated_at INTEGER DEFAULT (unixepoch())
  )
`);
try { db.exec("ALTER TABLE nouvelles ADD COLUMN serie_id INTEGER"); } catch (_) {}
try { db.exec("ALTER TABLE nouvelles ADD COLUMN serie_order INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE custom_quizzes ADD COLUMN status TEXT NOT NULL DEFAULT 'draft'"); } catch (_) {}
try { db.exec("ALTER TABLE nouvelles ADD COLUMN stage TEXT NOT NULL DEFAULT 'stade_1'"); } catch (_) {}
try { db.exec("ALTER TABLE nouvelles ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE nouvelles ADD COLUMN cover_path TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE nouvelles ADD COLUMN protagoniste_ids TEXT NOT NULL DEFAULT '[]'"); } catch (_) {}
try { db.exec("ALTER TABLE nouvelles ADD COLUMN parody TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE nouvelles ADD COLUMN sub_parody TEXT NOT NULL DEFAULT ''"); } catch (_) {}

function listCustomQuizzes({ adminView = false } = {}) {
  const where = adminView ? '' : "WHERE q.status = 'public'";
  return db.prepare(`SELECT q.*,
    (SELECT COUNT(*) FROM custom_quiz_questions WHERE quiz_id = q.id) as question_count,
    (SELECT COUNT(*) FROM custom_quiz_parts WHERE quiz_id = q.id) as parts_count
    FROM custom_quizzes q ${where} ORDER BY q.updated_at DESC`).all();
}
function getCustomQuiz(id) {
  return db.prepare(`SELECT * FROM custom_quizzes WHERE id = ?`).get(id);
}
const VALID_QUIZ_CATEGORIES = new Set(['fondements','fantasmes','pornographie','ultra']);
function createCustomQuiz(title, description, category) {
  const cat = VALID_QUIZ_CATEGORIES.has(category) ? category : 'fondements';
  const r = db.prepare(`INSERT INTO custom_quizzes (title, description, category) VALUES (?, ?, ?)`).run(title, description, cat);
  return r.lastInsertRowid;
}
function updateCustomQuiz(id, title, description, featured, duration, category, status) {
  const cat = VALID_QUIZ_CATEGORIES.has(category) ? category : 'fondements';
  const st  = status === 'public' ? 'public' : 'draft';
  db.prepare(`UPDATE custom_quizzes SET title=?, description=?, featured=?, duration=?, category=?, status=?, updated_at=unixepoch() WHERE id=?`)
    .run(title, description, featured ? 1 : 0, duration != null ? Number(duration) : null, cat, st, id);
}
function deleteCustomQuiz(id) {
  db.prepare(`DELETE FROM custom_quizzes WHERE id=?`).run(id);
}
function getCustomQuizQuestions(quizId) {
  return db.prepare(`
    SELECT q.*, wp.title AS wiki_link_title
    FROM custom_quiz_questions q
    LEFT JOIN wiki_pages wp ON wp.id = q.wiki_link_id
    WHERE q.quiz_id = ? ORDER BY q.position
  `).all(quizId);
}
function addCustomQuizQuestion(quizId, text, type, options, position, partId, hasSides, tendency, subtype, wikiLinkId) {
  db.prepare(`INSERT INTO custom_quiz_questions (quiz_id, text, type, options, position, part_id, has_sides, tendency, subtype, wiki_link_id) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(quizId, text, type, JSON.stringify(options || []), position || 0, partId || null, hasSides ? 1 : 0, tendency || null, subtype || null, wikiLinkId || null);
}
function getQuizParts(quizId) {
  return db.prepare(`SELECT * FROM custom_quiz_parts WHERE quiz_id=? ORDER BY position`).all(quizId);
}
function createQuizPart(quizId, title, position) {
  const r = db.prepare(`INSERT INTO custom_quiz_parts (quiz_id, title, position) VALUES (?,?,?)`).run(quizId, title, position || 0);
  return r.lastInsertRowid;
}
function updateQuizPart(partId, title) {
  db.prepare(`UPDATE custom_quiz_parts SET title=? WHERE id=?`).run(title, partId);
}
function deleteQuizPart(partId) {
  db.prepare(`UPDATE custom_quiz_questions SET part_id=NULL WHERE part_id=?`).run(partId);
  db.prepare(`DELETE FROM custom_quiz_parts WHERE id=?`).run(partId);
}
function reorderAllQuizQuestions(quizId, sections) {
  const stmt = db.prepare(`UPDATE custom_quiz_questions SET part_id=?, position=? WHERE id=? AND quiz_id=?`);
  db.transaction(() => {
    sections.forEach(({ part_id, ids }) => {
      (ids || []).forEach((qid, i) => {
        stmt.run(part_id || null, i, qid, quizId);
      });
    });
  })();
}
function updateCustomQuizQuestion(id, text, type, options, hasSides, tendency, subtype, wikiLinkId) {
  db.prepare(`UPDATE custom_quiz_questions SET text=?, type=?, options=?, has_sides=?, tendency=?, subtype=?, wiki_link_id=? WHERE id=?`)
    .run(text, type, JSON.stringify(options || []), hasSides ? 1 : 0, tendency || null, subtype || null, wikiLinkId || null, id);
}
function deleteCustomQuizQuestion(id) {
  db.prepare(`DELETE FROM custom_quiz_questions WHERE id=?`).run(id);
}
function getCustomQuizAnswer(quizId, userId) {
  return db.prepare(`SELECT * FROM custom_quiz_answers WHERE quiz_id=? AND user_id=?`).get(quizId, userId);
}
function saveCustomQuizAnswer(quizId, userId, answers, completed) {
  db.prepare(`INSERT INTO custom_quiz_answers (quiz_id, user_id, answers, completed, updated_at)
    VALUES (?,?,?,?,unixepoch())
    ON CONFLICT(quiz_id, user_id) DO UPDATE SET answers=excluded.answers, completed=excluded.completed, updated_at=unixepoch()`)
    .run(quizId, userId, JSON.stringify(answers), completed ? 1 : 0);
}
function saveOneQuizAnswer(quizId, userId, questionId, value) {
  const existing = db.prepare(`SELECT answers, completed FROM custom_quiz_answers WHERE quiz_id=? AND user_id=?`).get(quizId, userId);
  let answers = {};
  try { answers = existing ? JSON.parse(existing.answers || '{}') : {}; } catch {}
  answers[questionId] = value;
  db.prepare(`INSERT INTO custom_quiz_answers (quiz_id, user_id, answers, completed, updated_at)
    VALUES (?,?,?,?,unixepoch())
    ON CONFLICT(quiz_id, user_id) DO UPDATE SET answers=excluded.answers, updated_at=unixepoch()`)
    .run(quizId, userId, JSON.stringify(answers), existing ? existing.completed : 0);
}
function clearCustomQuizAnswer(quizId, userId, questionId) {
  const existing = db.prepare(`SELECT answers, completed FROM custom_quiz_answers WHERE quiz_id=? AND user_id=?`).get(quizId, userId);
  if (!existing) return;
  let answers = {};
  try { answers = JSON.parse(existing.answers || '{}'); } catch {}
  delete answers[questionId];
  db.prepare(`UPDATE custom_quiz_answers SET answers=?, updated_at=unixepoch() WHERE quiz_id=? AND user_id=?`)
    .run(JSON.stringify(answers), quizId, userId);
}
function getQuizFlags(quizId, userId) {
  const row = db.prepare(`SELECT practiced, interested FROM custom_quiz_answers WHERE quiz_id=? AND user_id=?`).get(quizId, userId);
  if (!row) return { practiced: {}, interested: {} };
  let practiced = {}, interested = {};
  try { practiced  = JSON.parse(row.practiced  || '{}'); } catch (_) {}
  try { interested = JSON.parse(row.interested || '{}'); } catch (_) {}
  return { practiced, interested };
}

function saveQuizFlag(quizId, userId, flag, questionId, value) {
  if (flag !== 'practiced' && flag !== 'interested') return;
  const row = db.prepare(`SELECT practiced, interested FROM custom_quiz_answers WHERE quiz_id=? AND user_id=?`).get(quizId, userId);
  let data = {};
  try { data = row ? JSON.parse(row[flag] || '{}') : {}; } catch (_) {}
  if (value) data[questionId] = 1; else delete data[questionId];
  const json = JSON.stringify(data);
  if (row) {
    // flag is validated to 'practiced' or 'interested' above — safe to interpolate
    db.prepare(`UPDATE custom_quiz_answers SET ${flag}=?, updated_at=unixepoch() WHERE quiz_id=? AND user_id=?`)
      .run(json, quizId, userId);
  } else {
    const practiced  = flag === 'practiced'  ? json : '{}';
    const interested = flag === 'interested' ? json : '{}';
    db.prepare(`INSERT OR IGNORE INTO custom_quiz_answers (quiz_id, user_id, answers, practiced, interested) VALUES (?,?,'{}',?,?)`)
      .run(quizId, userId, practiced, interested);
  }
}

function countCompletedQuizzes(userId) {
  const row = db.prepare(`SELECT COUNT(*) as n FROM custom_quiz_answers WHERE user_id=? AND completed=1`).get(userId);
  return row ? row.n : 0;
}
function getAllQuizAnswers(quizId) {
  return db.prepare(`
    SELECT a.*, u.username
    FROM custom_quiz_answers a
    JOIN users u ON u.id = a.user_id
    WHERE a.quiz_id = ?
    ORDER BY a.updated_at DESC
  `).all(quizId);
}

function getGalleryLinks(galleryId) {
  return db.prepare("SELECT link_type, linked_id, label FROM gallery_links WHERE gallery_id = ? ORDER BY id").all(galleryId);
}

function setGalleryLinks(galleryId, links) {
  db.prepare("DELETE FROM gallery_links WHERE gallery_id = ?").run(galleryId);
  const stmt = db.prepare("INSERT OR IGNORE INTO gallery_links (gallery_id, link_type, linked_id, label) VALUES (?, ?, ?, ?)");
  for (const { type, id, label } of (links || [])) {
    if (type && id) stmt.run(galleryId, type, String(id), label || "");
  }
}

// ── Lootbox functions ──────────────────────────────────────────────────────
const RARITY_WEIGHTS = { common: 50, rare: 28, epic: 15, legendary: 5, mythic: 2 };
// Prix d'achat et de revente par rareté (ratio fixe 10%)
const RARITY_BUY_PRICE  = { common: 10, rare: 20, epic: 50, legendary: 100, mythic: 200 };
const RARITY_SELL_PRICE = { common:  1, rare:  2, epic:  5, legendary:  10, mythic:  20 };
// Valeur de la carte pièces par rareté (carte infinie, toujours disponible dans le tirage)
const COINS_BY_RARITY   = { common: 10, rare: 30, epic: 75, legendary: 250, mythic: 600 };

// ── Config lootbox (drop rates, prix) ─────────────────────────────────────
try {
  db.exec(`CREATE TABLE IF NOT EXISTS lootbox_config (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
  )`);
  const _cfgCount = db.prepare("SELECT COUNT(*) as n FROM lootbox_config").get().n;
  if (_cfgCount === 0) {
    const _cfgStmt = db.prepare("INSERT OR IGNORE INTO lootbox_config (key, value) VALUES (?, ?)");
    for (const [k, v] of Object.entries({ weight_common: 50, weight_rare: 28, weight_epic: 15, weight_legendary: 5, weight_mythic: 2, buy_common: 10, buy_rare: 20, buy_epic: 50, buy_legendary: 100, buy_mythic: 200, sell_common: 1, sell_rare: 2, sell_epic: 5, sell_legendary: 10, sell_mythic: 20 })) {
      _cfgStmt.run(k, String(v));
    }
  }
} catch (_) {}

function getLootboxConfig() {
  let rows = [];
  try { rows = db.prepare("SELECT key, value FROM lootbox_config").all(); } catch (_) {}
  const cfg = {};
  for (const { key, value } of rows) cfg[key] = value;
  const n = (k, fb) => { const v = Number(cfg[k]); return (v > 0 ? v : fb); };
  return {
    weights:    { common: n('weight_common', RARITY_WEIGHTS.common),    rare: n('weight_rare', RARITY_WEIGHTS.rare),    epic: n('weight_epic', RARITY_WEIGHTS.epic),    legendary: n('weight_legendary', RARITY_WEIGHTS.legendary),    mythic: n('weight_mythic', RARITY_WEIGHTS.mythic) },
    buyPrices:  { common: n('buy_common',    RARITY_BUY_PRICE.common),  rare: n('buy_rare',    RARITY_BUY_PRICE.rare),  epic: n('buy_epic',    RARITY_BUY_PRICE.epic),  legendary: n('buy_legendary',    RARITY_BUY_PRICE.legendary),  mythic: n('buy_mythic',    RARITY_BUY_PRICE.mythic) },
    sellPrices: { common: n('sell_common',   RARITY_SELL_PRICE.common), rare: n('sell_rare',   RARITY_SELL_PRICE.rare), epic: n('sell_epic',   RARITY_SELL_PRICE.epic), legendary: n('sell_legendary',   RARITY_SELL_PRICE.legendary), mythic: n('sell_mythic',   RARITY_SELL_PRICE.mythic) },
  };
}

function setLootboxConfigKey(key, value) {
  const VALID_KEYS = ['weight_common','weight_rare','weight_epic','weight_legendary','weight_mythic','buy_common','buy_rare','buy_epic','buy_legendary','buy_mythic','sell_common','sell_rare','sell_epic','sell_legendary','sell_mythic'];
  if (!VALID_KEYS.includes(key)) return;
  db.prepare("INSERT OR REPLACE INTO lootbox_config (key, value) VALUES (?, ?)").run(key, String(Math.max(0, Number(value) || 0)));
}

function setImageRarity(id, rarity) {
  const VALID = ['common', 'rare', 'epic', 'legendary', 'mythic'];
  if (!VALID.includes(rarity)) return;
  db.prepare("UPDATE gallery_images SET rarity = ? WHERE id = ?").run(rarity, id);
}

function setImageTitle(id, title) {
  db.prepare("UPDATE gallery_images SET title = ? WHERE id = ?").run(String(title || '').trim(), id);
}

function setImageLootboxExcluded(id, excluded) {
  db.prepare("UPDATE gallery_images SET lootbox_excluded = ? WHERE id = ?").run(excluded ? 1 : 0, id);
}

function setGalleryImageBanner(id, { isBanner, panX, panY }) {
  const px = Math.max(0, Math.min(1, typeof panX === 'number' ? panX : 0.5));
  const py = Math.max(0, Math.min(1, typeof panY === 'number' ? panY : 0.5));
  db.prepare("UPDATE gallery_images SET is_banner = ?, banner_pan_x = ?, banner_pan_y = ? WHERE id = ?")
    .run(isBanner ? 1 : 0, px, py, id);
}

function _pickRarity() {
  const cfg = getLootboxConfig().weights;
  const weights = { common: cfg.common, rare: cfg.rare, epic: cfg.epic, legendary: cfg.legendary, mythic: cfg.mythic };
  const total = Object.values(weights).reduce((a, b) => a + b, 0) || 1;
  let r = Math.random() * total;
  for (const [key, weight] of Object.entries(weights)) {
    r -= weight;
    if (r <= 0) return key;
  }
  return 'rare';
}

// ── Thèmes ────────────────────────────────────────────────────────────────────
const THEME_DEFINITIONS = [
  { key: 'default', label: 'Gris foncé',    hue: null, sat: null, always: true, rarity: 'common' },
  { key: 'blanc',   label: 'Blanc',          hue: null, sat: null, always: true, rarity: 'common' },
  { key: 'rouge',   label: 'Rouge élégant',  hue: 355,  sat: 55,   rarity: 'epic'      },
  { key: 'vert',    label: 'Vert noble',     hue: 148,  sat: 42,   rarity: 'rare'      },
  { key: 'violet',  label: 'Violet',         hue: 270,  sat: 58,   rarity: 'legendary' },
  { key: 'bleu',    label: 'Bleu',           hue: 212,  sat: 65,   rarity: 'rare'      },
  { key: 'rose',    label: 'Rose',           hue: 330,  sat: 58,   rarity: 'epic'      },
];
// Restore rarities saved by admin (overrides hardcoded defaults)
(function() {
  try {
    THEME_DEFINITIONS.forEach(t => {
      if (t.always) return;
      const row = db.prepare("SELECT value FROM app_meta WHERE key = ?").get('theme_rarity_' + t.key);
      if (row) t.rarity = row.value;
    });
  } catch(_) {}
})();

function getUserThemes(userId) {
  const owned = new Set(db.prepare("SELECT theme_key FROM user_themes WHERE user_id = ?").all(userId).map(r => r.theme_key));
  const user  = db.prepare("SELECT active_theme FROM users WHERE id = ?").get(userId);
  const active = (user && user.active_theme) || 'default';
  return THEME_DEFINITIONS.map(t => ({
    ...t,
    owned: !!t.always || owned.has(t.key),
    active: active === t.key,
  }));
}

function setActiveTheme(userId, key) {
  const def = THEME_DEFINITIONS.find(t => t.key === key);
  if (!def) return false;
  if (!def.always) {
    const owned = db.prepare("SELECT id FROM user_themes WHERE user_id = ? AND theme_key = ?").get(userId, key);
    if (!owned) return false;
  }
  db.prepare("UPDATE users SET active_theme = ? WHERE id = ?").run(key, userId);
  return true;
}

function buyTheme(userId, key) {
  const def = THEME_DEFINITIONS.find(t => t.key === key);
  if (!def || def.always) return { ok: false, error: 'invalid_key' };
  const already = db.prepare("SELECT id FROM user_themes WHERE user_id = ? AND theme_key = ?").get(userId, key);
  if (already) return { ok: false, error: 'already_owned' };
  const rarity = def.rarity || 'rare';
  const cfgBuy = getLootboxConfig().buyPrices;
  const price = cfgBuy[rarity] || RARITY_BUY_PRICE[rarity] || RARITY_BUY_PRICE.rare;
  const user = db.prepare("SELECT coins FROM users WHERE id = ?").get(userId);
  if (!user) return { ok: false, error: 'user_not_found' };
  if (user.coins < price) return { ok: false, error: 'not_enough_coins', need: price, have: user.coins };
  const now = new Date().toISOString();
  db.prepare("INSERT OR IGNORE INTO user_themes (user_id, theme_key, obtained_at) VALUES (?, ?, ?)").run(userId, key, now);
  db.prepare("UPDATE users SET coins = coins - ? WHERE id = ?").run(price, userId);
  const newCoins = db.prepare("SELECT coins FROM users WHERE id = ?").get(userId).coins;
  return { ok: true, rarity, coinsSpent: price, newBalance: newCoins };
}

function setThemeRarity(key, rarity) {
  const VALID = ['common', 'rare', 'epic', 'legendary', 'mythic'];
  if (!VALID.includes(rarity)) return false;
  const def = THEME_DEFINITIONS.find(t => t.key === key);
  if (!def || def.always) return false;
  def.rarity = rarity;
  db.prepare("INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)").run('theme_rarity_' + key, rarity);
  return true;
}

function getLootboxCount(userId) {
  const row = db.prepare("SELECT COUNT(*) as cnt FROM user_lootboxes WHERE user_id = ? AND opened = 0").get(userId);
  return row ? row.cnt : 0;
}

const LOOT_TYPES = ['standard', 'image', 'charm', 'theme', 'choice', 'rare', 'epic', 'legendary', 'mythic', 'banner'];

// Prix d'achat des lootboxes spéciales (image, charme, thème)
const SPECIAL_LOOTBOX_PRICES = { image: 25, charm: 150, theme: 80 };

// Poids de rareté par niveau de lootbox
const TIER_RARITY_WEIGHTS = {
  standard:  { common: 50, rare: 28, epic: 15, legendary: 5,  mythic: 2   },
  image:     { common: 50, rare: 28, epic: 15, legendary: 5,  mythic: 2   },
  rare:      { common: 0,  rare: 50, epic: 30, legendary: 15, mythic: 5   },
  epic:      { common: 0,  rare: 0,  epic: 50, legendary: 35, mythic: 15  },
  legendary: { common: 0,  rare: 0,  epic: 0,  legendary: 65, mythic: 35  },
  mythic:    { common: 0,  rare: 0,  epic: 0,  legendary: 0,  mythic: 100 },
};

function _pickRarityForTier(tier) {
  const weights = TIER_RARITY_WEIGHTS[tier] || TIER_RARITY_WEIGHTS.standard;
  const total = Object.values(weights).reduce((a, b) => a + b, 0) || 1;
  let r = Math.random() * total;
  for (const [key, weight] of Object.entries(weights)) {
    r -= weight;
    if (r <= 0) return key;
  }
  return Object.keys(weights).reverse().find(k => weights[k] > 0) || 'rare';
}

// Paliers de streak quotidien
const STREAK_MILESTONES = {
  7:  { count: 1, type: 'rare'      },
  14: { count: 1, type: 'epic'      },
  30: { count: 1, type: 'legendary' },
  60: { count: 2, type: 'legendary' },
};

// Paliers de notes posées
const NOTE_MILESTONES = [
  { threshold: 10,  count: 1, type: 'rare'      },
  { threshold: 50,  count: 1, type: 'epic'       },
  { threshold: 100, count: 1, type: 'legendary'  },
  { threshold: 250, count: 1, type: 'legendary'  },
  { threshold: 500, count: 2, type: 'legendary'  },
];

// Paliers de cœurs reçus sur profil
const HEARTS_MILESTONES = [
  { threshold: 5,   count: 1, type: 'standard'  },
  { threshold: 20,  count: 1, type: 'rare'       },
  { threshold: 50,  count: 1, type: 'epic'       },
  { threshold: 100, count: 1, type: 'epic'       },
  { threshold: 200, count: 1, type: 'legendary'  },
];

function grantLootbox(userId, count, lootType) {
  const n = Math.max(1, parseInt(count, 10) || 1);
  const type = LOOT_TYPES.includes(lootType) ? lootType : 'standard';
  const stmt = db.prepare("INSERT INTO user_lootboxes (user_id, opened, loot_type, created_at) VALUES (?, 0, ?, ?)");
  const now = new Date().toISOString();
  for (let i = 0; i < n; i++) stmt.run(userId, type, now);
}

function getLootboxCountByType(userId) {
  const rows = db.prepare("SELECT loot_type, COUNT(*) as cnt FROM user_lootboxes WHERE user_id = ? AND opened = 0 GROUP BY loot_type").all(userId);
  const result = { standard: 0, image: 0, charm: 0, theme: 0, choice: 0, rare: 0, epic: 0, legendary: 0, mythic: 0, banner: 0, total: 0 };
  for (const r of rows) {
    const k = LOOT_TYPES.includes(r.loot_type) ? r.loot_type : 'standard';
    result[k] += r.cnt;
    result.total += r.cnt;
  }
  return result;
}

const TIER_LOOTBOX_TIERS = ['standard', 'rare', 'epic', 'legendary', 'mythic'];

function buyTierLootbox(userId, tier) {
  if (!TIER_LOOTBOX_TIERS.includes(tier)) return { ok: false, error: 'invalid_tier' };
  const cfg = getLootboxConfig();
  const priceKey = tier === 'standard' ? 'common' : tier;
  const price = cfg.buyPrices[priceKey] || 0;
  const user = db.prepare("SELECT coins FROM users WHERE id = ?").get(userId);
  if (!user) return { ok: false, error: 'user_not_found' };
  if (user.coins < price) return { ok: false, error: 'not_enough_coins' };
  db.prepare("UPDATE users SET coins = coins - ? WHERE id = ?").run(price, userId);
  grantLootbox(userId, 1, tier);
  const updated = db.prepare("SELECT coins FROM users WHERE id = ?").get(userId);
  return { ok: true, newBalance: updated ? updated.coins : 0, tier, price };
}

/** Achète une lootbox spéciale (image, charm, theme). */
function buySpecialLootbox(userId, type) {
  if (!['image', 'charm', 'theme'].includes(type)) return { ok: false, error: 'invalid_type' };
  const price = SPECIAL_LOOTBOX_PRICES[type];
  const user = db.prepare("SELECT coins FROM users WHERE id = ?").get(userId);
  if (!user) return { ok: false, error: 'user_not_found' };
  if (user.coins < price) return { ok: false, error: 'not_enough_coins' };
  db.prepare("UPDATE users SET coins = coins - ? WHERE id = ?").run(price, userId);
  grantLootbox(userId, 1, type);
  const updated = db.prepare("SELECT coins FROM users WHERE id = ?").get(userId);
  return { ok: true, newBalance: updated ? updated.coins : 0, type, price };
}

/** Pour chaque tier, indique si le pool contient au moins un item ouvrable.
 *  Si userId est fourni, vérifie en plus que l'utilisateur n'a pas déjà
 *  tout débloqué dans la plage de raretés du tier. */
function getTierAvailability(userId = null) {
  const tierRarities = {
    standard:  ['common', 'rare', 'epic', 'legendary', 'mythic'],
    rare:      ['rare',   'epic', 'legendary', 'mythic'],
    epic:      ['epic',   'legendary', 'mythic'],
    legendary: ['legendary', 'mythic'],
    mythic:    ['mythic'],
  };
  const result = {};
  for (const [tier, rarities] of Object.entries(tierRarities)) {
    const ph = rarities.map(() => '?').join(',');
    const globalRow = db.prepare(
      `SELECT COUNT(*) as cnt FROM gallery_images WHERE lootbox_excluded = 0 AND is_banner = 0 AND rarity IN (${ph})`
    ).get(...rarities);
    if ((globalRow?.cnt || 0) === 0) { result[tier] = false; continue; }
    if (userId != null) {
      const userRow = db.prepare(
        `SELECT COUNT(*) as cnt FROM gallery_images
         WHERE lootbox_excluded = 0 AND is_banner = 0 AND rarity IN (${ph})
         AND id NOT IN (SELECT ref_id FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_image')`
      ).get(...rarities, userId);
      result[tier] = (userRow?.cnt || 0) > 0;
    } else {
      result[tier] = true;
    }
  }
  return result;
}

// ── Lootboxes gagnées par actions ─────────────────────────────────────────
try {
  db.exec(`CREATE TABLE IF NOT EXISTS user_action_lootboxes (
    user_id    INTEGER NOT NULL,
    action_type TEXT   NOT NULL,
    granted    INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, action_type)
  )`);
} catch (_) {}

const _stmtActionGranted = db.prepare(
  "SELECT granted FROM user_action_lootboxes WHERE user_id = ? AND action_type = ?"
);
const _stmtActionUpsert = db.prepare(
  `INSERT INTO user_action_lootboxes (user_id, action_type, granted) VALUES (?, ?, ?)
   ON CONFLICT(user_id, action_type) DO UPDATE SET granted = excluded.granted`
);

/** Compte les favoris totaux d'un utilisateur (toutes origines). */
function countUserFavoritesAll(userId) {
  const row = db.prepare(
    "SELECT COUNT(*) AS n FROM favorites WHERE user_id = ?"
  ).get(userId);
  return row ? row.n : 0;
}

/** Compte toutes les notes d'un utilisateur (wiki + galerie + bd). */
function countUserRatingsTotal(userId) {
  const a = db.prepare(
    `SELECT COUNT(*) AS n FROM content_reactions WHERE user_id = ? AND item_type IN ('wiki','gallery') AND rating > 0`
  ).get(userId);
  const b = db.prepare(
    "SELECT COUNT(*) AS n FROM bd_page_reactions WHERE user_id = ? AND rating > 0"
  ).get(userId);
  return (a ? a.n : 0) + (b ? b.n : 0);
}

/**
 * Vérifie si de nouvelles lootboxes doivent être attribuées pour une action
 * donnée et les accorde si nécessaire. Idempotent : peut être appelé à chaque
 * action sans risque de double-attribution.
 * @param {number} userId
 * @param {string} actionType  'notes' | 'love_fav' | 'bd_notes'
 * @param {number} total       Nombre total actuel d'actions de ce type
 * @param {number} threshold   Seuil pour 1 lootbox (ex. 10 pour les notes)
 * @returns {number} Nombre de lootboxes accordées (0 si aucune)
 */
function checkAndGrantDailyLoginLootbox(userId) {
  const today = new Date().toISOString().slice(0, 10);
  const actionType = 'daily_' + today;
  const existing = db.prepare('SELECT granted FROM user_action_lootboxes WHERE user_id = ? AND action_type = ?').get(userId, actionType);
  if (existing && existing.granted >= 1) return 0;

  // Mise à jour du streak de connexion
  const userRow = db.prepare('SELECT login_streak, login_streak_last FROM users WHERE id = ?').get(userId);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  let streak;
  if (!userRow || !userRow.login_streak_last) {
    streak = 1;
  } else if (userRow.login_streak_last === yesterday) {
    streak = (userRow.login_streak || 0) + 1;
  } else {
    streak = 1; // série cassée
  }
  db.prepare('UPDATE users SET login_streak = ?, login_streak_last = ? WHERE id = ?').run(streak, today, userId);

  // Lootbox selon palier ou standard
  const milestone = STREAK_MILESTONES[streak];
  if (milestone) {
    grantLootbox(userId, milestone.count, milestone.type);
  } else {
    grantLootbox(userId, 1, 'standard');
  }

  db.prepare('INSERT OR REPLACE INTO user_action_lootboxes (user_id, action_type, granted) VALUES (?, ?, 1)').run(userId, actionType);
  return 1;
}

function checkAndGrantActionLootbox(userId, actionType, total, threshold) {
  const shouldHave = Math.floor(total / threshold);
  if (shouldHave <= 0) return 0;
  const row = _stmtActionGranted.get(userId, actionType);
  const alreadyGranted = row ? row.granted : 0;
  const toGrant = shouldHave - alreadyGranted;
  if (toGrant > 0) {
    grantLootbox(userId, toGrant);
    _stmtActionUpsert.run(userId, actionType, shouldHave);
  }
  return toGrant;
}

/** Accorde des lootboxes rares/épiques/légendaires aux paliers de notes cumulées. */
function checkAndGrantNoteMilestones(userId, total) {
  let granted = 0;
  for (const m of NOTE_MILESTONES) {
    if (total < m.threshold) continue;
    const actionType = 'notes_milestone_' + m.threshold;
    const existing = _stmtActionGranted.get(userId, actionType);
    if (!existing || existing.granted < 1) {
      grantLootbox(userId, m.count, m.type);
      _stmtActionUpsert.run(userId, actionType, 1);
      granted += m.count;
    }
  }
  return granted;
}

/** Accorde 5 lootboxes standard à la première complétion d'un test de personnalité. */
function checkAndGrantProfilQuizLootbox(userId, typeId) {
  const actionType = 'profil_quiz_' + typeId;
  const existing = _stmtActionGranted.get(userId, actionType);
  if (existing && existing.granted >= 1) return 0;
  grantLootbox(userId, 5, 'standard');
  _stmtActionUpsert.run(userId, actionType, 1);
  return 5;
}

// ── Charmes ───────────────────────────────────────────────────────────────
function listCharms() {
  return db.prepare("SELECT id, key, label, symbol, symbol_empty, rarity FROM charms ORDER BY id").all();
}

function getCharmByKey(key) {
  return db.prepare("SELECT id, key, label, symbol, symbol_empty, rarity FROM charms WHERE key = ?").get(key) || null;
}

function deleteCharmById(id) {
  db.prepare("DELETE FROM charms WHERE id = ?").run(id);
}

function adjustCoins(userId, delta) {
  db.prepare("UPDATE users SET coins = MAX(0, coins + ?) WHERE id = ?").run(delta, userId);
}

// Remet le profil à zéro (admin) : coins, coffre, quizz, jeux.
// Conserve : réactions/notes sur le contenu, favoris, historique de vues.
function resetUserLootboxProgress(userId) {
  const starRow = db.prepare("SELECT id FROM charms WHERE key = 'star'").get();
  const starId  = starRow ? starRow.id : 0;

  db.transaction(() => {
    // ── Pièces ───────────────────────────────────────────────────────────
    db.prepare("UPDATE users SET coins = 0 WHERE id = ?").run(userId);

    // ── Coffre : items hors étoile, thèmes, coffres, compteurs d'actions ─
    db.prepare("DELETE FROM user_unlocks WHERE user_id = ? AND NOT (item_type = 'charm' AND ref_id = ?)").run(userId, starId);
    db.prepare("DELETE FROM user_themes WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM user_lootboxes WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM user_action_lootboxes WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM lootbox_choice_sessions WHERE user_id = ?").run(userId);

    // ── Champs visuels aux valeurs par défaut ─────────────────────────────
    db.prepare(`UPDATE users SET
      rating_charm = 'star', profile_image_id = NULL, active_theme = 'default',
      arcade_memory_best_level = 0, arcade_memory_best_score = 0,
      wordle_current_streak = 0, wordle_best_streak = 0,
      wordle_total_played = 0, wordle_total_wins = 0
    WHERE id = ?`).run(userId);

    // ── Quizz principal ───────────────────────────────────────────────────
    db.prepare("DELETE FROM submissions WHERE user_id = ?").run(userId);
    // attempts est indexé par token (pas user_id) → on laisse expirer naturellement

    // ── Quizz personnalisés ───────────────────────────────────────────────
    db.prepare("DELETE FROM custom_quiz_answers WHERE user_id = ?").run(userId);

    // ── Jeux : Wordle ─────────────────────────────────────────────────────
    db.prepare("DELETE FROM wordle_user_game WHERE user_id = ?").run(userId);

    // ── 5 nouveaux coffres standard ───────────────────────────────────────
    const stmt = db.prepare("INSERT INTO user_lootboxes (user_id, opened, loot_type, created_at) VALUES (?, 0, 'standard', ?)");
    const now = new Date().toISOString();
    for (let i = 0; i < 5; i++) stmt.run(userId, now);
  })();
}

function grantCharmDirect(userId, charmId) {
  const charm = db.prepare("SELECT id, key, label, symbol, rarity FROM charms WHERE id = ?").get(charmId);
  if (!charm) return { ok: false };
  const now = new Date().toISOString();
  const result = db.prepare(
    "INSERT OR IGNORE INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, 'charm', ?, ?, ?)"
  ).run(userId, charmId, charm.rarity, now);
  return { ok: true, alreadyOwned: result.changes === 0, charm };
}

function setCharmRarity(charmId, rarity) {
  const VALID = ['common', 'rare', 'epic', 'legendary', 'mythic'];
  if (!VALID.includes(rarity)) return false;
  db.prepare("UPDATE charms SET rarity = ? WHERE id = ?").run(rarity, charmId);
  return true;
}

function getUserUnlockedCharms(userId) {
  const owned = db.prepare("SELECT ref_id, id as unlock_id, is_favorite FROM user_unlocks WHERE user_id = ? AND item_type = 'charm'").all(userId);
  const ownedMap = new Map(owned.map(r => [r.ref_id, { unlockId: r.unlock_id, isFavorite: !!r.is_favorite }]));
  return listCharms().map(c => ({
    ...c,
    owned: ownedMap.has(c.id),
    unlockId: ownedMap.has(c.id) ? ownedMap.get(c.id).unlockId : null,
    isFavorite: ownedMap.has(c.id) ? ownedMap.get(c.id).isFavorite : false,
  }));
}

function setUserCharm(userId, charmKey) {
  if (charmKey === 'star') {
    db.prepare("UPDATE users SET rating_charm = 'star' WHERE id = ?").run(userId);
    return { ok: true };
  }
  const charm = getCharmByKey(charmKey);
  if (!charm) return { ok: false, error: 'unknown_charm' };
  const owned = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = 'charm' AND ref_id = ?").get(userId, charm.id);
  if (!owned) return { ok: false, error: 'not_owned' };
  db.prepare("UPDATE users SET rating_charm = ? WHERE id = ?").run(charmKey, userId);
  return { ok: true };
}

// ── Jokers ────────────────────────────────────────────────────────────────
function getUserJokers(userId) {
  return db.prepare("SELECT id, item_type, obtained_at FROM user_unlocks WHERE user_id = ? AND item_type IN ('joker_image', 'joker_charm') ORDER BY obtained_at ASC").all(userId)
    .map(r => ({ id: r.id, type: r.item_type === 'joker_image' ? 'image' : 'charm', obtainedAt: r.obtained_at }));
}

function useJokerImage(userId, targetImageId) {
  const joker = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = 'joker_image' ORDER BY obtained_at ASC LIMIT 1").get(userId);
  if (!joker) return { ok: false, error: 'no_joker' };
  const imgRow = db.prepare("SELECT id, image_paths, title, rarity, lootbox_excluded FROM gallery_images WHERE id = ?").get(targetImageId);
  if (!imgRow) return { ok: false, error: 'image_not_found' };
  if (imgRow.lootbox_excluded) return { ok: false, error: 'image_excluded' };
  const already = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_image' AND ref_id = ?").get(userId, targetImageId);
  if (already) return { ok: false, error: 'already_owned' };
  const now = new Date().toISOString();
  const rarity = imgRow.rarity || 'common';
  db.prepare("INSERT INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, 'profile_image', ?, ?, ?)").run(userId, targetImageId, rarity, now);
  db.prepare("DELETE FROM user_unlocks WHERE id = ?").run(joker.id);
  let imagePaths = [];
  try { imagePaths = JSON.parse(imgRow.image_paths || '[]'); } catch (_) {}
  return { ok: true, imageId: targetImageId, title: imgRow.title || '', rarity, thumb: imagePaths[0] || null };
}

function useJokerCharm(userId, charmKey) {
  const joker = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = 'joker_charm' ORDER BY obtained_at ASC LIMIT 1").get(userId);
  if (!joker) return { ok: false, error: 'no_joker' };
  const charm = getCharmByKey(charmKey);
  if (!charm) return { ok: false, error: 'unknown_charm' };
  const already = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = 'charm' AND ref_id = ?").get(userId, charm.id);
  if (already) return { ok: false, error: 'already_owned' };
  const now = new Date().toISOString();
  db.prepare("INSERT INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, 'charm', ?, 'legendary', ?)").run(userId, charm.id, now);
  db.prepare("DELETE FROM user_unlocks WHERE id = ?").run(joker.id);
  return { ok: true, charmKey: charm.key, label: charm.label, symbol: charm.symbol };
}

// ── Helpers internes ouverture ────────────────────────────────────────────
function _buildImagePool(userId) {
  const user = db.prepare("SELECT lootbox_allow_ultra, lootbox_allow_irrealiste FROM users WHERE id = ?").get(userId);
  const allowUltra      = user ? !!user.lootbox_allow_ultra      : false;
  const allowIrrealiste = user ? !!user.lootbox_allow_irrealiste : true;
  const ultraTags      = new Set(db.prepare("SELECT tag FROM tag_meta WHERE type = 'ultra'").all().map(r => r.tag));
  const irrealisteTags = new Set(db.prepare("SELECT tag FROM tag_meta WHERE type = 'irrealiste'").all().map(r => r.tag));
  let pool = db.prepare("SELECT id, image_paths, title, tags, rarity FROM gallery_images WHERE lootbox_excluded = 0 AND is_banner = 0 ORDER BY RANDOM() LIMIT 200").all();
  pool = pool.filter(img => {
    let tags = [];
    try { tags = JSON.parse(img.tags || '[]'); } catch (_) {}
    if (!allowUltra      && tags.some(t => ultraTags.has(t)))      return false;
    if (!allowIrrealiste && tags.some(t => irrealisteTags.has(t))) return false;
    return true;
  });
  if (!pool.length) pool = db.prepare("SELECT id, image_paths, title, rarity FROM gallery_images WHERE lootbox_excluded = 0 AND is_banner = 0 ORDER BY RANDOM() LIMIT 30").all();
  return pool;
}

function _grantImageReward(userId, boxId, forcedRarity) {
  const rarity = forcedRarity || _pickRarity();
  const now = new Date().toISOString();

  // Filtres de tag de l'utilisateur
  const user = db.prepare("SELECT lootbox_allow_ultra, lootbox_allow_irrealiste FROM users WHERE id = ?").get(userId);
  const allowUltra      = user ? !!user.lootbox_allow_ultra      : false;
  const allowIrrealiste = user ? !!user.lootbox_allow_irrealiste : true;
  const ultraTags      = new Set(db.prepare("SELECT tag FROM tag_meta WHERE type = 'ultra'").all().map(r => r.tag));
  const irrealisteTags = new Set(db.prepare("SELECT tag FROM tag_meta WHERE type = 'irrealiste'").all().map(r => r.tag));

  // Images de cette rareté non encore possédées par l'utilisateur
  const candidates = db.prepare(`
    SELECT id, image_paths, title, rarity, tags FROM gallery_images
    WHERE rarity = ? AND lootbox_excluded = 0 AND is_banner = 0
    AND id NOT IN (SELECT ref_id FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_image')
  `).all(rarity, userId).filter(img => {
    let tags = []; try { tags = JSON.parse(img.tags || '[]'); } catch (_) {}
    if (!allowUltra      && tags.some(t => ultraTags.has(t)))      return false;
    if (!allowIrrealiste && tags.some(t => irrealisteTags.has(t))) return false;
    return true;
  });

  // Toutes les images de cette rareté sont possédées : donner une copie de fusion
  if (!candidates.length) {
    const ownedForFusion = db.prepare(`
      SELECT u.id as unlock_id, u.ref_id, u.fusion_copies, g.image_paths, g.title
      FROM user_unlocks u LEFT JOIN gallery_images g ON g.id = u.ref_id
      WHERE u.user_id = ? AND u.item_type = 'profile_image' AND u.rarity = ? AND u.fusion_copies < 9
    `).all(userId, rarity);
    if (ownedForFusion.length) {
      const fp = ownedForFusion[Math.floor(Math.random() * ownedForFusion.length)];
      db.prepare("UPDATE user_unlocks SET fusion_copies = fusion_copies + 1 WHERE id = ?").run(fp.unlock_id);
      if (boxId) db.prepare("UPDATE user_lootboxes SET opened=1, reward_rarity=?, opened_at=? WHERE id=?").run(rarity, now, boxId);
      let fpPaths = []; try { fpPaths = JSON.parse(fp.image_paths || '[]'); } catch (_) {}
      return { imageId: fp.ref_id, title: fp.title || '', rarity, thumb: fpPaths[0] || null, isFusionCopy: true, fusionCopies: fp.fusion_copies + 1 };
    }
    // Toutes les copies au maximum : donner des pièces
    const coins = COINS_BY_RARITY[rarity] || 30;
    db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(coins, userId);
    if (boxId) db.prepare("UPDATE user_lootboxes SET opened=1, reward_rarity=?, opened_at=? WHERE id=?").run(rarity, now, boxId);
    return { isCoins: true, coins, rarity };
  }

  // La carte pièces est toujours disponible (infinie) — pool = cartes non possédées + 1 pièces
  const totalOptions = candidates.length + 1;
  const pick = Math.floor(Math.random() * totalOptions);

  if (pick === candidates.length) {
    // Carte pièces tirée
    const coins = COINS_BY_RARITY[rarity] || 30;
    db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(coins, userId);
    if (boxId) db.prepare("UPDATE user_lootboxes SET opened=1, reward_rarity=?, opened_at=? WHERE id=?").run(rarity, now, boxId);
    return { isCoins: true, coins, rarity };
  }

  const image = candidates[pick];
  const imageRarity = image.rarity || rarity;
  db.prepare("INSERT OR IGNORE INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, 'profile_image', ?, ?, ?)").run(userId, image.id, imageRarity, now);
  if (boxId) db.prepare("UPDATE user_lootboxes SET opened=1, reward_ref_id=?, reward_rarity=?, opened_at=? WHERE id=?").run(image.id, imageRarity, now, boxId);
  let imagePaths = []; try { imagePaths = JSON.parse(image.image_paths || '[]'); } catch (_) {}
  return { imageId: image.id, title: image.title || '', rarity: imageRarity, thumb: imagePaths[0] || null };
}

function _grantJoker(userId, boxId, jokerType, rarity) {
  const now = new Date().toISOString();
  // Chaque joker est une carte individuelle — ref_id = sa propre ligne pour permettre l'empilement
  const ins = db.prepare("INSERT INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, ?, 0, ?, ?)").run(userId, jokerType, rarity, now);
  db.prepare("UPDATE user_unlocks SET ref_id = ? WHERE id = ?").run(ins.lastInsertRowid, ins.lastInsertRowid);
  if (boxId) db.prepare("UPDATE user_lootboxes SET opened=1, reward_rarity=?, opened_at=? WHERE id=?").run(rarity, now, boxId);
  return { isJoker: true, jokerType: jokerType === 'joker_image' ? 'image' : 'charm', rarity, isDuplicate: false };
}

// ── Ouverture lootbox (dispatching par type) ──────────────────────────────
function openLootbox(userId, typeFilter = null) {
  console.log("[openLootbox] userId:", userId, "typeFilter:", typeFilter);
  const box = typeFilter
    ? db.prepare("SELECT id, loot_type, gift_data FROM user_lootboxes WHERE user_id = ? AND opened = 0 AND loot_type = ? ORDER BY created_at ASC LIMIT 1").get(userId, typeFilter)
    : db.prepare("SELECT id, loot_type, gift_data FROM user_lootboxes WHERE user_id = ? AND opened = 0 AND loot_type != 'banner' ORDER BY CASE WHEN loot_type='gift' THEN 0 ELSE 1 END, created_at ASC LIMIT 1").get(userId);
  if (!box) { console.log("[openLootbox] no box found"); return null; }
  const type = box.loot_type || 'standard';
  console.log("[openLootbox] processing type:", type, "box.id:", box.id);

  const now = new Date().toISOString();

  // ── Lootbox à choix : génère 9 options sans les accorder tout de suite (l'utilisateur en choisit 3)
  if (type === 'choice') {
    const pool = _buildImagePool(userId);
    if (!pool.length) return null;
    const options = [];
    const usedIds = new Set();
    for (let i = 0; i < 27 && options.length < 9; i++) {
      const rarity = _pickRarity();
      const rp = pool.filter(img => (img.rarity || 'common') === rarity && !usedIds.has(img.id));
      const fb = pool.filter(img => !usedIds.has(img.id));
      const img = rp.length ? rp[Math.floor(Math.random() * rp.length)] : fb.length ? fb[Math.floor(Math.random() * fb.length)] : null;
      if (!img) continue;
      usedIds.add(img.id);
      let paths = []; try { paths = JSON.parse(img.image_paths || '[]'); } catch (_) {}
      // Rareté de l'option = rareté propre de l'image (pas le tirage aléatoire)
      options.push({ imageId: img.id, title: img.title || '', rarity: img.rarity || 'common', thumb: paths[0] || null });
    }
    if (options.length < 3) return null;
    db.prepare("UPDATE user_lootboxes SET opened=1, opened_at=? WHERE id=?").run(now, box.id);
    const sessionId = db.prepare("INSERT INTO lootbox_choice_sessions (user_id, lootbox_id, options, created_at) VALUES (?, ?, ?, ?)").run(userId, box.id, JSON.stringify(options), now).lastInsertRowid;
    return { isChoice: true, sessionId, options };
  }

  // ── Lootbox cadeau : offre un item spécifique de la part d'un admin
  if (type === 'gift') {
    let giftData = {}; try { giftData = JSON.parse(box.gift_data || '{}'); } catch (_) {}
    db.prepare("UPDATE user_lootboxes SET opened=1, opened_at=? WHERE id=?").run(now, box.id);
    if (giftData.type === 'charm') {
      const charm = db.prepare("SELECT id, key, label, symbol, symbol_empty, rarity FROM charms WHERE id=?").get(giftData.charmId);
      if (!charm) return null;
      const ins = db.prepare("INSERT OR IGNORE INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, 'charm', ?, ?, ?)").run(userId, charm.id, charm.rarity, now);
      if (ins.changes === 0) {
        const coins = Math.ceil((getLootboxConfig().buyPrices[charm.rarity] || RARITY_BUY_PRICE[charm.rarity]) / 2);
        db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(coins, userId);
        return { rewards: [{ isCoins: true, coins, rarity: charm.rarity }], isGift: true };
      }
      return { rewards: [{ isCharm: true, charmKey: charm.key, label: charm.label, symbol: charm.symbol, rarity: charm.rarity, isDuplicate: false }], isGift: true };
    }
    if (giftData.type === 'image') {
      const img = db.prepare("SELECT id, image_paths, title, rarity FROM gallery_images WHERE id=?").get(giftData.imageId);
      if (!img) return null;
      const imageRarity = img.rarity || 'common';
      let imagePaths = []; try { imagePaths = JSON.parse(img.image_paths || '[]'); } catch (_) {}
      const ins = db.prepare("INSERT OR IGNORE INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, 'profile_image', ?, ?, ?)").run(userId, img.id, imageRarity, now);
      if (ins.changes === 0) {
        const coins = Math.ceil((getLootboxConfig().buyPrices[imageRarity] || RARITY_BUY_PRICE[imageRarity]) / 2);
        db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(coins, userId);
        return { rewards: [{ isCoins: true, coins, rarity: imageRarity }], isGift: true };
      }
      return { rewards: [{ imageId: img.id, title: img.title || '', rarity: imageRarity, thumb: imagePaths[0] || null, isDuplicate: false }], isGift: true };
    }
    if (giftData.type === 'theme') {
      const key = giftData.themeKey;
      const def = THEME_DEFINITIONS.find(t => t.key === key);
      if (!def) return null;
      const ins = db.prepare("INSERT OR IGNORE INTO user_themes (user_id, theme_key, obtained_at) VALUES (?, ?, ?)").run(userId, key, now);
      if (ins.changes === 0) {
        const rarity = def.rarity || 'rare';
        const coins = Math.ceil((getLootboxConfig().buyPrices[rarity] || RARITY_BUY_PRICE[rarity]) / 2);
        db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(coins, userId);
        return { rewards: [{ isCoins: true, coins, rarity }], isGift: true };
      }
      return { rewards: [{ isTheme: true, themeKey: key, label: def.label, rarity: def.rarity || 'rare', isDuplicate: false }], isGift: true };
    }
    if (giftData.type === 'joker') {
      const jokerItemType = giftData.jokerType === 'charm' ? 'joker_charm' : 'joker_image';
      const ins = db.prepare("INSERT INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, ?, 0, 'legendary', ?)").run(userId, jokerItemType, now);
      db.prepare("UPDATE user_unlocks SET ref_id = ? WHERE id = ?").run(ins.lastInsertRowid, ins.lastInsertRowid);
      return { rewards: [{ isJoker: true, jokerType: giftData.jokerType === 'charm' ? 'charm' : 'image', rarity: 'legendary' }], isGift: true };
    }
    if (giftData.type === 'coins') {
      const amount = Math.max(1, parseInt(giftData.amount, 10) || 1);
      db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(amount, userId);
      return { rewards: [{ isCoins: true, coins: amount, rarity: 'rare' }], isGift: true };
    }
    return null;
  }

  // ── Lootbox standard / rare / epic / legendary / image ──────────────────
  const userPity = db.prepare('SELECT pity_since_epic, pity_since_legendary FROM users WHERE id = ?').get(userId) || { pity_since_epic: 0, pity_since_legendary: 0 };
  db.prepare("UPDATE user_lootboxes SET opened=1, opened_at=? WHERE id=?").run(now, box.id);

  let rarity = _pickRarityForTier(type);

  // Pity system : garantie après N ouvertures sans résultat de ce niveau
  const isEpicPlus = rarity === 'epic' || rarity === 'legendary' || rarity === 'mythic';
  const isLegPlus  = rarity === 'legendary' || rarity === 'mythic';
  if (!isEpicPlus && userPity.pity_since_epic >= 40)      rarity = 'epic';
  if (!isLegPlus  && userPity.pity_since_legendary >= 100) rarity = 'legendary';

  // Garantie de rareté minimale par tier (belt-and-suspenders)
  const TIER_MIN = { rare: 'rare', epic: 'epic', legendary: 'legendary', mythic: 'mythic' };
  const RARITY_ORDER = ['common', 'rare', 'epic', 'legendary', 'mythic'];
  if (TIER_MIN[type] && RARITY_ORDER.indexOf(rarity) < RARITY_ORDER.indexOf(TIER_MIN[type])) {
    rarity = TIER_MIN[type];
  }

  // Mise à jour des compteurs pity
  const newEpicPlus = rarity === 'epic' || rarity === 'legendary' || rarity === 'mythic';
  const newLegPlus  = rarity === 'legendary' || rarity === 'mythic';
  db.prepare(`UPDATE users SET
    pity_since_epic      = CASE WHEN ? THEN 0 ELSE pity_since_epic + 1      END,
    pity_since_legendary = CASE WHEN ? THEN 0 ELSE pity_since_legendary + 1 END
  WHERE id = ?`).run(newEpicPlus ? 1 : 0, newLegPlus ? 1 : 0, userId);

  const rewards = [];
  if (rarity === 'mythic' && Math.random() < 0.40) {
    rewards.push(_grantJoker(userId, null, 'joker_charm', 'mythic'));
  } else if (rarity === 'legendary' && Math.random() < 0.08 && type !== 'image') {
    rewards.push(_grantJoker(userId, null, 'joker_image', 'legendary'));
  } else if (type !== 'image' && Math.random() < 0.15) {
    // ~15% chance d'obtenir une carte codex
    rewards.push(_grantCardReward(userId, rarity));
  } else {
    rewards.push(_grantImageReward(userId, null, rarity));
  }
  return { rewards };
}

// ── Type du prochain coffre que l'utilisateur va ouvrir ───────────────────────
function getNextLootboxType(userId) {
  const box = db.prepare(
    "SELECT loot_type FROM user_lootboxes WHERE user_id = ? AND opened = 0 AND loot_type != 'banner' ORDER BY CASE WHEN loot_type='gift' THEN 0 ELSE 1 END, created_at ASC LIMIT 1"
  ).get(userId);
  if (box) return box.loot_type;
  const banner = db.prepare(
    "SELECT id FROM user_lootboxes WHERE user_id = ? AND opened = 0 AND loot_type = 'banner' LIMIT 1"
  ).get(userId);
  return banner ? 'banner' : null;
}

// ── Sélection du choix (lootbox à choix) — l'utilisateur choisit 3 parmi 9 ──
function pickChoiceReward(userId, sessionId, optionIdxs) {
  const session = db.prepare("SELECT * FROM lootbox_choice_sessions WHERE id=? AND user_id=? AND picked=0").get(sessionId, userId);
  if (!session) return null;
  let options = []; try { options = JSON.parse(session.options); } catch (_) {}
  const idxList = (Array.isArray(optionIdxs) ? optionIdxs : [optionIdxs]).map(i => parseInt(i, 10));
  if (idxList.length !== 3 || idxList.some(i => isNaN(i) || i < 0 || i >= options.length)) return null;
  const uniqueIdxs = [...new Set(idxList)];
  if (uniqueIdxs.length !== 3) return null;
  const now = new Date().toISOString();
  const rewards = [];
  for (const idx of uniqueIdxs) {
    const chosen = options[idx];
    const imgRow = db.prepare("SELECT id, image_paths, title, rarity FROM gallery_images WHERE id=?").get(chosen.imageId);
    if (!imgRow) continue;
    // Toujours utiliser la rareté propre de l'image
    const rarity = imgRow.rarity || 'common';
    const ins = db.prepare("INSERT OR IGNORE INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, 'profile_image', ?, ?, ?)").run(userId, chosen.imageId, rarity, now);
    const isDuplicate = ins.changes === 0;
    if (isDuplicate) {
      const cfg = getLootboxConfig();
      const coins = Math.ceil((cfg.buyPrices[rarity] || RARITY_BUY_PRICE[rarity] || RARITY_BUY_PRICE.common) / 2);
      db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(coins, userId);
      rewards.push({ isCoins: true, coins, rarity });
    } else {
      let imagePaths = []; try { imagePaths = JSON.parse(imgRow.image_paths || '[]'); } catch (_) {}
      rewards.push({ imageId: chosen.imageId, title: imgRow.title || '', rarity, thumb: imagePaths[0] || null, isDuplicate: false });
    }
  }
  db.prepare("UPDATE lootbox_choice_sessions SET picked=1 WHERE id=?").run(session.id);
  return rewards;
}

function listUnownedImages(userId, limit) {
  const lim = Math.min(Math.max(1, parseInt(limit, 10) || 100), 300);
  const user = db.prepare("SELECT lootbox_allow_ultra, lootbox_allow_irrealiste FROM users WHERE id = ?").get(userId);
  const allowUltra      = user ? !!user.lootbox_allow_ultra      : false;
  const allowIrrealiste = user ? !!user.lootbox_allow_irrealiste : true;
  const ultraTags      = new Set(db.prepare("SELECT tag FROM tag_meta WHERE type = 'ultra'").all().map(r => r.tag));
  const irrealisteTags = new Set(db.prepare("SELECT tag FROM tag_meta WHERE type = 'irrealiste'").all().map(r => r.tag));
  return db.prepare(`
    SELECT gi.id, gi.image_paths, gi.title, gi.rarity, gi.tags,
      CASE WHEN f.item_id IS NOT NULL THEN 1 ELSE 0 END AS is_fav,
      COALESCE(cr.rating, 0) AS user_rating
    FROM gallery_images gi
    LEFT JOIN content_reactions cr ON cr.user_id = ? AND cr.item_type = 'gallery' AND cr.item_id = gi.id
    LEFT JOIN favorites f ON f.user_id = ? AND f.item_type = 'gallery' AND f.item_id = gi.id
    WHERE gi.lootbox_excluded = 0 AND gi.id NOT IN (
      SELECT ref_id FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_image'
    )
    ORDER BY is_fav DESC, user_rating DESC, gi.id DESC
    LIMIT ?
  `).all(userId, userId, userId, lim).filter(r => {
    let tags = []; try { tags = JSON.parse(r.tags || '[]'); } catch (_) {}
    if (!allowUltra      && tags.some(t => ultraTags.has(t)))      return false;
    if (!allowIrrealiste && tags.some(t => irrealisteTags.has(t))) return false;
    return true;
  }).map(r => {
    let paths = []; try { paths = JSON.parse(r.image_paths || '[]'); } catch (_) {}
    return { id: r.id, title: r.title || '', rarity: r.rarity || 'common', thumb: paths[0] || null };
  });
}

function getAllUserCoffreAdmin(userId) {
  const images = db.prepare(
    `SELECT u.id, u.ref_id, u.rarity, u.obtained_at, u.is_favorite, u.fusion_copies, u.is_fused, u.is_listed,
            g.image_paths, g.title
     FROM user_unlocks u LEFT JOIN gallery_images g ON g.id = u.ref_id
     WHERE u.user_id = ? AND u.item_type = 'profile_image' ORDER BY u.obtained_at DESC`
  ).all(userId).map(r => {
    let imagePaths = [];
    try { imagePaths = JSON.parse(r.image_paths || '[]'); } catch (_) {}
    return { type: 'image', id: r.id, refId: r.ref_id, rarity: r.rarity, obtainedAt: r.obtained_at,
             isFavorite: !!r.is_favorite, fusionCopies: r.fusion_copies || 0, isFused: !!r.is_fused,
             isListed: !!r.is_listed, thumb: imagePaths[0] || null, title: r.title || '' };
  });
  const charms = db.prepare(
    `SELECT u.id, u.ref_id, u.rarity, u.obtained_at, c.key, c.label, c.symbol
     FROM user_unlocks u LEFT JOIN charms c ON c.id = u.ref_id
     WHERE u.user_id = ? AND u.item_type = 'charm' ORDER BY u.obtained_at DESC`
  ).all(userId).map(r => ({
    type: 'charm', id: r.id, refId: r.ref_id, rarity: r.rarity, obtainedAt: r.obtained_at,
    charmKey: r.key || '', label: r.label || '', symbol: r.symbol || '?'
  }));
  const ownedThemeKeys = new Set(db.prepare("SELECT theme_key FROM user_themes WHERE user_id = ?").all(userId).map(r => r.theme_key));
  const themes = THEME_DEFINITIONS.filter(t => ownedThemeKeys.has(t.key)).map(t => ({
    type: 'theme', key: t.key, label: t.label || t.key, hue: t.hue || null
  }));
  return { images, charms, themes };
}

// Toutes les tentatives custom quiz d'un utilisateur, avec questions et réponses
function getAllCustomQuizAnswersForUser(userId) {
  const rows = db.prepare(
    `SELECT a.quiz_id, a.answers, a.practiced, a.interested, a.completed, a.updated_at,
            q.title AS quiz_title, q.status AS quiz_status
     FROM custom_quiz_answers a
     JOIN custom_quizzes q ON q.id = a.quiz_id
     WHERE a.user_id = ?
     ORDER BY a.updated_at DESC`
  ).all(userId);

  return rows.map(a => {
    let answers = {}, practiced = {}, interested = {};
    try { answers   = JSON.parse(a.answers   || '{}'); } catch (_) {}
    try { practiced = JSON.parse(a.practiced || '{}'); } catch (_) {}
    try { interested = JSON.parse(a.interested || '{}'); } catch (_) {}

    const questions = db.prepare(
      `SELECT id, text, type, options, position, part_id FROM custom_quiz_questions WHERE quiz_id = ? ORDER BY position`
    ).all(a.quiz_id).map(q => {
      let opts = [];
      try { opts = JSON.parse(q.options || '[]'); } catch (_) {}
      return {
        id: q.id,
        text: q.text,
        type: q.type,
        options: opts,
        answer: answers[String(q.id)],
        practiced: !!practiced[String(q.id)],
        interested: !!interested[String(q.id)],
      };
    });

    return {
      quizId: a.quiz_id,
      quizTitle: a.quiz_title,
      quizStatus: a.quiz_status,
      completed: !!a.completed,
      updatedAt: a.updated_at,
      answeredCount: Object.keys(answers).length,
      totalCount: questions.length,
      questions,
    };
  });
}

function getUserUnlocks(userId) {
  return db.prepare(
    "SELECT u.id, u.ref_id, u.rarity, u.obtained_at, u.is_favorite, u.fusion_copies, u.is_fused, u.is_listed, u.is_new, g.image_paths, g.title FROM user_unlocks u LEFT JOIN gallery_images g ON g.id = u.ref_id WHERE u.user_id = ? AND u.item_type = 'profile_image' ORDER BY u.obtained_at DESC"
  ).all(userId).map(r => {
    let imagePaths = [];
    try { imagePaths = JSON.parse(r.image_paths || '[]'); } catch (_) {}
    return { id: r.id, refId: r.ref_id, rarity: r.rarity, thumb: imagePaths[0] || null, title: r.title || '', obtainedAt: r.obtained_at, isFavorite: !!r.is_favorite, fusionCopies: r.fusion_copies || 0, isFused: !!r.is_fused, isListed: !!r.is_listed, isNew: !!r.is_new };
  });
}

// Revend un item débloqué → supprime de user_unlocks, crédite les pièces
function sellUnlock(userId, unlockId) {
  const row = db.prepare("SELECT id, ref_id, rarity, is_listed FROM user_unlocks WHERE id = ? AND user_id = ?").get(unlockId, userId);
  if (!row) return { ok: false, error: 'not_found' };
  if (row.is_listed) return { ok: false, error: 'listed' };
  const coins = getLootboxConfig().sellPrices[row.rarity] || 1;
  db.prepare("DELETE FROM user_unlocks WHERE id = ?").run(row.id);
  // Si c'était la photo de profil active, la réinitialiser
  db.prepare("UPDATE users SET coins = coins + ?, profile_image_id = CASE WHEN profile_image_id = ? THEN NULL ELSE profile_image_id END WHERE id = ?").run(coins, row.ref_id, userId);
  return { ok: true, coins };
}

// ── Fusion d'images de profil ─────────────────────────────────────────────
// Palier de rareté : common → rare → epic → legendary → (pièces si déjà max)
const RARITY_FUSION_NEXT = { common: 'rare', rare: 'epic', epic: 'legendary' };
const COINS_FOR_MAX_FUSION = { common: 100, rare: 300, epic: 600, legendary: 1200 };

// Voie A : 3 exemplaires identiques (1 possédé + 2 copies de fusion)
function fuseImageIdentique(userId, unlockId) {
  const row = db.prepare("SELECT id, ref_id, rarity, fusion_copies FROM user_unlocks WHERE id = ? AND user_id = ? AND item_type = 'profile_image'").get(unlockId, userId);
  if (!row) return { ok: false, error: 'not_found' };
  if (row.fusion_copies < 2) return { ok: false, error: 'not_enough_copies' };
  const nextRarity = RARITY_FUSION_NEXT[row.rarity];
  if (!nextRarity) {
    const coins = COINS_FOR_MAX_FUSION[row.rarity] || 500;
    db.prepare("UPDATE user_unlocks SET fusion_copies = 0 WHERE id = ?").run(row.id);
    db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(coins, userId);
    return { ok: true, maxRarity: true, coins };
  }
  db.prepare("UPDATE user_unlocks SET rarity = ?, fusion_copies = 0, is_fused = 1 WHERE id = ?").run(nextRarity, row.id);
  return { ok: true, newRarity: nextRarity };
}

// Voie B : 10 images de même rareté (images différentes) → monte la cible d'un cran
function fuseImageRarete(userId, sacrificeIds, targetId) {
  if (!Array.isArray(sacrificeIds) || sacrificeIds.length !== 10) return { ok: false, error: 'need_10_sacrifices' };
  const target = db.prepare("SELECT id, ref_id, rarity FROM user_unlocks WHERE id = ? AND user_id = ? AND item_type = 'profile_image'").get(targetId, userId);
  if (!target) return { ok: false, error: 'target_not_found' };
  const nextRarity = RARITY_FUSION_NEXT[target.rarity];
  if (!nextRarity) return { ok: false, error: 'target_already_max' };
  if (sacrificeIds.includes(targetId)) return { ok: false, error: 'cannot_sacrifice_target' };
  const cleanIds = sacrificeIds.map(n => parseInt(n, 10)).filter(n => !isNaN(n));
  if (cleanIds.length !== 10) return { ok: false, error: 'invalid_sacrifice_ids' };
  const placeholders = cleanIds.map(() => '?').join(',');
  const sacrifices = db.prepare(`SELECT id, ref_id, rarity FROM user_unlocks WHERE id IN (${placeholders}) AND user_id = ? AND item_type = 'profile_image'`).all(...cleanIds, userId);
  if (sacrifices.length !== 10) return { ok: false, error: 'invalid_sacrifices' };
  if (!sacrifices.every(s => s.rarity === target.rarity)) return { ok: false, error: 'rarity_mismatch' };
  const refIds = new Set(sacrifices.map(s => s.ref_id));
  refIds.add(target.ref_id);
  if (refIds.size !== 11) return { ok: false, error: 'duplicate_images' };
  // Exécuter la fusion
  const activePP = db.prepare("SELECT profile_image_id FROM users WHERE id = ?").get(userId);
  for (const s of sacrifices) {
    db.prepare("DELETE FROM user_unlocks WHERE id = ?").run(s.id);
    if (activePP && activePP.profile_image_id === s.ref_id) {
      db.prepare("UPDATE users SET profile_image_id = ? WHERE id = ?").run(target.ref_id, userId);
    }
  }
  db.prepare("UPDATE user_unlocks SET rarity = ?, is_fused = 1 WHERE id = ?").run(nextRarity, target.id);
  return { ok: true, newRarity: nextRarity };
}

// ── Cadeau entre amis ─────────────────────────────────────────────────────
function giftItem(fromUserId, unlockId, toUserId) {
  const row = db.prepare("SELECT id, ref_id, item_type, rarity, is_listed FROM user_unlocks WHERE id = ? AND user_id = ?").get(unlockId, fromUserId);
  if (!row) return { ok: false, error: 'not_found' };
  if (row.is_listed) return { ok: false, error: 'listed' };
  const existing = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = ? AND ref_id = ?").get(toUserId, row.item_type, row.ref_id);
  if (existing) return { ok: false, error: 'already_owned' };
  db.prepare("UPDATE user_unlocks SET user_id = ?, is_listed = 0, is_new = 1 WHERE id = ?").run(toUserId, unlockId);
  // Réinitialiser photo de profil / bandeau si c'était cet item
  db.prepare("UPDATE users SET profile_image_id = CASE WHEN profile_image_id = ? THEN NULL ELSE profile_image_id END, profile_banner_ref_id = CASE WHEN profile_banner_ref_id = ? THEN NULL ELSE profile_banner_ref_id END WHERE id = ?").run(row.ref_id, row.ref_id, fromUserId);
  return { ok: true };
}

function countNewGiftedItems(userId) {
  return db.prepare("SELECT COUNT(*) as n FROM user_unlocks WHERE user_id = ? AND is_new = 1").get(userId).n;
}
function markGiftItemSeen(userId, unlockId) {
  db.prepare("UPDATE user_unlocks SET is_new = 0 WHERE id = ? AND user_id = ?").run(unlockId, userId);
}

// ── Pour toi (codex promu par l'admin) ───────────────────────────────────
function getCodexFeatured(userId) {
  return db.prepare("SELECT page_id FROM user_codex_featured WHERE user_id = ? ORDER BY added_at ASC").all(userId).map(r => r.page_id);
}
function addCodexFeatured(userId, pageId) {
  db.prepare("INSERT OR IGNORE INTO user_codex_featured (user_id, page_id) VALUES (?, ?)").run(userId, pageId);
}
function removeCodexFeatured(userId, pageId) {
  db.prepare("DELETE FROM user_codex_featured WHERE user_id = ? AND page_id = ?").run(userId, pageId);
}

function getUserOwnedImageIds(userId) {
  return db.prepare("SELECT ref_id FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_image'").all(userId).map(r => r.ref_id);
}

// Admin : donner une image spécifique directement à un utilisateur (sans lootbox aléatoire)
function grantSpecificImageToUser(userId, galleryImageId) {
  const img = db.prepare("SELECT id, rarity FROM gallery_images WHERE id = ?").get(galleryImageId);
  if (!img) return { ok: false, error: 'not_found' };
  const now = new Date().toISOString();
  const rarity = img.rarity || 'common';
  const existing = db.prepare("SELECT id, fusion_copies FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_image' AND ref_id = ?").get(userId, galleryImageId);
  if (existing) {
    if (existing.fusion_copies >= 9) return { ok: false, error: 'max_fusion' };
    db.prepare("UPDATE user_unlocks SET fusion_copies = fusion_copies + 1, is_new = 1 WHERE id = ?").run(existing.id);
    return { ok: true, isFusionCopy: true, fusionCopies: existing.fusion_copies + 1, rarity };
  }
  db.prepare("INSERT INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at, is_new) VALUES (?, 'profile_image', ?, ?, ?, 1)").run(userId, galleryImageId, rarity, now);
  return { ok: true, rarity };
}

// ── Place du marché ───────────────────────────────────────────────────────
function listOnMarketplace(userId, unlockId) {
  const row = db.prepare("SELECT id, ref_id, item_type, rarity, is_listed FROM user_unlocks WHERE id = ? AND user_id = ?").get(unlockId, userId);
  if (!row) return { ok: false, error: 'not_found' };
  if (row.is_listed) return { ok: false, error: 'already_listed' };
  const price = getLootboxConfig().sellPrices[row.rarity] || 1;
  const ins = db.prepare("INSERT INTO marketplace_listings (seller_id, unlock_id, ref_id, item_type, rarity, price) VALUES (?,?,?,?,?,?)").run(userId, unlockId, row.ref_id, row.item_type, row.rarity, price);
  db.prepare("UPDATE user_unlocks SET is_listed = 1 WHERE id = ?").run(unlockId);
  return { ok: true, listingId: ins.lastInsertRowid, price };
}

function unlistFromMarketplace(userId, listingId) {
  const listing = db.prepare("SELECT id, unlock_id FROM marketplace_listings WHERE id = ? AND seller_id = ? AND status = 'active'").get(listingId, userId);
  if (!listing) return { ok: false, error: 'not_found' };
  db.prepare("UPDATE marketplace_listings SET status = 'cancelled' WHERE id = ?").run(listingId);
  db.prepare("UPDATE user_unlocks SET is_listed = 0 WHERE id = ?").run(listing.unlock_id);
  return { ok: true };
}

function buyFromMarketplace(buyerId, listingId) {
  return db.transaction(() => {
    const listing = db.prepare("SELECT * FROM marketplace_listings WHERE id = ? AND status = 'active'").get(listingId);
    if (!listing) return { ok: false, error: 'not_found' };
    if (listing.seller_id === buyerId) return { ok: false, error: 'own_listing' };
    const existing = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = ? AND ref_id = ?").get(buyerId, listing.item_type, listing.ref_id);
    if (existing) return { ok: false, error: 'already_owned' };
    const buyer = db.prepare("SELECT coins FROM users WHERE id = ?").get(buyerId);
    if (!buyer || buyer.coins < listing.price) return { ok: false, error: 'not_enough_coins' };
    db.prepare("UPDATE users SET coins = coins - ? WHERE id = ?").run(listing.price, buyerId);
    db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(listing.price, listing.seller_id);
    db.prepare("UPDATE user_unlocks SET user_id = ?, is_listed = 0 WHERE id = ?").run(buyerId, listing.unlock_id);
    db.prepare("UPDATE marketplace_listings SET status = 'sold', sold_at = datetime('now'), buyer_id = ? WHERE id = ?").run(buyerId, listingId);
    return { ok: true, price: listing.price };
  })();
}

function getMarketplaceListings(options) {
  const { excludeUserId, rarity, limit = 60, offset = 0 } = options || {};
  const wheres = ["ml.status = 'active'"];
  const params = [];
  if (excludeUserId) { wheres.push("ml.seller_id != ?"); params.push(excludeUserId); }
  if (rarity) { wheres.push("ml.rarity = ?"); params.push(rarity); }
  params.push(limit, offset);
  return db.prepare(`SELECT ml.id, ml.seller_id, ml.unlock_id, ml.ref_id, ml.rarity, ml.price, ml.created_at, u.display_name as seller_name, gi.image_paths, gi.title as item_title FROM marketplace_listings ml JOIN users u ON u.id = ml.seller_id JOIN gallery_images gi ON gi.id = ml.ref_id WHERE ${wheres.join(' AND ')} ORDER BY ml.created_at DESC LIMIT ? OFFSET ?`).all(...params).map(r => {
    let paths = []; try { paths = JSON.parse(r.image_paths || '[]'); } catch(_) {}
    return { ...r, thumb: paths[0] || null };
  });
}

function getMyMarketplaceListings(userId) {
  return db.prepare(`SELECT ml.id, ml.unlock_id, ml.ref_id, ml.rarity, ml.price, ml.created_at, gi.image_paths, gi.title as item_title FROM marketplace_listings ml JOIN gallery_images gi ON gi.id = ml.ref_id WHERE ml.seller_id = ? AND ml.status = 'active' ORDER BY ml.created_at DESC`).all(userId).map(r => {
    let paths = []; try { paths = JSON.parse(r.image_paths || '[]'); } catch(_) {}
    return { ...r, thumb: paths[0] || null };
  });
}

// ── Échanges entre utilisateurs ───────────────────────────────────────────
function proposeExchange(fromUserId, unlockId, toUserId, wantType, wantCoins) {
  if (fromUserId === toUserId) return { ok: false, error: 'self' };
  if (!['coins', 'item'].includes(wantType)) return { ok: false, error: 'invalid_type' };
  const row = db.prepare("SELECT id, is_listed FROM user_unlocks WHERE id = ? AND user_id = ?").get(unlockId, fromUserId);
  if (!row) return { ok: false, error: 'not_found' };
  if (row.is_listed) return { ok: false, error: 'listed' };
  const existing = db.prepare("SELECT id FROM exchange_proposals WHERE offer_unlock_id = ? AND status = 'pending'").get(unlockId);
  if (existing) return { ok: false, error: 'already_proposed' };
  const ins = db.prepare("INSERT INTO exchange_proposals (from_user_id, to_user_id, offer_unlock_id, want_type, want_coins) VALUES (?,?,?,?,?)").run(fromUserId, toUserId, unlockId, wantType, wantCoins || 0);
  return { ok: true, proposalId: ins.lastInsertRowid };
}

function acceptExchange(acceptorId, proposalId, offerUnlockId) {
  return db.transaction(() => {
    const p = db.prepare("SELECT * FROM exchange_proposals WHERE id = ? AND to_user_id = ? AND status = 'pending'").get(proposalId, acceptorId);
    if (!p) return { ok: false, error: 'not_found' };
    const theirUnlock = db.prepare("SELECT id, ref_id, item_type, is_listed FROM user_unlocks WHERE id = ? AND user_id = ?").get(p.offer_unlock_id, p.from_user_id);
    if (!theirUnlock || theirUnlock.is_listed) return { ok: false, error: 'item_unavailable' };
    const dup = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = ? AND ref_id = ?").get(acceptorId, theirUnlock.item_type, theirUnlock.ref_id);
    if (dup) return { ok: false, error: 'already_owned' };
    if (p.want_type === 'coins') {
      const acc = db.prepare("SELECT coins FROM users WHERE id = ?").get(acceptorId);
      if (!acc || acc.coins < p.want_coins) return { ok: false, error: 'not_enough_coins' };
      db.prepare("UPDATE users SET coins = coins - ? WHERE id = ?").run(p.want_coins, acceptorId);
      db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(p.want_coins, p.from_user_id);
    } else {
      if (!offerUnlockId) return { ok: false, error: 'missing_item' };
      const myUnlock = db.prepare("SELECT id, ref_id, item_type, is_listed FROM user_unlocks WHERE id = ? AND user_id = ?").get(offerUnlockId, acceptorId);
      if (!myUnlock || myUnlock.is_listed) return { ok: false, error: 'my_item_not_found' };
      const dup2 = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = ? AND ref_id = ?").get(p.from_user_id, myUnlock.item_type, myUnlock.ref_id);
      if (dup2) return { ok: false, error: 'they_already_own_it' };
      db.prepare("UPDATE user_unlocks SET user_id = ? WHERE id = ?").run(p.from_user_id, myUnlock.id);
      db.prepare("UPDATE users SET profile_image_id = CASE WHEN profile_image_id = ? THEN NULL ELSE profile_image_id END, profile_banner_ref_id = CASE WHEN profile_banner_ref_id = ? THEN NULL ELSE profile_banner_ref_id END WHERE id = ?").run(myUnlock.ref_id, myUnlock.ref_id, acceptorId);
    }
    db.prepare("UPDATE user_unlocks SET user_id = ? WHERE id = ?").run(acceptorId, theirUnlock.id);
    db.prepare("UPDATE users SET profile_image_id = CASE WHEN profile_image_id = ? THEN NULL ELSE profile_image_id END, profile_banner_ref_id = CASE WHEN profile_banner_ref_id = ? THEN NULL ELSE profile_banner_ref_id END WHERE id = ?").run(theirUnlock.ref_id, theirUnlock.ref_id, p.from_user_id);
    db.prepare("UPDATE exchange_proposals SET status = 'accepted' WHERE id = ?").run(proposalId);
    db.prepare("UPDATE exchange_proposals SET status = 'cancelled' WHERE offer_unlock_id = ? AND id != ? AND status = 'pending'").run(p.offer_unlock_id, proposalId);
    return { ok: true };
  })();
}

function rejectExchange(userId, proposalId) {
  const p = db.prepare("SELECT id FROM exchange_proposals WHERE id = ? AND to_user_id = ? AND status = 'pending'").get(proposalId, userId);
  if (!p) return { ok: false, error: 'not_found' };
  db.prepare("UPDATE exchange_proposals SET status = 'rejected' WHERE id = ?").run(proposalId);
  return { ok: true };
}

function cancelExchange(userId, proposalId) {
  const p = db.prepare("SELECT id FROM exchange_proposals WHERE id = ? AND from_user_id = ? AND status = 'pending'").get(proposalId, userId);
  if (!p) return { ok: false, error: 'not_found' };
  db.prepare("UPDATE exchange_proposals SET status = 'cancelled' WHERE id = ?").run(proposalId);
  return { ok: true };
}

function getExchangesReceived(userId) {
  return db.prepare(`SELECT ep.id, ep.from_user_id, ep.want_type, ep.want_coins, ep.created_at, u.display_name as from_name, gi.image_paths, gi.title as offer_title, uu.rarity as offer_rarity, uu.id as offer_unlock_id FROM exchange_proposals ep JOIN users u ON u.id = ep.from_user_id JOIN user_unlocks uu ON uu.id = ep.offer_unlock_id JOIN gallery_images gi ON gi.id = uu.ref_id WHERE ep.to_user_id = ? AND ep.status = 'pending' ORDER BY ep.created_at DESC`).all(userId).map(r => {
    let paths = []; try { paths = JSON.parse(r.image_paths || '[]'); } catch(_) {}
    return { ...r, offerThumb: paths[0] || null };
  });
}

function getExchangesSent(userId) {
  return db.prepare(`SELECT ep.id, ep.to_user_id, ep.want_type, ep.want_coins, ep.created_at, u.display_name as to_name, gi.image_paths, gi.title as offer_title, uu.rarity as offer_rarity FROM exchange_proposals ep JOIN users u ON u.id = ep.to_user_id JOIN user_unlocks uu ON uu.id = ep.offer_unlock_id JOIN gallery_images gi ON gi.id = uu.ref_id WHERE ep.from_user_id = ? AND ep.status = 'pending' ORDER BY ep.created_at DESC`).all(userId).map(r => {
    let paths = []; try { paths = JSON.parse(r.image_paths || '[]'); } catch(_) {}
    return { ...r, offerThumb: paths[0] || null };
  });
}

// Revend un charme débloqué → supprime de user_unlocks, réinitialise rating_charm si actif
function sellCharmUnlock(userId, unlockId) {
  const row = db.prepare("SELECT id, ref_id, rarity FROM user_unlocks WHERE id = ? AND user_id = ? AND item_type = 'charm'").get(unlockId, userId);
  if (!row) return { ok: false, error: 'not_found' };
  const charm = db.prepare("SELECT key FROM charms WHERE id = ?").get(row.ref_id);
  if (charm && charm.key === 'star') return { ok: false, error: 'not_sellable' };
  const coins = getLootboxConfig().sellPrices[row.rarity] || 1;
  db.prepare("DELETE FROM user_unlocks WHERE id = ?").run(row.id);
  if (charm) {
    db.prepare("UPDATE users SET coins = coins + ?, rating_charm = CASE WHEN rating_charm = ? THEN 'star' ELSE rating_charm END WHERE id = ?").run(coins, charm.key, userId);
  } else {
    db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(coins, userId);
  }
  return { ok: true, coins };
}

// Revend un thème débloqué → supprime de user_themes, réinitialise active_theme si actif
function sellTheme(userId, themeKey) {
  const def = THEME_DEFINITIONS.find(t => t.key === themeKey);
  if (!def || def.always) return { ok: false, error: 'not_sellable' };
  const row = db.prepare("SELECT id FROM user_themes WHERE user_id = ? AND theme_key = ?").get(userId, themeKey);
  if (!row) return { ok: false, error: 'not_found' };
  const coins = getLootboxConfig().sellPrices[def.rarity] || 1;
  db.prepare("DELETE FROM user_themes WHERE user_id = ? AND theme_key = ?").run(userId, themeKey);
  db.prepare("UPDATE users SET coins = coins + ?, active_theme = CASE WHEN active_theme = ? THEN 'default' ELSE active_theme END WHERE id = ?").run(coins, themeKey, userId);
  return { ok: true, coins };
}

// Achète un item depuis la boutique → débite les pièces, ajoute à user_unlocks
function buyItem(userId, itemType, refId) {
  if (itemType === 'charm') {
    const charmId = parseInt(refId, 10);
    if (isNaN(charmId)) return { ok: false, error: 'invalid_ref' };
    const charm = db.prepare("SELECT id, rarity FROM charms WHERE id = ?").get(charmId);
    if (!charm) return { ok: false, error: 'item_not_found' };
    const rarity = charm.rarity || 'legendary';
    const cfgBuy = getLootboxConfig().buyPrices;
    const price = cfgBuy[rarity] || RARITY_BUY_PRICE[rarity] || RARITY_BUY_PRICE.legendary;
    const user = db.prepare("SELECT coins FROM users WHERE id = ?").get(userId);
    if (!user) return { ok: false, error: 'user_not_found' };
    if (user.coins < price) return { ok: false, error: 'not_enough_coins', need: price, have: user.coins };
    const already = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = 'charm' AND ref_id = ?").get(userId, charmId);
    if (already) return { ok: false, error: 'already_owned' };
    const now = new Date().toISOString();
    db.prepare("INSERT INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, 'charm', ?, ?, ?)").run(userId, charmId, rarity, now);
    db.prepare("UPDATE users SET coins = coins - ? WHERE id = ?").run(price, userId);
    return { ok: true, rarity, coinsSpent: price };
  }
  if (itemType !== 'profile_image') return { ok: false, error: 'invalid_type' };
  const refIdInt = parseInt(refId, 10);
  if (isNaN(refIdInt)) return { ok: false, error: 'invalid_ref' };
  const imgRow = db.prepare("SELECT id, rarity FROM gallery_images WHERE id = ?").get(refIdInt);
  if (!imgRow) return { ok: false, error: 'item_not_found' };
  const rarity = imgRow.rarity || 'common';
  const cfgBuy = getLootboxConfig().buyPrices;
  const price = cfgBuy[rarity] || RARITY_BUY_PRICE[rarity] || RARITY_BUY_PRICE.common;
  const user = db.prepare("SELECT coins, profile_image_id FROM users WHERE id = ?").get(userId);
  if (!user) return { ok: false, error: 'user_not_found' };
  if (user.coins < price) return { ok: false, error: 'not_enough_coins', need: price, have: user.coins };
  // La galerie existe déjà (vérifiée ci-dessus via imgRow)
  // Vérifier pas déjà possédé
  const existing = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = ? AND ref_id = ?").get(userId, itemType, refIdInt);
  if (existing) return { ok: false, error: 'already_owned' };
  db.prepare("INSERT INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, ?, ?, ?, ?)").run(userId, itemType, refIdInt, rarity, new Date().toISOString());
  db.prepare("UPDATE users SET coins = coins - ? WHERE id = ?").run(price, userId);
  return { ok: true, rarity, coinsSpent: price };
}

// Toggle favori sur un item débloqué
function toggleUnlockFavorite(userId, unlockId) {
  const row = db.prepare("SELECT id, is_favorite FROM user_unlocks WHERE id = ? AND user_id = ?").get(unlockId, userId);
  if (!row) return { ok: false };
  const newVal = row.is_favorite ? 0 : 1;
  db.prepare("UPDATE user_unlocks SET is_favorite = ? WHERE id = ?").run(newVal, row.id);
  return { ok: true, isFavorite: !!newVal };
}

// Offre un item précis en tant que cadeau (admin) → crée une lootbox gift
function grantGiftLootbox(targetUserId, giftData) {
  const now = new Date().toISOString();
  db.prepare("INSERT INTO user_lootboxes (user_id, loot_type, gift_data, opened, created_at) VALUES (?, 'gift', ?, 0, ?)").run(targetUserId, JSON.stringify(giftData), now);
}

function getShopItems(userId) {
  // Toutes les images de galerie non encore possédées par l'utilisateur
  const ownedIds = new Set(
    db.prepare("SELECT ref_id FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_image'").all(userId).map(r => r.ref_id)
  );
  return db.prepare("SELECT id, image_paths, title, rarity FROM gallery_images ORDER BY id DESC").all()
    .filter(r => !ownedIds.has(r.id))
    .map(r => {
      let imagePaths = [];
      try { imagePaths = JSON.parse(r.image_paths || '[]'); } catch (_) {}
      const rarity = r.rarity || 'common';
      const cfgBuy = getLootboxConfig().buyPrices;
      return { id: r.id, title: r.title || '', thumb: imagePaths[0] || null, rarity, buyPrice: cfgBuy[rarity] || RARITY_BUY_PRICE[rarity] || RARITY_BUY_PRICE.common };
    });
}

function setProfileImageId(userId, imageId) {
  if (imageId === null || imageId === undefined) {
    db.prepare("UPDATE users SET profile_image_id = NULL WHERE id = ?").run(userId);
    return true;
  }
  const id = parseInt(imageId, 10);
  if (isNaN(id)) return false;
  const unlock = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_image' AND ref_id = ?").get(userId, id);
  if (!unlock) return false;
  db.prepare("UPDATE users SET profile_image_id = ? WHERE id = ?").run(id, userId);
  return true;
}

function setProfileImageCrop(userId, crop) {
  const safe = { x: Number(crop.x) || 50, y: Number(crop.y) || 50, scale: Math.max(1, Math.min(4, Number(crop.scale) || 1)) };
  db.prepare("UPDATE users SET profile_image_crop = ? WHERE id = ?").run(JSON.stringify(safe), userId);
  return true;
}

function setProfileBannerCrop(userId, crop) {
  const safe = { x: Math.max(0, Math.min(100, Number(crop.x) || 50)), y: Math.max(0, Math.min(100, Number(crop.y) || 50)) };
  db.prepare("UPDATE users SET profile_banner_crop = ? WHERE id = ?").run(JSON.stringify(safe), userId);
  return true;
}

// Bandeau vertical : image epic+ affichée en décoration sur le profil public (PC only)
function setProfileBanner(userId, refId) {
  if (refId === null || refId === undefined) {
    db.prepare("UPDATE users SET profile_banner_ref_id = NULL WHERE id = ?").run(userId);
    return { ok: true };
  }
  const id = parseInt(refId, 10);
  if (isNaN(id)) return { ok: false, error: 'invalid_id' };
  const unlock = db.prepare("SELECT id, rarity FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_image' AND ref_id = ?").get(userId, id);
  if (!unlock) return { ok: false, error: 'not_owned' };
  if (!['epic', 'legendary', 'mythic'].includes(unlock.rarity)) return { ok: false, error: 'rarity_too_low' };
  db.prepare("UPDATE users SET profile_banner_ref_id = ? WHERE id = ?").run(id, userId);
  return { ok: true };
}

// Bandeau boutique actif (profile_banners)
function setActiveProfileBanner(userId, bannerId) {
  if (bannerId === null || bannerId === undefined) {
    db.prepare("UPDATE users SET active_profile_banner_id = NULL WHERE id = ?").run(userId);
    return { ok: true };
  }
  const id = parseInt(bannerId, 10);
  if (isNaN(id)) return { ok: false, error: 'invalid_id' };
  const owned = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_banner' AND ref_id = ?").get(userId, id);
  if (!owned) return { ok: false, error: 'not_owned' };
  db.prepare("UPDATE users SET active_profile_banner_id = ?, profile_banner_ref_id = NULL WHERE id = ?").run(id, userId);
  return { ok: true };
}

function getUserOwnedProfileBanners(userId) {
  const owned = db.prepare("SELECT ref_id FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_banner'").all(userId).map(r => r.ref_id);
  if (!owned.length) return [];
  return listProfileBanners().filter(b => owned.includes(b.id));
}

function setLootboxFilters(userId, { allowUltra, allowIrrealiste }) {
  const u = allowUltra      !== undefined ? (allowUltra      ? 1 : 0) : null;
  const i = allowIrrealiste !== undefined ? (allowIrrealiste ? 1 : 0) : null;
  if (u !== null) db.prepare("UPDATE users SET lootbox_allow_ultra = ? WHERE id = ?").run(u, userId);
  if (i !== null) db.prepare("UPDATE users SET lootbox_allow_irrealiste = ? WHERE id = ?").run(i, userId);
  return true;
}

// ── Arcade Memory ─────────────────────────────────────────────────────────
function getMemoryImages(userId, { tag = null, count = 16 } = {}) {
  const user = db.prepare("SELECT lootbox_allow_ultra, lootbox_allow_irrealiste FROM users WHERE id = ?").get(userId);
  const allowUltra = user ? !!user.lootbox_allow_ultra : false;
  const allowIrrealiste = user ? !!user.lootbox_allow_irrealiste : true;
  const ultraTags = new Set(db.prepare("SELECT tag FROM tag_meta WHERE type = 'ultra'").all().map(r => r.tag));
  const irrealisteTags = new Set(db.prepare("SELECT tag FROM tag_meta WHERE type = 'irrealiste'").all().map(r => r.tag));
  let rows = db.prepare("SELECT id, image_paths, title, tags FROM gallery_images WHERE image_paths != '[]' ORDER BY RANDOM() LIMIT 400").all();
  rows = rows.filter(img => {
    let tags = []; try { tags = JSON.parse(img.tags || '[]'); } catch (_) {}
    if (!allowUltra && tags.some(t => ultraTags.has(t))) return false;
    if (!allowIrrealiste && tags.some(t => irrealisteTags.has(t))) return false;
    if (tag && !tags.includes(tag)) return false;
    return true;
  });
  const result = [];
  for (const img of rows) {
    let paths = []; try { paths = JSON.parse(img.image_paths || '[]'); } catch (_) {}
    if (!paths.length) continue;
    result.push({ id: img.id, thumb: paths[0], title: img.title || '' });
    if (result.length >= count) break;
  }
  return result;
}

function getMemoryTags(userId, minImages = 8) {
  const user = db.prepare("SELECT lootbox_allow_ultra, lootbox_allow_irrealiste FROM users WHERE id = ?").get(userId);
  const allowUltra = user ? !!user.lootbox_allow_ultra : false;
  const allowIrrealiste = user ? !!user.lootbox_allow_irrealiste : true;
  const ultraTags = new Set(db.prepare("SELECT tag FROM tag_meta WHERE type = 'ultra'").all().map(r => r.tag));
  const irrealisteTags = new Set(db.prepare("SELECT tag FROM tag_meta WHERE type = 'irrealiste'").all().map(r => r.tag));
  const rows = db.prepare("SELECT image_paths, tags FROM gallery_images WHERE image_paths != '[]'").all();
  const tagCount = {};
  for (const img of rows) {
    let tags = [], paths = [];
    try { tags = JSON.parse(img.tags || '[]'); } catch (_) {}
    try { paths = JSON.parse(img.image_paths || '[]'); } catch (_) {}
    if (!paths.length) continue;
    if (!allowUltra && tags.some(t => ultraTags.has(t))) continue;
    if (!allowIrrealiste && tags.some(t => irrealisteTags.has(t))) continue;
    for (const tag of tags) tagCount[tag] = (tagCount[tag] || 0) + 1;
  }
  return Object.entries(tagCount)
    .filter(([, c]) => c >= minImages)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 80)
    .map(([tag, count]) => ({ tag, count }));
}

function updateArcadeStats(userId, level, score) {
  const current = getUserById(userId);
  if (!current) return;
  const newLevel = Math.max(current.arcadeMemoryBestLevel, level);
  const newScore = Math.max(current.arcadeMemoryBestScore, score);
  db.prepare(
    "UPDATE users SET arcade_memory_best_level = ?, arcade_memory_best_score = ? WHERE id = ?"
  ).run(newLevel, newScore, userId);
}

function getFrenchDate() {
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date()).split('/').reverse().join('-');
}

function normalizeWordleWord(str) {
  return String(str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
}

function getWordlePool() {
  const rows = db.prepare("SELECT id, title, meta, tags FROM wiki_pages").all();
  const words = new Map(); // normalized → [original display string, pageId]
  for (const row of rows) {
    // Exclude pages tagged "ultra"
    let tags = [];
    try { tags = JSON.parse(row.tags || '[]'); } catch (_) {}
    if (tags.map(t => String(t).toLowerCase()).includes('ultra')) continue;

    const title = (row.title || '').trim();
    const norm = normalizeWordleWord(title);
    if (norm.length >= 4 && norm.length <= 10) words.set(norm, [title, row.id]);
    let meta = {};
    try { meta = JSON.parse(row.meta || '{}'); } catch (_) {}
    const variantes = Array.isArray(meta.variantes) ? meta.variantes : [];
    for (const v of variantes) {
      let vName = '';
      if (typeof v === 'string') vName = v.trim();
      else if (v && typeof v === 'object') vName = String(v.name || v.value || v.label || v.text || '').trim();
      if (!vName) continue;
      const vNorm = normalizeWordleWord(vName);
      if (vNorm.length >= 4 && vNorm.length <= 10 && !words.has(vNorm)) words.set(vNorm, [vName, row.id]);
    }
  }
  return Array.from(words.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  // Each entry: [norm, [originalTitle, pageId]]
}

function getWordleDaily() {
  const today = getFrenchDate();
  const existing = db.prepare("SELECT word, source_title, source_id FROM wordle_daily WHERE date = ?").get(today);
  if (existing) return { date: today, word: existing.word, sourceTitle: existing.source_title, sourceId: existing.source_id };

  const recentWords = new Set(
    db.prepare("SELECT word FROM wordle_daily WHERE date >= date(?, '-30 days')").all(today).map(r => r.word)
  );
  const fullPool = getWordlePool();
  const pool = fullPool.filter(([norm]) => !recentWords.has(norm));
  const finalPool = pool.length ? pool : fullPool;
  if (!finalPool.length) return null;

  const dateNum = parseInt(today.replace(/-/g, ''), 10);
  const [norm, [original, pageId]] = finalPool[dateNum % finalPool.length];
  db.prepare("INSERT OR IGNORE INTO wordle_daily (date, word, source_title, source_id) VALUES (?, ?, ?, ?)").run(today, norm, original, pageId);
  return { date: today, word: norm, sourceTitle: original, sourceId: pageId };
}

function getWordleUserGame(userId, date) {
  const row = db.prepare("SELECT guesses, solved, reward_granted, game_ended FROM wordle_user_game WHERE user_id = ? AND date = ?").get(userId, date);
  if (!row) return { guesses: [], solved: false, rewardGranted: false, gameEnded: false };
  let guesses = [];
  try { guesses = JSON.parse(row.guesses || '[]'); } catch (_) {}
  return { guesses, solved: !!row.solved, rewardGranted: !!row.reward_granted, gameEnded: !!row.game_ended };
}

function saveWordleGuess(userId, date, guesses, solved, rewardGranted, gameEnded) {
  db.prepare(`
    INSERT INTO wordle_user_game (user_id, date, guesses, solved, reward_granted, game_ended) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, date) DO UPDATE SET
      guesses=excluded.guesses, solved=excluded.solved,
      reward_granted=excluded.reward_granted, game_ended=excluded.game_ended
  `).run(userId, date, JSON.stringify(guesses), solved ? 1 : 0, rewardGranted ? 1 : 0, gameEnded ? 1 : 0);
}

// ── Memory boutique ────────────────────────────────────────────────────────────
const VALID_MEMORY_COLORS = new Set(['default','purple','red','forest','navy','slate','gold','darkred']);
const MEMORY_COLOR_PRICES = { default:0, purple:1, red:1, forest:1, navy:1, slate:1, gold:10, darkred:10 };

function getMemoryShop(userId) {
  try {
    const user = db.prepare("SELECT memory_card_charm_id, memory_card_color, coins FROM users WHERE id=?").get(userId);
    if (!user) return null;
    const charms = db.prepare(`
      SELECT c.id, c.symbol, c.label, c.rarity,
        CASE WHEN u.ref_id IS NOT NULL THEN 1 ELSE 0 END AS owned
      FROM charms c
      LEFT JOIN user_unlocks u ON u.ref_id = c.id AND u.item_type = 'charm' AND u.user_id = ?
      ORDER BY owned DESC, c.label
    `).all(userId);
    const ownedColors = db.prepare("SELECT color_key FROM user_memory_colors WHERE user_id=?").all(userId).map(r => r.color_key);
    if (!ownedColors.includes('default')) ownedColors.unshift('default');
    return {
      selectedCharmId: user.memory_card_charm_id || null,
      selectedColor: user.memory_card_color || 'default',
      coins: user.coins || 0,
      charms,
      ownedColors,
    };
  } catch (e) {
    console.error('[getMemoryShop] error:', e.message);
    return null;
  }
}

function setMemoryCardIcon(userId, charmId) {
  db.prepare("UPDATE users SET memory_card_charm_id=? WHERE id=?").run(charmId || null, userId);
}

function buyOrSetMemoryColor(userId, colorKey) {
  if (!VALID_MEMORY_COLORS.has(colorKey)) return { ok: false, error: 'invalid_color' };
  const isOwned = colorKey === 'default' || !!db.prepare("SELECT 1 FROM user_memory_colors WHERE user_id=? AND color_key=?").get(userId, colorKey);
  if (!isOwned) {
    const price = MEMORY_COLOR_PRICES[colorKey] || 1;
    const user = db.prepare("SELECT coins FROM users WHERE id=?").get(userId);
    if (!user || user.coins < price) return { ok: false, error: 'not_enough_coins' };
    db.prepare("UPDATE users SET coins = MAX(0, coins - ?) WHERE id=?").run(price, userId);
    db.prepare("INSERT OR IGNORE INTO user_memory_colors (user_id, color_key) VALUES (?,?)").run(userId, colorKey);
  }
  db.prepare("UPDATE users SET memory_card_color=? WHERE id=?").run(colorKey, userId);
  const newCoins = (db.prepare("SELECT coins FROM users WHERE id=?").get(userId) || {}).coins || 0;
  return { ok: true, newCoins };
}

function updateWordleStreakAndStats(userId, date, solved) {
  const user = db.prepare("SELECT wordle_current_streak, wordle_best_streak, wordle_total_played, wordle_total_wins FROM users WHERE id = ?").get(userId);
  if (!user) return;

  let streak = 0;
  if (solved) {
    // Count consecutive days going backwards from yesterday
    const pastSolved = db.prepare(
      "SELECT date FROM wordle_user_game WHERE user_id = ? AND solved = 1 AND date < ? ORDER BY date DESC"
    ).all(userId, date).map(r => r.date);
    streak = 1;
    let prev = date;
    for (const d of pastSolved) {
      const prevDate = new Date(prev + 'T00:00:00Z');
      prevDate.setUTCDate(prevDate.getUTCDate() - 1);
      if (d === prevDate.toISOString().slice(0, 10)) { streak++; prev = d; }
      else break;
    }
  }

  const bestStreak = Math.max(user.wordle_best_streak || 0, streak);
  const totalPlayed = (user.wordle_total_played || 0) + 1;
  const totalWins   = (user.wordle_total_wins   || 0) + (solved ? 1 : 0);
  db.prepare(`
    UPDATE users SET wordle_current_streak=?, wordle_best_streak=?, wordle_total_played=?, wordle_total_wins=? WHERE id=?
  `).run(streak, bestStreak, totalPlayed, totalWins, userId);
}

// ── Capacités passives ──────────────────────────────────────────────────────
const PASSIFS = [
  { id: '', name: '— Aucun passif —', desc: '' },
  { id: 'curiosite_insatiable', name: 'Curiosité insatiable', desc: 'Tous les 10 dégâts infligés, +1 Vitesse (partie uniquement)' },
  { id: 'mode_hysterie', name: 'Mode Hystérie', desc: 'À 80% de dégâts reçus : défense annulée, attaques gratuites et +40% de dégâts' },
];

// ── Effets spéciaux d'action ────────────────────────────────────────────────
const ACTION_EFFETS = [
  { id: '', name: '— Aucun effet —' },
  // Les effets spéciaux d'action seront ajoutés ici
];

// ── Collections de cartes personnages ────────────────────────────────────
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS card_collections (
      id          INTEGER PRIMARY KEY,
      name        TEXT    NOT NULL DEFAULT '',
      slug        TEXT    NOT NULL DEFAULT '',
      description TEXT    NOT NULL DEFAULT '',
      color       TEXT    NOT NULL DEFAULT '#6366f1',
      banner_path TEXT    NOT NULL DEFAULT '',
      sort_order  INTEGER NOT NULL DEFAULT 0,
      is_published INTEGER NOT NULL DEFAULT 1,
      created_at  INTEGER DEFAULT (unixepoch())
    )
  `);
} catch(_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN collection_id INTEGER REFERENCES card_collections(id)"); } catch(_) {}

// Fonctionnalité retirée (remplacée par les classeurs, voir plus bas) —
// table/colonne laissées en place par prudence (données existantes), mais
// plus aucune fonction ni route n'y touche.

// ── Classeurs (albums à collectionner, type Panini) : regroupent des cartes
// Codex (wiki_pages). Une carte n'appartient qu'à un seul classeur à la fois
// — simple colonne nullable classeur_id sur wiki_pages (même principe que
// protagonistes.collection_id ci-dessus), pas de table de liaison nécessaire.
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS classeurs (
      id          INTEGER PRIMARY KEY,
      name        TEXT    NOT NULL DEFAULT '',
      slug        TEXT    NOT NULL DEFAULT '',
      description TEXT    NOT NULL DEFAULT '',
      color       TEXT    NOT NULL DEFAULT '#6366f1',
      banner_path TEXT    NOT NULL DEFAULT '',
      sort_order  INTEGER NOT NULL DEFAULT 0,
      is_published INTEGER NOT NULL DEFAULT 1,
      created_at  INTEGER DEFAULT (unixepoch())
    )
  `);
} catch(_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN classeur_id INTEGER REFERENCES classeurs(id)"); } catch(_) {}
// Un classeur peut aussi contenir des cartes personnages, affichées dans un
// chapitre dédié (distinct des cartes Codex) sur la page du classeur — même
// principe "une carte = un seul classeur" que wiki_pages.classeur_id.
try { db.exec("ALTER TABLE protagonistes ADD COLUMN classeur_id INTEGER REFERENCES classeurs(id)"); } catch(_) {}
// Maturité du classeur : '' (normal) | 'ultra' | 'irrealiste' — même
// convention que protagonistes.special, permet de le filtrer comme le reste
// du site (voir window.ULTRA_MODE/IRREALISTE_MODE, public/wiki.js).
try { db.exec("ALTER TABLE classeurs ADD COLUMN special TEXT NOT NULL DEFAULT ''"); } catch(_) {}

function listClasseurs() {
  return db.prepare(
    `SELECT c.*,
       (SELECT COUNT(*) FROM wiki_pages w WHERE w.classeur_id = c.id) as codex_card_count,
       (SELECT COUNT(*) FROM protagonistes p WHERE p.classeur_id = c.id) as personnage_card_count
     FROM classeurs c
     ORDER BY c.sort_order, c.name COLLATE NOCASE`
  ).all().map((c) => ({ ...c, card_count: c.codex_card_count + c.personnage_card_count }));
}

function getClasseur(id) {
  return db.prepare("SELECT * FROM classeurs WHERE id=?").get(id);
}

function createClasseur({ name, slug, description, color, sortOrder, isPublished, special }) {
  const validSpecial = ['', 'ultra', 'irrealiste'];
  const r = db.prepare(
    "INSERT INTO classeurs (name,slug,description,color,sort_order,is_published,special) VALUES (?,?,?,?,?,?,?)"
  ).run(
    String(name||'').trim(),
    String(slug||'').trim().toLowerCase().replace(/\s+/g,'-').replace(/[^a-z0-9-]/g,''),
    String(description||'').trim(),
    String(color||'#6366f1').trim(),
    Number(sortOrder)||0,
    isPublished ? 1 : 0,
    validSpecial.includes(special) ? special : ''
  );
  return r.lastInsertRowid;
}

function updateClasseur(id, { name, slug, description, color, sortOrder, isPublished, special }) {
  const validSpecial = ['', 'ultra', 'irrealiste'];
  db.prepare(
    "UPDATE classeurs SET name=?,slug=?,description=?,color=?,sort_order=?,is_published=?,special=? WHERE id=?"
  ).run(
    String(name||'').trim(),
    String(slug||'').trim().toLowerCase().replace(/\s+/g,'-').replace(/[^a-z0-9-]/g,''),
    String(description||'').trim(),
    String(color||'#6366f1').trim(),
    Number(sortOrder)||0,
    isPublished ? 1 : 0,
    validSpecial.includes(special) ? special : '',
    id
  );
}

function deleteClasseur(id) {
  db.prepare("UPDATE wiki_pages SET classeur_id=NULL WHERE classeur_id=?").run(id);
  db.prepare("UPDATE protagonistes SET classeur_id=NULL WHERE classeur_id=?").run(id);
  db.prepare("DELETE FROM classeurs WHERE id=?").run(id);
}

function setWikiCardClasseur(wikiPageId, classeurId) {
  db.prepare("UPDATE wiki_pages SET classeur_id=? WHERE id=?")
    .run(classeurId || null, wikiPageId);
}

function setPersonnageClasseur(protagonisteId, classeurId) {
  db.prepare("UPDATE protagonistes SET classeur_id=? WHERE id=?")
    .run(classeurId || null, protagonisteId);
}

// Classeurs publiés avec la progression d'un joueur (owned/total) — page
// liste (views/profil-classeurs.ejs). "Possédé" = au moins une ligne dans
// user_cards pour cette page Codex, peu importe la déclinaison obtenue.
function listClasseursWithProgress(userId) {
  const ownedCodexIds = new Set(
    db.prepare("SELECT DISTINCT wiki_page_id FROM user_cards WHERE user_id=?").all(userId).map((r) => r.wiki_page_id)
  );
  const ownedPersonnageIds = new Set(
    db.prepare("SELECT DISTINCT protagoniste_id FROM user_personnage_cards WHERE user_id=?").all(userId).map((r) => r.protagoniste_id)
  );
  const classeurs = db.prepare(
    "SELECT * FROM classeurs WHERE is_published=1 ORDER BY sort_order, name COLLATE NOCASE"
  ).all();
  const codexMembers = db.prepare("SELECT id, classeur_id FROM wiki_pages WHERE classeur_id IS NOT NULL").all();
  const personnageMembers = db.prepare("SELECT id, classeur_id FROM protagonistes WHERE classeur_id IS NOT NULL").all();
  const byClasseurCodex = {};
  codexMembers.forEach((m) => { (byClasseurCodex[m.classeur_id] = byClasseurCodex[m.classeur_id] || []).push(m.id); });
  const byClasseurPersonnage = {};
  personnageMembers.forEach((m) => { (byClasseurPersonnage[m.classeur_id] = byClasseurPersonnage[m.classeur_id] || []).push(m.id); });
  return classeurs.map((c) => {
    const codexIds = byClasseurCodex[c.id] || [];
    const personnageIds = byClasseurPersonnage[c.id] || [];
    const owned = codexIds.filter((id) => ownedCodexIds.has(id)).length
      + personnageIds.filter((id) => ownedPersonnageIds.has(id)).length;
    const total = codexIds.length + personnageIds.length;
    return { ...c, owned, total, complete: total > 0 && owned >= total };
  });
}

// Détail d'un classeur avec ses cartes et leur statut possédé/manquant pour
// ce joueur — page détail (views/profil-classeur-detail.ejs). Deux chapitres
// séparés (codexCards / personnageCards), chacun des deux systèmes de cartes
// du site ayant son propre suivi de possession (user_cards / user_personnage_cards).
function getClasseurWithCards(classeurId, userId) {
  const classeur = db.prepare("SELECT * FROM classeurs WHERE id=?").get(classeurId);
  if (!classeur) return null;

  const ownedCodexIds = new Set(
    db.prepare("SELECT DISTINCT wiki_page_id FROM user_cards WHERE user_id=?").all(userId).map((r) => r.wiki_page_id)
  );
  const codexCards = db.prepare(
    "SELECT id, title, card_rarity, card_summary, image_paths FROM wiki_pages WHERE classeur_id=? ORDER BY title"
  ).all(classeurId).map((w) => {
    let imagePaths = []; try { imagePaths = JSON.parse(w.image_paths || "[]"); } catch (_) {}
    return {
      id: w.id, title: w.title, rarity: w.card_rarity || "rare", summary: w.card_summary || null,
      thumb: imagePaths[0] || null, owned: ownedCodexIds.has(w.id),
    };
  });

  const ownedPersonnageIds = new Set(
    db.prepare("SELECT DISTINCT protagoniste_id FROM user_personnage_cards WHERE user_id=?").all(userId).map((r) => r.protagoniste_id)
  );
  const personnageCards = db.prepare(
    "SELECT id, name, card_rarity, image_path FROM protagonistes WHERE classeur_id=? ORDER BY name COLLATE NOCASE"
  ).all(classeurId).map((p) => ({
    id: p.id, title: p.name, rarity: p.card_rarity || "rare", summary: null,
    thumb: p.image_path || null, owned: ownedPersonnageIds.has(p.id),
  }));

  const owned = codexCards.filter((c) => c.owned).length + personnageCards.filter((c) => c.owned).length;
  const total = codexCards.length + personnageCards.length;
  return { ...classeur, codexCards, personnageCards, owned, total };
}

// ── Sécurité login : suivi des échecs par username ───────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS login_failures (
    username   TEXT    PRIMARY KEY,
    count      INTEGER NOT NULL DEFAULT 0,
    last_at    TEXT    NOT NULL DEFAULT ''
  )
`);

function recordLoginFailure(username) {
  db.prepare(`
    INSERT INTO login_failures (username, count, last_at)
    VALUES (?, 1, datetime('now'))
    ON CONFLICT(username) DO UPDATE SET
      count   = count + 1,
      last_at = datetime('now')
  `).run(String(username).toLowerCase().trim());
}

function getLoginFailureCount(username) {
  const row = db.prepare("SELECT count FROM login_failures WHERE username = ?").get(String(username).toLowerCase().trim());
  return row ? row.count : 0;
}

function resetLoginFailures(username) {
  db.prepare("DELETE FROM login_failures WHERE username = ?").run(String(username).toLowerCase().trim());
}

// ── Races / Espèces ───────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS races (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL DEFAULT '',
    slug        TEXT    NOT NULL DEFAULT '',
    description TEXT    NOT NULL DEFAULT '',
    color       TEXT    NOT NULL DEFAULT '#6366f1',
    icon        TEXT    NOT NULL DEFAULT '',
    nature      TEXT    NOT NULL DEFAULT '',
    sort_order  INTEGER NOT NULL DEFAULT 0
  )
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS race_clans (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    race_id     INTEGER NOT NULL REFERENCES races(id) ON DELETE CASCADE,
    name        TEXT    NOT NULL DEFAULT '',
    slug        TEXT    NOT NULL DEFAULT '',
    description TEXT    NOT NULL DEFAULT '',
    color       TEXT    NOT NULL DEFAULT '',
    sort_order  INTEGER NOT NULL DEFAULT 0
  )
`);
try { db.exec("ALTER TABLE protagonistes ADD COLUMN race_id INTEGER REFERENCES races(id)"); } catch(_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN clan_id INTEGER REFERENCES race_clans(id)"); } catch(_) {}
try { db.exec("ALTER TABLE races ADD COLUMN nature TEXT NOT NULL DEFAULT ''"); } catch(_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN origine TEXT NOT NULL DEFAULT ''"); } catch(_) {}

function listRaces() {
  const races = db.prepare("SELECT * FROM races ORDER BY sort_order, name").all();
  return races.map(function(r) {
    const clans = db.prepare("SELECT * FROM race_clans WHERE race_id=? ORDER BY sort_order, name").all(r.id);
    const count = db.prepare("SELECT COUNT(*) as n FROM protagonistes WHERE race_id=?").get(r.id).n;
    return { ...r, clans, count };
  });
}

function getRace(id) {
  const r = db.prepare("SELECT * FROM races WHERE id=?").get(id);
  if (!r) return null;
  r.clans = db.prepare("SELECT * FROM race_clans WHERE race_id=? ORDER BY sort_order, name").all(r.id);
  return r;
}

const VALID_NATURES_RACE = new Set(["humain", "monstre", "animal", "pokemon", "autre", ""]);

function createRace({ name, slug, description, color, icon, nature, sortOrder }) {
  const r = db.prepare(
    "INSERT INTO races (name,slug,description,color,icon,nature,sort_order) VALUES (?,?,?,?,?,?,?)"
  ).run(
    String(name || '').trim(),
    String(slug || name || '').trim().toLowerCase().replace(/\s+/g, '_'),
    String(description || '').trim(),
    String(color || '#6366f1'),
    String(icon || '').trim(),
    VALID_NATURES_RACE.has(String(nature || '')) ? String(nature || '') : '',
    Number(sortOrder) || 0
  );
  return r.lastInsertRowid;
}

function updateRace(id, { name, slug, description, color, icon, nature, sortOrder }) {
  db.prepare(
    "UPDATE races SET name=?,slug=?,description=?,color=?,icon=?,nature=?,sort_order=? WHERE id=?"
  ).run(
    String(name || '').trim(),
    String(slug || name || '').trim().toLowerCase().replace(/\s+/g, '_'),
    String(description || '').trim(),
    String(color || '#6366f1'),
    String(icon || '').trim(),
    VALID_NATURES_RACE.has(String(nature || '')) ? String(nature || '') : '',
    Number(sortOrder) || 0,
    id
  );
}

function deleteRace(id) {
  db.prepare("UPDATE protagonistes SET race_id=NULL, clan_id=NULL WHERE race_id=?").run(id);
  db.prepare("DELETE FROM races WHERE id=?").run(id);
}

function listClansForRace(raceId) {
  return db.prepare("SELECT * FROM race_clans WHERE race_id=? ORDER BY sort_order, name").all(raceId);
}

function createClan(raceId, { name, slug, description, color, sortOrder }) {
  const r = db.prepare(
    "INSERT INTO race_clans (race_id,name,slug,description,color,sort_order) VALUES (?,?,?,?,?,?)"
  ).run(
    raceId,
    String(name || '').trim(),
    String(slug || name || '').trim().toLowerCase().replace(/\s+/g, '_'),
    String(description || '').trim(),
    String(color || '').trim(),
    Number(sortOrder) || 0
  );
  return r.lastInsertRowid;
}

function updateClan(id, { name, slug, description, color, sortOrder }) {
  db.prepare(
    "UPDATE race_clans SET name=?,slug=?,description=?,color=?,sort_order=? WHERE id=?"
  ).run(
    String(name || '').trim(),
    String(slug || name || '').trim().toLowerCase().replace(/\s+/g, '_'),
    String(description || '').trim(),
    String(color || '').trim(),
    Number(sortOrder) || 0,
    id
  );
}

function deleteClan(id) {
  db.prepare("UPDATE protagonistes SET clan_id=NULL WHERE clan_id=?").run(id);
  db.prepare("DELETE FROM race_clans WHERE id=?").run(id);
}

function setProtagonisteRace(protagonisteId, raceId, clanId) {
  db.prepare("UPDATE protagonistes SET race_id=?, clan_id=? WHERE id=?")
    .run(raceId || null, clanId || null, protagonisteId);
}

// ── Jeu de cartes — sessions ──────────────────────────────────────────────
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS card_game_sessions (
      id         INTEGER PRIMARY KEY,
      user_id    INTEGER NOT NULL,
      state      TEXT    NOT NULL DEFAULT '{}',
      status     TEXT    NOT NULL DEFAULT 'active',
      winner     INTEGER,
      created_at INTEGER DEFAULT (unixepoch()),
      updated_at INTEGER DEFAULT (unixepoch())
    )
  `);
} catch(_) {}

function getActiveCardGameSession(userId) {
  const row = db.prepare(
    "SELECT * FROM card_game_sessions WHERE user_id=? AND status='active' ORDER BY id DESC LIMIT 1"
  ).get(userId);
  if (!row) return null;
  try { row.state = JSON.parse(row.state); } catch { row.state = {}; }
  return row;
}

function createCardGameSession(userId, state) {
  const r = db.prepare("INSERT INTO card_game_sessions (user_id, state) VALUES (?,?)")
    .run(userId, JSON.stringify(state));
  return r.lastInsertRowid;
}

function updateCardGameSession(id, state, status = 'active', winner = null) {
  db.prepare("UPDATE card_game_sessions SET state=?, status=?, winner=?, updated_at=unixepoch() WHERE id=?")
    .run(JSON.stringify(state), status, winner, id);
}

const CG_CATEGORIES = ['partenaires', 'position', 'lieux', 'jeu_de_role', 'tenues', 'objets', 'pratique'];
const CG_PLACEHOLDERS = CG_CATEGORIES.map(() => '?').join(',');

function getPlayerCardGameDeck(userId) {
  return db.prepare(`
    SELECT wp.id, wp.title, wp.category, wp.image_path, wp.card_summary, uc.rarity
    FROM user_cards uc
    JOIN wiki_pages wp ON wp.id = uc.wiki_page_id
    WHERE uc.user_id = ? AND wp.category IN (${CG_PLACEHOLDERS})
    ORDER BY RANDOM() LIMIT 20
  `).all(userId, ...CG_CATEGORIES).map(r => ({
    key: 'wiki_' + r.id,
    id: r.id, type: r.category,
    title: r.title, summary: r.card_summary || '',
    rarity: r.rarity || 'common', thumb: r.image_path || null,
  }));
}

function getAICardGameDeck() {
  return db.prepare(`
    SELECT id, title, category, image_path, card_summary, card_rarity AS rarity
    FROM wiki_pages
    WHERE category IN (${CG_PLACEHOLDERS})
    ORDER BY RANDOM() LIMIT 20
  `).all(...CG_CATEGORIES).map(r => ({
    key: 'wiki_' + r.id,
    id: r.id, type: r.category,
    title: r.title, summary: r.card_summary || '',
    rarity: r.rarity || 'common', thumb: r.image_path || null,
  }));
}

function getAICardGamePersonnage() {
  const r = db.prepare(
    `SELECT id, name, description, gender, nature, parody, image_path,
            vitesse, defense, dom_sub, orientation, pv, passif,
            action_prelim_name, action_prelim_power,
            action_acte_name, action_acte_power,
            action_finition_name, action_finition_power
     FROM protagonistes WHERE is_base_deck=1 AND is_ultra=0 ORDER BY RANDOM() LIMIT 1`
  ).get();
  if (!r) return null;
  return {
    id: r.id, name: r.name, title: r.name,
    gender: r.gender || '', nature: r.nature || '', parody: r.parody || '',
    thumb: r.image_path || null,
    vitesse: r.vitesse ?? 5, defense: r.defense ?? 5,
    pv: r.pv ?? 100, domSub: r.dom_sub ?? 0,
    passif: r.passif || '',
    actionPrelimName: r.action_prelim_name || '', actionPrelimPower: r.action_prelim_power ?? 3,
    actionActeName:   r.action_acte_name   || '', actionActePower:   r.action_acte_power   ?? 7,
    actionFinitionName: r.action_finition_name || '', actionFinitionPower: r.action_finition_power ?? 20,
  };
}

// ── Fonctions traductions ──────────────────────────────────────────────────────
function getTranslation(entity, id, field, lang) {
  const row = db.prepare(
    "SELECT value FROM translations WHERE entity=? AND entity_id=? AND field=? AND lang=?"
  ).get(entity, id, field, lang);
  return row ? row.value : null;
}

function setTranslation(entity, id, field, lang, value) {
  if (!value || !String(value).trim()) {
    db.prepare(
      "DELETE FROM translations WHERE entity=? AND entity_id=? AND field=? AND lang=?"
    ).run(entity, id, field, lang);
  } else {
    db.prepare(
      "INSERT OR REPLACE INTO translations (entity, entity_id, field, lang, value) VALUES (?,?,?,?,?)"
    ).run(entity, id, field, lang, String(value).trim());
  }
}

// Retourne un objet { field: value } pour tous les champs traduits d'un item.
function getTranslationsForEntity(entity, id, lang) {
  const rows = db.prepare(
    "SELECT field, value FROM translations WHERE entity=? AND entity_id=? AND lang=?"
  ).all(entity, id, lang);
  const out = {};
  rows.forEach((r) => { out[r.field] = r.value; });
  return out;
}

// Retourne { [entity_id]: value } pour un champ donné — utile pour enrichir des listes
function getFieldTranslationsByEntity(entity, field, lang) {
  const rows = db.prepare(
    "SELECT entity_id, value FROM translations WHERE entity=? AND field=? AND lang=?"
  ).all(entity, field, lang);
  const out = {};
  rows.forEach((r) => { out[r.entity_id] = r.value; });
  return out;
}

// ── Auteurs Codex ────────────────────────────────────────────────────────────
function listCodexAuthors() {
  return db.prepare(`SELECT * FROM codex_authors ORDER BY name ASC`).all();
}
function getCodexAuthorBySlug(slug) {
  return db.prepare(`SELECT * FROM codex_authors WHERE slug=?`).get(slug);
}
function createCodexAuthor({ slug, name, credentials, bio, avatar_url }) {
  const r = db.prepare(`INSERT INTO codex_authors (slug, name, credentials, bio, avatar_url) VALUES (?,?,?,?,?)`)
    .run(slug, name || '', credentials || '', bio || '', avatar_url || '');
  return r.lastInsertRowid;
}
function updateCodexAuthor(slug, { name, credentials, bio, avatar_url }) {
  db.prepare(`UPDATE codex_authors SET name=?, credentials=?, bio=?, avatar_url=? WHERE slug=?`)
    .run(name || '', credentials || '', bio || '', avatar_url || '', slug);
}
function deleteCodexAuthor(slug) {
  db.prepare(`DELETE FROM codex_authors WHERE slug=?`).run(slug);
}

// ── Profil Quiz ─────────────────────────────────────────────────────────────

function listProfilQuizTypes() {
  return db.prepare("SELECT * FROM profil_quiz_types ORDER BY id").all();
}

function getProfilQuizType(slug) {
  return db.prepare("SELECT * FROM profil_quiz_types WHERE slug=?").get(slug);
}

function getProfilQuizAxes(typeId) {
  return db.prepare("SELECT * FROM profil_quiz_axes WHERE type_id=? ORDER BY sort_order").all(typeId);
}

function getProfilQuizQuestions(typeId) {
  return db.prepare("SELECT q.*, a.slug as axis_slug, a.name as axis_name, a.pole1_code, a.pole1_label, a.pole2_code, a.pole2_label, a.is_position FROM profil_quiz_questions q JOIN profil_quiz_axes a ON a.id=q.axis_id WHERE q.type_id=? ORDER BY q.sort_order").all(typeId);
}

function getProfilQuizArchetypes(typeId) {
  return db.prepare("SELECT * FROM profil_quiz_archetypes WHERE type_id=? ORDER BY world, code").all(typeId);
}

function getProfilQuizAttempt(id, userId) {
  return db.prepare("SELECT * FROM profil_quiz_attempts WHERE id=? AND user_id=?").get(id, userId);
}

function listProfilQuizAttempts(typeId, userId) {
  return db.prepare("SELECT * FROM profil_quiz_attempts WHERE type_id=? AND user_id=? ORDER BY created_at DESC").all(typeId, userId);
}

function saveProfilQuizAttempt({ typeId, userId, answers, scores, resultCode, resultPosition, resultArchetype, completed }) {
  const now = new Date().toISOString();
  const info = db.prepare(
    "INSERT INTO profil_quiz_attempts (type_id, user_id, answers, scores, result_code, result_position, result_archetype, completed, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)"
  ).run(typeId, userId, JSON.stringify(answers||{}), JSON.stringify(scores||{}), resultCode||'', resultPosition||'', resultArchetype||'', completed?1:0, now, now);
  return info.lastInsertRowid;
}

function createProfilQuizQuestion({ typeId, axisId, pole, text, sortOrder }) {
  return db.prepare("INSERT INTO profil_quiz_questions (type_id, axis_id, pole, text, sort_order) VALUES (?,?,?,?,?)").run(typeId, axisId, pole, text, sortOrder||0).lastInsertRowid;
}

function updateProfilQuizQuestion(id, { text, axisId, pole, sortOrder }) {
  db.prepare("UPDATE profil_quiz_questions SET text=?, axis_id=?, pole=?, sort_order=? WHERE id=?").run(text, axisId, pole, sortOrder||0, id);
}

function deleteProfilQuizQuestion(id) {
  db.prepare("DELETE FROM profil_quiz_questions WHERE id=?").run(id);
}

function createProfilQuizArchetype({ typeId, code, name, world, description }) {
  return db.prepare("INSERT INTO profil_quiz_archetypes (type_id, code, name, world, description) VALUES (?,?,?,?,?)").run(typeId, code, name, world||'', description||'').lastInsertRowid;
}

function updateProfilQuizArchetype(id, { code, name, world, description }) {
  db.prepare("UPDATE profil_quiz_archetypes SET code=?, name=?, world=?, description=? WHERE id=?").run(code, name, world||'', description||'', id);
}

function deleteProfilQuizArchetype(id) {
  db.prepare("DELETE FROM profil_quiz_archetypes WHERE id=?").run(id);
}

// ── Codex polls ───────────────────────────────────────────────────────────
const _POLL_SEX_VALID = new Set(['femme', 'homme', 'autre', 'nr']);
const _POLL_AGE_VALID = new Set(['18-24', '25-34', '35-44', '45-54', '55+']);

function _pollStats(rows) {
  const t = rows.length;
  if (!t) return null;
  const faOui  = rows.filter(r => r.fantasme === 1).length;
  const prOui  = rows.filter(r => r.pratique === 1).length;
  const prRows = rows.filter(r => r.pratique === 1);
  const rcOui  = prRows.filter(r => r.pratique_recoit === 1).length;
  const dnOui  = prRows.filter(r => r.pratique_donne  === 1).length;
  const pct    = (n, d) => d >= 1 ? Math.round(n / d * 100) : null;
  return {
    total:        t,
    pct_fantasme: pct(faOui, t),
    pct_pratique: pct(prOui, t),
    pratique_n:   prRows.length,
    pct_recoit:   prRows.length >= 3 ? pct(rcOui, prRows.length) : null,
    pct_donne:    prRows.length >= 3 ? pct(dnOui, prRows.length) : null,
  };
}

function getCodexPollAggregate(pageId) {
  const rows = db.prepare(
    "SELECT sex, fantasme, pratique, pratique_recoit, pratique_donne, is_anonymous FROM codex_polls WHERE page_id = ?"
  ).all(pageId);
  const n       = rows.length;
  const femmes  = rows.filter(r => r.sex === 'femme');
  const hommes  = rows.filter(r => r.sex === 'homme');
  return {
    total:      n,
    hasEnough:  n >= 5,
    global:     n >= 5 ? _pollStats(rows) : null,
    femmes:     femmes.length >= 5 ? _pollStats(femmes) : null,
    hommes:     hommes.length >= 5 ? _pollStats(hommes) : null,
    anon_count: rows.filter(r => r.is_anonymous).length,
    reg_count:  rows.filter(r => !r.is_anonymous).length,
  };
}

function getCodexPollUserVote(pageId, userId) {
  return db.prepare("SELECT * FROM codex_polls WHERE page_id = ? AND user_id = ?").get(pageId, userId) || null;
}

function getCodexPollAnonVote(pageId, { ipHash, browserToken }) {
  if (ipHash) {
    const r = db.prepare("SELECT id FROM codex_polls WHERE page_id = ? AND ip_hash = ?").get(pageId, ipHash);
    if (r) return r;
  }
  if (browserToken) {
    return db.prepare("SELECT id FROM codex_polls WHERE page_id = ? AND browser_token = ?").get(pageId, browserToken) || null;
  }
  return null;
}

function saveCodexPoll(pageId, { userId, sex, ageRange, fantasme, pratique, pratiqueRecoit, pratiqueDonne, ipHash, browserToken, isAnonymous }) {
  const now    = new Date().toISOString();
  const toInt  = v => (v === 1 || v === '1') ? 1 : (v === 0 || v === '0') ? 0 : null;
  const cleanS = _POLL_SEX_VALID.has(sex) ? sex : 'nr';
  const cleanA = _POLL_AGE_VALID.has(ageRange) ? ageRange : '';
  const fa = toInt(fantasme), pr = toInt(pratique);
  const rc = pr === 1 ? toInt(pratiqueRecoit) : null;
  const dn = pr === 1 ? toInt(pratiqueDonne)  : null;

  if (userId) {
    const existing = db.prepare("SELECT id FROM codex_polls WHERE page_id = ? AND user_id = ?").get(pageId, userId);
    if (existing) {
      db.prepare("UPDATE codex_polls SET sex=?,fantasme=?,pratique=?,pratique_recoit=?,pratique_donne=?,updated_at=? WHERE id=?")
        .run(cleanS, fa, pr, rc, dn, now, existing.id);
      return 'updated';
    }
  }
  db.prepare(`INSERT INTO codex_polls
    (page_id,user_id,sex,age_range,fantasme,pratique,pratique_recoit,pratique_donne,ip_hash,browser_token,is_anonymous,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(pageId, userId || null, cleanS, cleanA, fa, pr, rc, dn, ipHash || '', browserToken || '', isAnonymous ? 1 : 0, now, now);
  return 'created';
}

function getPublicProfile(userId) {
  const row = db.prepare("SELECT * FROM public_profiles WHERE user_id = ?").get(userId);
  if (!row) return { showSexe: false, showWikiFavorites: false, showArchetype: false, showStreak: true, showCoffre: true, showWikiStatus: false, showTopRatings: false, showOrientation: false, featuredImageIds: [] };
  return {
    showSexe: !!row.show_sexe,
    showWikiFavorites: !!row.show_wiki_favorites,
    showArchetype: !!row.show_archetype,
    showStreak: row.show_streak !== undefined ? !!row.show_streak : true,
    showCoffre: row.show_coffre !== undefined ? !!row.show_coffre : true,
    showWikiStatus: !!row.show_wiki_status,
    showTopRatings: !!row.show_top_ratings,
    showOrientation: !!row.show_orientation,
    featuredImageIds: (() => { try { return JSON.parse(row.featured_image_ids || '[]'); } catch (_) { return []; } })(),
  };
}

function getTopRatedWikiItems(userId) {
  const rows = db.prepare(
    "SELECT item_id, rating FROM content_reactions WHERE user_id = ? AND item_type = 'wiki' AND rating >= 4 ORDER BY rating DESC, item_id DESC"
  ).all(userId);
  const pages = [];
  for (const row of rows) {
    const page = getWikiPage(row.item_id);
    if (page && !page.hidden) pages.push(Object.assign({}, page, { userRating: row.rating }));
    if (pages.length >= 24) break;
  }
  return pages;
}

// Retourne les item_id wiki triés par nombre de flames communautaires DESC.
// Utilisé pour le strip "Coups de cœur" de wiki-index.
function getTopCommunityFlamed(limit) {
  return db.prepare(
    `SELECT item_id, COUNT(*) AS flame_count
     FROM content_reactions
     WHERE item_type = 'wiki' AND flame = 1
     GROUP BY item_id
     ORDER BY flame_count DESC, item_id DESC
     LIMIT ?`
  ).all(limit || 50);
}

function setPublicProfile(userId, { showSexe, showWikiFavorites, showArchetype, showStreak, showCoffre, showWikiStatus, showTopRatings, showOrientation, featuredImageIds }) {
  const ids = Array.isArray(featuredImageIds) ? featuredImageIds.slice(0, 3) : [];
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO public_profiles (user_id, show_sexe, show_wiki_favorites, show_archetype, show_streak, show_coffre, show_wiki_status, show_top_ratings, show_orientation, featured_image_ids, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      show_sexe = excluded.show_sexe,
      show_wiki_favorites = excluded.show_wiki_favorites,
      show_archetype = excluded.show_archetype,
      show_streak = excluded.show_streak,
      show_coffre = excluded.show_coffre,
      show_wiki_status = excluded.show_wiki_status,
      show_top_ratings = excluded.show_top_ratings,
      show_orientation = excluded.show_orientation,
      featured_image_ids = excluded.featured_image_ids,
      updated_at = excluded.updated_at`
  ).run(userId, showSexe ? 1 : 0, showWikiFavorites ? 1 : 0, showArchetype ? 1 : 0, showStreak ? 1 : 0, showCoffre ? 1 : 0, showWikiStatus ? 1 : 0, showTopRatings ? 1 : 0, showOrientation ? 1 : 0, JSON.stringify(ids), now);
}

function getDiscoverMembers(currentUserId, { sexe, orientation, ami, page, perPage } = {}) {
  const limit = perPage || 20;
  const offset = ((page || 1) - 1) * limit;

  let where = `u.profile_public = 1 AND u.account_status != 'suspendu' AND u.is_test != 1 AND u.id != ?`;
  const params = [currentUserId];

  if (sexe) {
    where += ` AND u.sexe = ? AND COALESCE(pp.show_sexe, 0) = 1`;
    params.push(sexe);
  }
  if (orientation) {
    where += ` AND u.orientation = ? AND COALESCE(pp.show_orientation, 0) = 1`;
    params.push(orientation);
  }

  let friendJoin = `LEFT JOIN friendships f ON f.status = 'accepted' AND ((f.user1_id = ? AND f.user2_id = u.id) OR (f.user2_id = ? AND f.user1_id = u.id))`;
  const friendParams = [currentUserId, currentUserId];

  if (ami === 'oui') {
    where += ` AND f.id IS NOT NULL`;
  } else if (ami === 'non') {
    where += ` AND f.id IS NULL`;
  }

  const base = `FROM users u LEFT JOIN public_profiles pp ON pp.user_id = u.id ${friendJoin} WHERE ${where}`;
  const allParams = [...params.slice(0, 1), ...friendParams, ...params.slice(1)];

  const total = db.prepare(`SELECT COUNT(*) AS n ${base}`).get(...allParams).n;
  const rows = db.prepare(
    `SELECT u.id, u.display_name, u.friend_code, u.profile_color, u.profile_image_id, u.profile_image_crop,
            u.sexe, u.orientation, u.last_active_at, u.active_theme, u.is_admin,
            u.profile_banner_ref_id,
            COALESCE(pp.show_sexe, 0) AS show_sexe,
            COALESCE(pp.show_orientation, 0) AS show_orientation,
            COALESCE(pp.show_archetype, 0) AS show_archetype,
            COALESCE(pp.featured_image_ids, '[]') AS featured_image_ids
     ${base}
     ORDER BY u.last_active_at IS NULL ASC, u.last_active_at DESC
     LIMIT ? OFFSET ?`
  ).all(...allParams, limit, offset);

  return { members: rows, total };
}

// ── Leaderboard mensuel ────────────────────────────────────────────────────
try { db.prepare(`CREATE TABLE IF NOT EXISTS monthly_leaderboard_rewards (
  year_month TEXT PRIMARY KEY,
  granted_at TEXT NOT NULL
)`).run(); } catch (_) {}

function getMonthlyLeaderboard(yearMonth) {
  const ym = yearMonth || new Date().toISOString().slice(0, 7);
  const result = {};
  for (const sexe of ['femme', 'homme', 'autre']) {
    result[sexe] = db.prepare(`
      SELECT u.id, u.display_name, u.sexe, u.profile_color,
             u.profile_image_id, u.profile_image_crop, u.active_theme,
        COALESCE((SELECT COUNT(*) FROM content_reactions
          WHERE user_id = u.id AND substr(updated_at,1,7) = ?
            AND (rating > 0 OR flame > 0 OR interested > 0 OR practiced > 0 OR read_later > 0)), 0) +
        COALESCE((SELECT COUNT(*) FROM profile_likes
          WHERE user_id = u.id AND substr(created_at,1,7) = ?), 0) +
        COALESCE((SELECT COUNT(*) FROM wordle_user_game
          WHERE user_id = u.id AND game_ended = 1 AND substr(date,1,7) = ?), 0) +
        COALESCE((SELECT COUNT(*) FROM bd_page_reactions
          WHERE user_id = u.id AND substr(updated_at,1,7) = ?
            AND (rating > 0 OR flame > 0)), 0) AS score
      FROM users u
      WHERE u.profile_public = 1 AND u.account_status != 'suspendu'
        AND u.is_test != 1 AND u.sexe = ?
      ORDER BY score DESC
      LIMIT 3
    `).all(ym, ym, ym, ym, sexe).filter(r => r.score > 0);
  }
  return result;
}

function checkAndGrantMonthlyLeaderboardRewards() {
  const now = new Date();
  const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const ym = prevMonth.getFullYear() + '-' + String(prevMonth.getMonth() + 1).padStart(2, '0');
  if (db.prepare("SELECT year_month FROM monthly_leaderboard_rewards WHERE year_month = ?").get(ym)) return;
  const leaderboard = getMonthlyLeaderboard(ym);
  const rewards = [10, 5, 3];
  for (const sexe of ['femme', 'homme', 'autre']) {
    (leaderboard[sexe] || []).forEach((user, i) => {
      if (rewards[i]) grantLootbox(user.id, rewards[i], 'standard');
    });
  }
  db.prepare("INSERT OR IGNORE INTO monthly_leaderboard_rewards (year_month, granted_at) VALUES (?, ?)").run(ym, now.toISOString());
}

function getUserWikiStatus(userId, wikiId) {
  if (!userId) return null;
  const row = db.prepare('SELECT status FROM user_wiki_status WHERE user_id = ? AND wiki_id = ?').get(userId, wikiId);
  return row ? row.status : null;
}

function setUserWikiStatus(userId, wikiId, status) {
  if (!status) {
    db.prepare('DELETE FROM user_wiki_status WHERE user_id = ? AND wiki_id = ?').run(userId, wikiId);
    return;
  }
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO user_wiki_status (user_id, wiki_id, status, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, wiki_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`
  ).run(userId, wikiId, status, now);
}

function getUserWikiStatusList(userId) {
  if (!userId) return [];
  return db.prepare(`SELECT s.wiki_id, s.status, w.title, w.slug, w.category, w.image_paths
    FROM user_wiki_status s
    JOIN wiki_pages w ON w.id = s.wiki_id
    WHERE s.user_id = ? AND w.category IN ('objets','tenues')
    ORDER BY s.status, w.title`
  ).all(userId).map(function(r) {
    var paths = [];
    try { paths = JSON.parse(r.image_paths || '[]'); } catch (_) {}
    return { wikiId: r.wiki_id, status: r.status, title: r.title, slug: r.slug || String(r.wiki_id), category: r.category, thumb: paths[0] || null };
  });
}

// ── Changelogs ─────────────────────────────────────────────────────────────────
const CL_VALID_TAGS = ['securite','fonctionnalite','structure','nouveaute'];
function parseTags(raw) {
  try { const t = JSON.parse(raw || '[]'); return Array.isArray(t) ? t.filter(x => CL_VALID_TAGS.includes(x)) : []; } catch { return []; }
}
function normalizeTags(input) {
  const arr = Array.isArray(input) ? input : (input ? [input] : []);
  return JSON.stringify(arr.filter(x => CL_VALID_TAGS.includes(x)));
}
function listChangelogs() {
  return db.prepare('SELECT * FROM changelogs ORDER BY published_at DESC').all()
    .map(r => ({ ...r, tags: parseTags(r.tags) }));
}
function getChangelog(id) {
  const r = db.prepare('SELECT * FROM changelogs WHERE id = ?').get(id) || null;
  return r ? { ...r, tags: parseTags(r.tags) } : null;
}
function createChangelog({ title, body, published_at, importance, tags }) {
  const r = db.prepare('INSERT INTO changelogs (title, body, published_at, importance, tags) VALUES (?, ?, ?, ?, ?)')
    .run(title || '', body || '', published_at || new Date().toISOString().slice(0, 10), Number(importance) || 0, normalizeTags(tags));
  return r.lastInsertRowid;
}
function updateChangelog(id, { title, body, published_at, importance, tags }) {
  db.prepare('UPDATE changelogs SET title = ?, body = ?, published_at = ?, importance = ?, tags = ? WHERE id = ?')
    .run(title || '', body || '', published_at || new Date().toISOString().slice(0, 10), Number(importance) || 0, normalizeTags(tags), id);
}
function deleteChangelog(id) {
  db.prepare('DELETE FROM changelogs WHERE id = ?').run(id);
}

// ── Roadmap ────────────────────────────────────────────────────────────────
function listRoadmap() {
  const rows = db.prepare(`
    SELECT r.*, COALESCE(v.cnt, 0) as vote_count
    FROM roadmap r
    LEFT JOIN (SELECT roadmap_id, COUNT(*) as cnt FROM roadmap_votes GROUP BY roadmap_id) v
      ON v.roadmap_id = r.id
    ORDER BY r.importance DESC, vote_count DESC, r.created_at DESC
  `).all();
  return rows.map(r => ({ ...r, tags: JSON.parse(r.tags || '[]') }));
}
function listRoadmapAdmin() {
  const rows = db.prepare(`
    SELECT r.*, COALESCE(v.cnt, 0) as vote_count
    FROM roadmap r
    LEFT JOIN (SELECT roadmap_id, COUNT(*) as cnt FROM roadmap_votes GROUP BY roadmap_id) v
      ON v.roadmap_id = r.id
    ORDER BY r.importance DESC, r.created_at DESC
  `).all();
  return rows.map(r => ({ ...r, tags: JSON.parse(r.tags || '[]') }));
}
function createRoadmapItem({ title, body, importance, tags }) {
  return db.prepare('INSERT INTO roadmap (title, body, importance, tags) VALUES (?,?,?,?)')
    .run(title || '', body || '', Number(importance) || 0, normalizeTags(tags)).lastInsertRowid;
}
function updateRoadmapItem(id, { title, body, importance, tags }) {
  db.prepare('UPDATE roadmap SET title=?, body=?, importance=?, tags=? WHERE id=?')
    .run(title || '', body || '', Number(importance) || 0, normalizeTags(tags), id);
}
function deleteRoadmapItem(id) {
  db.prepare('DELETE FROM roadmap WHERE id=?').run(id);
  db.prepare('DELETE FROM roadmap_votes WHERE roadmap_id=?').run(id);
}
function toggleRoadmapVote(userId, roadmapId) {
  const existing = db.prepare('SELECT 1 FROM roadmap_votes WHERE user_id=? AND roadmap_id=?').get(userId, roadmapId);
  if (existing) {
    db.prepare('DELETE FROM roadmap_votes WHERE user_id=? AND roadmap_id=?').run(userId, roadmapId);
  } else {
    db.prepare('INSERT OR IGNORE INTO roadmap_votes (user_id, roadmap_id) VALUES (?,?)').run(userId, roadmapId);
  }
  const count = db.prepare('SELECT COUNT(*) as c FROM roadmap_votes WHERE roadmap_id=?').get(roadmapId).c;
  return { voted: !existing, count };
}
function getUserRoadmapVotes(userId) {
  if (!userId) return new Set();
  const rows = db.prepare('SELECT roadmap_id FROM roadmap_votes WHERE user_id=?').all(userId);
  return new Set(rows.map(r => r.roadmap_id));
}

// ── Admin audit log ───────────────────────────────────────────────────────────
db.exec(`CREATE TABLE IF NOT EXISTS admin_audit (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id     INTEGER NOT NULL,
  admin_name   TEXT NOT NULL DEFAULT '',
  action       TEXT NOT NULL DEFAULT '',
  entity_type  TEXT NOT NULL DEFAULT '',
  entity_id    INTEGER,
  entity_label TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
)`);

function logAdminAudit(adminId, adminName, action, entityType, entityId, entityLabel) {
  try {
    db.prepare('INSERT INTO admin_audit (admin_id,admin_name,action,entity_type,entity_id,entity_label) VALUES (?,?,?,?,?,?)')
      .run(adminId||0, adminName||'', action||'', entityType||'', entityId||null, entityLabel||'');
  } catch(_) {}
}
function listAdminAudit(limit) {
  return db.prepare('SELECT * FROM admin_audit ORDER BY created_at DESC LIMIT ?').all(limit||300);
}

// ── Invite token (un par utilisateur, créé à la demande) ─────────────────────
function getOrCreateInviteToken(userId) {
  const row = db.prepare('SELECT token FROM invite_tokens WHERE user_id = ?').get(userId);
  if (row) return row.token;
  const token = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT OR IGNORE INTO invite_tokens (user_id, token) VALUES (?, ?)').run(userId, token);
  // Relit en cas de race condition (IGNORE ne retourne pas le row existant)
  return db.prepare('SELECT token FROM invite_tokens WHERE user_id = ?').get(userId).token;
}

function getInviteByToken(token) {
  if (!token) return null;
  const row = db.prepare('SELECT it.user_id, it.token FROM invite_tokens it WHERE it.token = ?').get(token);
  if (!row) return null;
  return { userId: row.user_id, token: row.token };
}

function createInviteUse(inviterId, inviteeId, country, status) {
  db.prepare('INSERT OR IGNORE INTO invite_uses (inviter_id, invitee_id, country, status) VALUES (?, ?, ?, ?)')
    .run(inviterId, inviteeId, country || '', status || 'pending');
}

function listPendingInvites(inviterId) {
  return db.prepare(`
    SELECT iu.id, iu.invitee_id, iu.country, iu.created_at,
           u.display_name, u.username
    FROM invite_uses iu
    JOIN users u ON u.id = iu.invitee_id
    WHERE iu.inviter_id = ? AND iu.status = 'pending'
    ORDER BY iu.created_at DESC
  `).all(inviterId);
}

function countPendingInvites(inviterId) {
  if (!inviterId) return 0;
  const r = db.prepare("SELECT COUNT(*) as n FROM invite_uses WHERE inviter_id = ? AND status = 'pending'").get(inviterId);
  return r ? r.n : 0;
}

function setInviteUseStatus(inviteUseId, status) {
  db.prepare('UPDATE invite_uses SET status = ? WHERE id = ?').run(status, inviteUseId);
}

function getUserInviteStats(userId) {
  const r = db.prepare('SELECT COUNT(*) as n FROM invite_uses WHERE inviter_id = ?').get(userId);
  return { total: r ? r.n : 0 };
}

function listAllInviteUses(inviterId) {
  return db.prepare(`
    SELECT iu.id, iu.invitee_id, iu.country, iu.status, iu.created_at,
           u.display_name, u.username
    FROM invite_uses iu
    JOIN users u ON u.id = iu.invitee_id
    WHERE iu.inviter_id = ?
    ORDER BY iu.created_at DESC
  `).all(inviterId);
}

function toggleProfileLike(userId, targetId) {
  if (userId === targetId) return false; // Anti-triche : pas d'auto-cœur
  const existing = db.prepare('SELECT 1 FROM profile_likes WHERE user_id=? AND target_id=?').get(userId, targetId);
  if (existing) {
    db.prepare('DELETE FROM profile_likes WHERE user_id=? AND target_id=?').run(userId, targetId);
    return false;
  }
  db.prepare("INSERT INTO profile_likes (user_id, target_id, created_at) VALUES (?,?,?)").run(userId, targetId, new Date().toISOString());
  // Paliers de cœurs reçus pour la cible
  const total = countProfileLikes(targetId);
  checkAndGrantHeartsMilestones(targetId, total);
  return true;
}

/** Accorde des lootboxes aux paliers de cœurs reçus sur profil. */
function checkAndGrantHeartsMilestones(userId, total) {
  let granted = 0;
  for (const m of HEARTS_MILESTONES) {
    if (total < m.threshold) continue;
    const actionType = 'hearts_milestone_' + m.threshold;
    const existing = _stmtActionGranted.get(userId, actionType);
    if (!existing || existing.granted < 1) {
      grantLootbox(userId, m.count, m.type);
      _stmtActionUpsert.run(userId, actionType, 1);
      granted += m.count;
    }
  }
  return granted;
}

function countProfileLikes(targetId) {
  return db.prepare('SELECT COUNT(*) as n FROM profile_likes WHERE target_id=?').get(targetId).n;
}

function hasProfileLike(userId, targetId) {
  if (!userId) return false;
  return !!db.prepare('SELECT 1 FROM profile_likes WHERE user_id=? AND target_id=?').get(userId, targetId);
}

function getUserCoffreStats(userId) {
  const images = db.prepare("SELECT COUNT(*) as n FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_image'").get(userId).n;
  const charms = db.prepare("SELECT COUNT(*) as n FROM user_unlocks WHERE user_id = ? AND item_type = 'charm'").get(userId).n;
  const themes = db.prepare('SELECT COUNT(*) as n FROM user_themes WHERE user_id = ?').get(userId).n;
  return { images, charms, themes };
}

function getUserStreak(userId) {
  const rows = db.prepare(
    'SELECT DISTINCT date(created_at) as day FROM activity_pings WHERE user_id = ? ORDER BY day DESC LIMIT 365'
  ).all(userId);
  if (!rows.length) return 0;
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  if (rows[0].day !== today && rows[0].day !== yesterday) return 0;
  let streak = 1;
  for (let i = 1; i < rows.length; i++) {
    const a = new Date(rows[i - 1].day);
    const b = new Date(rows[i].day);
    if ((a - b) / 86400000 === 1) streak++;
    else break;
  }
  return streak;
}

// ── Système d'amis ──────────────────────────────────────────────────────────

function assignFriendCode(userId) {
  for (let i = 0; i < 50; i++) {
    const c = Math.floor(Math.random() * 9000) + 1000;
    if (!db.prepare("SELECT id FROM users WHERE friend_code = ?").get(c)) {
      db.prepare("UPDATE users SET friend_code = ? WHERE id = ?").run(c, userId);
      return c;
    }
  }
  const fallback = 10000 + userId;
  db.prepare("UPDATE users SET friend_code = ? WHERE id = ?").run(fallback, userId);
  return fallback;
}

function findUserByFriendCode(input) {
  const idx = input.lastIndexOf('#');
  if (idx < 1) return null;
  const name = input.slice(0, idx).trim();
  const code = parseInt(input.slice(idx + 1), 10);
  if (!name || isNaN(code)) return null;
  const row = db.prepare(
    "SELECT * FROM users WHERE (display_name = ? COLLATE NOCASE OR username = ? COLLATE NOCASE) AND friend_code = ?"
  ).get(name, name, code);
  return rowToUser(row);
}

function _normalizedFriendPair(a, b) {
  return { u1: Math.min(a, b), u2: Math.max(a, b) };
}

function autoFriend(userId1, userId2) {
  if (!userId1 || !userId2 || userId1 === userId2) return;
  const { u1, u2 } = _normalizedFriendPair(userId1, userId2);
  db.prepare(`
    INSERT INTO friendships (user1_id, user2_id, requester_id, status)
    VALUES (?, ?, ?, 'accepted')
    ON CONFLICT(user1_id, user2_id) DO UPDATE SET status = 'accepted'
  `).run(u1, u2, userId1);
}

function sendFriendRequest(fromId, toId) {
  if (!fromId || !toId || fromId === toId) return { error: 'invalid' };
  const { u1, u2 } = _normalizedFriendPair(fromId, toId);
  const existing = db.prepare("SELECT * FROM friendships WHERE user1_id = ? AND user2_id = ?").get(u1, u2);
  if (existing) {
    if (existing.status === 'accepted') return { error: 'already_friends' };
    if (existing.requester_id === fromId) return { error: 'already_sent' };
    // Cross-request: auto-accept
    db.prepare("UPDATE friendships SET status = 'accepted' WHERE user1_id = ? AND user2_id = ?").run(u1, u2);
    return { ok: true, autoAccepted: true };
  }
  db.prepare("INSERT INTO friendships (user1_id, user2_id, requester_id) VALUES (?, ?, ?)").run(u1, u2, fromId);
  return { ok: true };
}

function acceptFriendRequest(fromId, toId) {
  // fromId = the person accepting (receiver), toId = requester
  const { u1, u2 } = _normalizedFriendPair(fromId, toId);
  const row = db.prepare("SELECT * FROM friendships WHERE user1_id = ? AND user2_id = ?").get(u1, u2);
  if (!row || row.status !== 'pending' || row.requester_id !== toId) return false;
  db.prepare("UPDATE friendships SET status = 'accepted' WHERE user1_id = ? AND user2_id = ?").run(u1, u2);
  return true;
}

function rejectFriendRequest(fromId, toId) {
  const { u1, u2 } = _normalizedFriendPair(fromId, toId);
  db.prepare("DELETE FROM friendships WHERE user1_id = ? AND user2_id = ? AND status = 'pending'").run(u1, u2);
}

function removeFriend(userId, otherId) {
  const { u1, u2 } = _normalizedFriendPair(userId, otherId);
  db.prepare("DELETE FROM friendships WHERE user1_id = ? AND user2_id = ?").run(u1, u2);
}

function getFriends(userId) {
  return db.prepare(`
    SELECT u.id, u.display_name, u.username, u.profile_color, u.friend_code,
           u.profile_image_id, u.profile_image_crop, u.last_active_at, u.last_login_at
    FROM friendships f
    JOIN users u ON u.id = CASE WHEN f.user1_id = ? THEN f.user2_id ELSE f.user1_id END
    WHERE (f.user1_id = ? OR f.user2_id = ?) AND f.status = 'accepted'
    ORDER BY u.last_active_at IS NULL ASC, u.last_active_at DESC, u.display_name COLLATE NOCASE ASC
  `).all(userId, userId, userId);
}

function getPendingReceivedRequests(userId) {
  return db.prepare(`
    SELECT u.id, u.display_name, u.username, u.profile_color, u.friend_code,
           f.created_at
    FROM friendships f
    JOIN users u ON u.id = CASE WHEN f.user1_id = ? THEN f.user2_id ELSE f.user1_id END
    WHERE (f.user1_id = ? OR f.user2_id = ?) AND f.status = 'pending' AND f.requester_id != ?
    ORDER BY f.created_at DESC
  `).all(userId, userId, userId, userId);
}

function getSentPendingRequests(userId) {
  return db.prepare(`
    SELECT u.id, u.display_name, u.username, u.profile_color, u.friend_code,
           f.created_at
    FROM friendships f
    JOIN users u ON u.id = CASE WHEN f.user1_id = ? THEN f.user2_id ELSE f.user1_id END
    WHERE (f.user1_id = ? OR f.user2_id = ?) AND f.status = 'pending' AND f.requester_id = ?
    ORDER BY f.created_at DESC
  `).all(userId, userId, userId, userId);
}

function getPendingFriendRequestsCount(userId) {
  const r = db.prepare(
    "SELECT COUNT(*) as n FROM friendships WHERE (user1_id = ? OR user2_id = ?) AND status = 'pending' AND requester_id != ?"
  ).get(userId, userId, userId);
  return r ? r.n : 0;
}

function getFriendshipBetween(userId1, userId2) {
  const { u1, u2 } = _normalizedFriendPair(userId1, userId2);
  return db.prepare("SELECT * FROM friendships WHERE user1_id = ? AND user2_id = ?").get(u1, u2) || null;
}

// ── Messagerie : fonctions DB ─────────────────────────────────────────────
// (le volet "clés crypto" / E2E jamais branché côté client a été retiré ;
// la table user_keys reste en base, inoffensive et inutilisée, plutôt que
// de toucher au schéma)

function _convPair(a, b) { return a < b ? [a, b] : [b, a]; }

function getOrCreateConversation(uid1, uid2) {
  const [p1, p2] = _convPair(uid1, uid2);
  const existing = db.prepare('SELECT * FROM conversations WHERE p1_id=? AND p2_id=?').get(p1, p2);
  if (existing) return existing;
  const r = db.prepare('INSERT INTO conversations (p1_id, p2_id) VALUES (?,?)').run(p1, p2);
  return db.prepare('SELECT * FROM conversations WHERE id=?').get(r.lastInsertRowid);
}
function getConversation(id) {
  return db.prepare('SELECT * FROM conversations WHERE id=?').get(id);
}
function getConversations(userId) {
  return db.prepare(`
    SELECT c.*,
      u1.display_name AS p1_name, u1.profile_color AS p1_color, u1.is_admin AS p1_is_admin,
      u1.profile_image_id AS p1_image_id, u1.profile_image_crop AS p1_image_crop,
      u1.last_active_at AS p1_last_active,
      u2.display_name AS p2_name, u2.profile_color AS p2_color, u2.is_admin AS p2_is_admin,
      u2.profile_image_id AS p2_image_id, u2.profile_image_crop AS p2_image_crop,
      u2.last_active_at AS p2_last_active,
      (SELECT COUNT(*) FROM messages m
       WHERE m.conv_id = c.id AND m.sender_id != ? AND m.read_at IS NULL
         AND (c.p1_id = ? AND m.del_p1 = 0 OR c.p2_id = ? AND m.del_p2 = 0)) AS unread,
      CASE WHEN c.p1_id = ? THEN c.pinned_p1 ELSE c.pinned_p2 END AS pinned,
      CASE WHEN c.p1_id = ? THEN c.muted_p1 ELSE c.muted_p2 END AS muted,
      CASE WHEN c.p1_id = ? THEN c.unread_override_p1 ELSE c.unread_override_p2 END AS unreadOverride,
      CASE WHEN c.p1_id = ? THEN c.fav_p1 ELSE c.fav_p2 END AS fav
    FROM conversations c
    JOIN users u1 ON u1.id = c.p1_id
    JOIN users u2 ON u2.id = c.p2_id
    WHERE c.p1_id = ? OR c.p2_id = ?
    ORDER BY fav DESC, pinned DESC, c.last_message_at DESC
  `).all(userId, userId, userId, userId, userId, userId, userId, userId, userId)
    .map((c) => ({ ...c, unread: c.unread > 0 ? c.unread : (c.unreadOverride ? 1 : 0) }));
}

// Whitelist des noms de colonnes utilisés dans des requêtes avec interpolation
// de chaîne. Les valeurs viennent toujours d'une comparaison avec des données
// en base (jamais d'une entrée utilisateur directe), donc non exploitables —
// mais cette garde empêche toute régression future.
const _SAFE_CONV_COLS = new Set([
  'pinned_p1','pinned_p2','fav_p1','fav_p2','muted_p1','muted_p2',
  'unread_override_p1','unread_override_p2','del_p1','del_p2','hidden_p1','hidden_p2',
]);
function _assertConvCol(col) {
  if (!_SAFE_CONV_COLS.has(col)) throw new Error('unsafe col: ' + col);
  return col;
}

// Épingle/désépingle une discussion pour un profil (l'autre n'est pas affecté).
function setConversationPinned(convId, userId, pinned) {
  const conv = getConversation(convId);
  if (!conv) return false;
  const col = _assertConvCol(conv.p1_id === userId ? 'pinned_p1' : 'pinned_p2');
  db.prepare(`UPDATE conversations SET ${col} = ? WHERE id = ?`).run(pinned ? 1 : 0, convId);
  return true;
}

// Ajoute/retire un favori (max 3 par utilisateur).
function toggleConversationFav(convId, userId) {
  const conv = getConversation(convId);
  if (!conv) return { ok: false, error: 'conv_not_found' };
  const col = _assertConvCol(conv.p1_id === userId ? 'fav_p1' : 'fav_p2');
  const current = conv[col] || 0;
  if (!current) {
    // Vérifier la limite avant d'ajouter
    const count = db.prepare(
      `SELECT COUNT(*) AS n FROM conversations WHERE (p1_id = ? AND fav_p1 = 1) OR (p2_id = ? AND fav_p2 = 1)`
    ).get(userId, userId).n;
    if (count >= 3) return { ok: false, error: 'max_reached' };
  }
  db.prepare(`UPDATE conversations SET ${col} = ? WHERE id = ?`).run(current ? 0 : 1, convId);
  return { ok: true, fav: !current };
}

// Met en sourdine/réactive une discussion pour un profil (voir aussi
// getUnreadCount, qui exclut les discussions en sourdine du badge global).
function setConversationMuted(convId, userId, muted) {
  const conv = getConversation(convId);
  if (!conv) return false;
  const col = _assertConvCol(conv.p1_id === userId ? 'muted_p1' : 'muted_p2');
  db.prepare(`UPDATE conversations SET ${col} = ? WHERE id = ?`).run(muted ? 1 : 0, convId);
  return true;
}

// Marque une discussion comme non lue pour un profil, même si tous les
// messages ont déjà été lus — purement un pense-bête, effacé automatiquement
// dès que ce profil rouvre la discussion (voir markRead).
function markConversationUnread(convId, userId) {
  const conv = getConversation(convId);
  if (!conv) return false;
  const col = _assertConvCol(conv.p1_id === userId ? 'unread_override_p1' : 'unread_override_p2');
  db.prepare(`UPDATE conversations SET ${col} = 1 WHERE id = ?`).run(convId);
  return true;
}

// SQLite datetime('now') renvoie "YYYY-MM-DD HH:MM:SS" (UTC, sans indicateur
// de fuseau) — new Date(...) interprète ce format comme une heure LOCALE,
// contrairement à new Date().toISOString() (utilisé côté client pour l'envoi
// optimiste d'un message) qui est sans ambiguïté. Sans ce correctif, comparer
// un created_at venu de la base à un timestamp fraîchement créé côté client
// fausse l'écart calculé — cause du séparateur d'heure qui réapparaissait à
// tort juste après l'envoi d'un message (voir messages.ejs).
function toIsoUtc(sqliteDt) {
  return sqliteDt ? sqliteDt.replace(' ', 'T') + 'Z' : sqliteDt;
}

function insertMessage(convId, senderId, payload, contentRef) {
  // Nettoyage des messages > 3 mois sur cette conversation
  db.prepare(`DELETE FROM messages WHERE conv_id = ?
              AND created_at < datetime('now', '-3 months')`).run(convId);
  const r = db.prepare(`INSERT INTO messages (conv_id, sender_id, payload, content_ref)
                        VALUES (?, ?, ?, ?)`).run(convId, senderId, payload, contentRef || null);
  db.prepare(`UPDATE conversations SET last_message_at = datetime('now') WHERE id = ?`).run(convId);
  return r.lastInsertRowid;
}

function getMessageById(id) {
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(id) || null;
}

function getMessagesAfter(convId, userId, afterId) {
  const conv = db.prepare('SELECT * FROM conversations WHERE id=?').get(convId);
  if (!conv) return [];
  const isP1 = conv.p1_id === userId;
  const delCol = isP1 ? 'del_p1' : 'del_p2';
  return db.prepare(`
    SELECT m.*, u.display_name AS sender_name, u.profile_color AS sender_color
    FROM messages m
    JOIN users u ON u.id = m.sender_id
    WHERE m.conv_id = ? AND m.id > ?
      AND m.${delCol} = 0
      AND m.created_at >= datetime('now', '-3 months')
    ORDER BY m.id ASC
    LIMIT 50
  `).all(convId, afterId).map((m) => ({ ...m, created_at: toIsoUtc(m.created_at) }));
}

function getMessages(convId, userId, limit, beforeId) {
  const conv = db.prepare('SELECT * FROM conversations WHERE id=?').get(convId);
  if (!conv) return [];
  const isP1 = conv.p1_id === userId;
  const delCol = isP1 ? 'del_p1' : 'del_p2';
  const params = beforeId ? [convId, beforeId] : [convId];
  const beforeClause = beforeId ? 'AND m.id < ?' : '';
  return db.prepare(`
    SELECT m.*, u.display_name AS sender_name, u.profile_color AS sender_color
    FROM messages m
    JOIN users u ON u.id = m.sender_id
    WHERE m.conv_id = ? ${beforeClause}
      AND m.${delCol} = 0
      AND m.created_at >= datetime('now', '-3 months')
    ORDER BY m.created_at DESC
    LIMIT ${Math.min(limit || 40, 100)}
  `).all(...params).map((m) => ({ ...m, created_at: toIsoUtc(m.created_at) }));
}

function getFirstUnreadId(convId, recipientId) {
  const row = db.prepare(
    `SELECT id FROM messages WHERE conv_id = ? AND sender_id != ? AND read_at IS NULL ORDER BY id ASC LIMIT 1`
  ).get(convId, recipientId);
  return row ? row.id : null;
}

function markRead(convId, recipientId) {
  const conv = db.prepare('SELECT * FROM conversations WHERE id=?').get(convId);
  if (!conv) return;
  db.prepare(`UPDATE messages SET read_at = datetime('now')
              WHERE conv_id = ? AND sender_id != ? AND read_at IS NULL`).run(convId, recipientId);
  const col = _assertConvCol(conv.p1_id === recipientId ? 'unread_override_p1' : 'unread_override_p2');
  db.prepare(`UPDATE conversations SET ${col} = 0 WHERE id = ?`).run(convId);
}

// Supprime une discussion côté d'un seul profil — l'autre garde son
// historique tant qu'il ne l'a pas aussi supprimée de son côté (même
// principe que removeSharedItem/hidden_p1-p2). Hard-delete réel uniquement
// une fois les deux del_p1/del_p2 à 1. Le texte du bouton ("définitif pour
// vous") promet déjà ce comportement par profil ; avant ce correctif, le
// DELETE était inconditionnel et effaçait aussi l'historique de l'autre.
function clearConversation(convId, userId) {
  const conv = db.prepare('SELECT * FROM conversations WHERE id=?').get(convId);
  if (!conv) return false;
  if (conv.p1_id !== userId && conv.p2_id !== userId) return false;
  const delCol = _assertConvCol(conv.p1_id === userId ? 'del_p1' : 'del_p2');
  db.prepare(`UPDATE messages SET ${delCol} = 1 WHERE conv_id = ?`).run(convId);
  db.prepare('DELETE FROM messages WHERE conv_id = ? AND del_p1 = 1 AND del_p2 = 1').run(convId);
  return true;
}

// Pose/retire/remplace la réaction emoji d'un message. Retourne
// {convId, partnerId} pour notifier l'autre participant, ou null si le
// message n'existe pas ou que userId n'est pas participant de sa conversation.
function setMessageReaction(msgId, userId, emoji) {
  const row = db.prepare(`
    SELECT m.id, m.conv_id, c.p1_id, c.p2_id
    FROM messages m JOIN conversations c ON c.id = m.conv_id
    WHERE m.id = ?
  `).get(msgId);
  if (!row || (row.p1_id !== userId && row.p2_id !== userId)) return null;
  db.prepare('UPDATE messages SET reaction = ? WHERE id = ?').run(emoji || null, msgId);
  return { convId: row.conv_id, partnerId: row.p1_id === userId ? row.p2_id : row.p1_id };
}

function getUnreadCount(userId) {
  const r = db.prepare(`
    SELECT COUNT(*) AS n FROM messages m
    JOIN conversations c ON c.id = m.conv_id
    WHERE m.sender_id != ?
      AND m.read_at IS NULL
      AND ((c.p1_id = ? AND m.del_p1 = 0) OR (c.p2_id = ? AND m.del_p2 = 0))
      AND m.created_at >= datetime('now', '-3 months')
      AND NOT ((c.p1_id = ? AND c.muted_p1 = 1) OR (c.p2_id = ? AND c.muted_p2 = 1))
  `).get(userId, userId, userId, userId, userId);
  return r ? r.n : 0;
}

// ── Récap mail (messages + coffre non vus depuis 24h) ───────────────────────
// Voir src/mailer.js#sendRecapEmails et le toggle dans /favoris/parametres.

function ensureRecapUnsubToken(userId) {
  const row = db.prepare('SELECT recap_unsub_token FROM users WHERE id = ?').get(userId);
  if (row && row.recap_unsub_token) return row.recap_unsub_token;
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('UPDATE users SET recap_unsub_token = ? WHERE id = ?').run(token, userId);
  return token;
}

function getUserByRecapUnsubToken(token) {
  if (!token) return null;
  const row = db.prepare('SELECT * FROM users WHERE recap_unsub_token = ?').get(token);
  return rowToUser(row);
}

function touchLastRecapSent(userId) {
  db.prepare("UPDATE users SET last_recap_sent_at = datetime('now') WHERE id = ?").run(userId);
}

// Renvoie les comptes à qui envoyer un récap : mail renseigné, option activée,
// pas déjà recapé dans les ~20 dernières heures (cadence ~quotidienne sans
// doublon si la tâche tourne plus souvent), et au moins un message non lu OU
// un coffre non ouvert vieux d'au moins 24h.
function findUsersNeedingRecap() {
  const rows = db.prepare(`
    SELECT u.id AS userId, u.email AS email, u.display_name AS displayName,
      (SELECT COUNT(*) FROM messages m JOIN conversations c ON c.id = m.conv_id
       WHERE m.sender_id != u.id AND m.read_at IS NULL
         AND ((c.p1_id = u.id AND m.del_p1 = 0) OR (c.p2_id = u.id AND m.del_p2 = 0))
         AND m.created_at >= datetime('now', '-3 months')
         AND NOT ((c.p1_id = u.id AND c.muted_p1 = 1) OR (c.p2_id = u.id AND c.muted_p2 = 1))
      ) AS unreadCount,
      (SELECT MIN(m.created_at) FROM messages m JOIN conversations c ON c.id = m.conv_id
       WHERE m.sender_id != u.id AND m.read_at IS NULL
         AND ((c.p1_id = u.id AND m.del_p1 = 0) OR (c.p2_id = u.id AND m.del_p2 = 0))
         AND m.created_at >= datetime('now', '-3 months')
         AND NOT ((c.p1_id = u.id AND c.muted_p1 = 1) OR (c.p2_id = u.id AND c.muted_p2 = 1))
      ) AS oldestUnreadAt,
      (SELECT COUNT(*) FROM user_lootboxes WHERE user_id = u.id AND opened = 0) AS giftCount,
      (SELECT MIN(created_at) FROM user_lootboxes WHERE user_id = u.id AND opened = 0) AS oldestGiftAt
    FROM users u
    WHERE u.notify_recap_email = 1
      AND u.email IS NOT NULL AND u.email != ''
      AND (u.last_recap_sent_at IS NULL OR u.last_recap_sent_at <= datetime('now', '-20 hours'))
  `).all();

  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const asMs = (sqliteDt) => sqliteDt ? Date.parse(toIsoUtc(sqliteDt)) : NaN;

  return rows
    .filter((r) => {
      const unreadOld = r.unreadCount > 0 && asMs(r.oldestUnreadAt) <= cutoff;
      const giftOld = r.giftCount > 0 && asMs(r.oldestGiftAt) <= cutoff;
      return unreadOld || giftOld;
    })
    .map((r) => ({ userId: r.userId, email: r.email, displayName: r.displayName, unreadCount: r.unreadCount, giftCount: r.giftCount }));
}

// Profils ayant une conversation où le DERNIER message vient d'un admin et
// date de plus d'1h, sans réponse depuis — voir sendAdminMessageAlerts()
// (src/adminMsgAlert.js). On regarde "dernier message = admin" plutôt que
// "non lu" : ouvrir le fil marque lu (markRead) sans forcément répondre, et
// la demande couvre les deux cas ("pas vu OU répondu"). Un seul mail par
// épisode : last_admin_msg_alert_sent_at >= le message concerné bloque le
// renvoi tant qu'aucun message plus récent n'apparaît.
function findUsersNeedingAdminMessageAlert() {
  const candidateUsers = db.prepare(`
    SELECT id AS userId, email, display_name AS displayName, last_admin_msg_alert_sent_at
    FROM users
    WHERE notify_recap_email = 1 AND email IS NOT NULL AND email != ''
  `).all();

  const cutoff = Date.now() - 60 * 60 * 1000;
  const asMs = (sqliteDt) => sqliteDt ? Date.parse(toIsoUtc(sqliteDt)) : NaN;
  const result = [];

  for (const u of candidateUsers) {
    const convs = db.prepare(
      "SELECT id, p1_id, p2_id, muted_p1, muted_p2 FROM conversations WHERE p1_id = ? OR p2_id = ?"
    ).all(u.userId, u.userId);

    let oldestStale = null;
    for (const c of convs) {
      const muted = (c.p1_id === u.userId && !!c.muted_p1) || (c.p2_id === u.userId && !!c.muted_p2);
      if (muted) continue;
      const lastMsg = db.prepare(
        `SELECT m.sender_id, m.created_at, sender.is_admin AS senderIsAdmin
         FROM messages m JOIN users sender ON sender.id = m.sender_id
         WHERE m.conv_id = ? ORDER BY m.id DESC LIMIT 1`
      ).get(c.id);
      if (!lastMsg || lastMsg.sender_id === u.userId || !lastMsg.senderIsAdmin) continue;
      const ms = asMs(lastMsg.created_at);
      if (isNaN(ms) || ms > cutoff) continue;
      if (oldestStale === null || ms < oldestStale) oldestStale = ms;
    }

    if (oldestStale === null) continue;
    const lastAlertMs = asMs(u.last_admin_msg_alert_sent_at);
    if (!isNaN(lastAlertMs) && lastAlertMs >= oldestStale) continue;
    result.push({ userId: u.userId, email: u.email, displayName: u.displayName });
  }

  return result;
}

function touchLastAdminMsgAlertSent(userId) {
  db.prepare("UPDATE users SET last_admin_msg_alert_sent_at = datetime('now') WHERE id = ?").run(userId);
}

const SHARED_ITEMS_LIMIT = 100;
function addSharedItem(convId, type, id, sharedBy) {
  const conv = db.prepare('SELECT p1_id FROM conversations WHERE id=?').get(convId);
  if (!conv) return null;
  // Vérifier si déjà présent et non supprimé par les deux
  const exists = db.prepare(`SELECT id FROM shared_items
    WHERE conv_id=? AND content_type=? AND content_id=?
      AND NOT (hidden_p1=1 AND hidden_p2=1)`).get(convId, type, id);
  if (exists) return exists.id;
  // Appliquer la limite FIFO
  const count = db.prepare('SELECT COUNT(*) AS n FROM shared_items WHERE conv_id=? AND NOT (hidden_p1=1 AND hidden_p2=1)').get(convId).n;
  if (count >= SHARED_ITEMS_LIMIT) {
    const oldest = db.prepare('SELECT id FROM shared_items WHERE conv_id=? AND NOT (hidden_p1=1 AND hidden_p2=1) ORDER BY created_at ASC LIMIT 1').get(convId);
    if (oldest) db.prepare('DELETE FROM shared_items WHERE id=?').run(oldest.id);
  }
  const r = db.prepare('INSERT INTO shared_items (conv_id, content_type, content_id, shared_by) VALUES (?,?,?,?)').run(convId, type, id, sharedBy);
  return r.lastInsertRowid;
}

function getSharedItems(convId, userId) {
  const conv = db.prepare('SELECT * FROM conversations WHERE id=?').get(convId);
  if (!conv) return [];
  if (conv.p1_id !== userId && conv.p2_id !== userId) return [];
  const isP1 = conv.p1_id === userId;
  const hiddenCol = isP1 ? 'hidden_p1' : 'hidden_p2';
  return db.prepare(`SELECT * FROM shared_items WHERE conv_id=? AND ${hiddenCol}=0 ORDER BY created_at DESC`).all(convId);
}

function removeSharedItem(itemId, userId) {
  const item = db.prepare(`
    SELECT si.*, c.p1_id, c.p2_id FROM shared_items si
    JOIN conversations c ON c.id = si.conv_id WHERE si.id=?
  `).get(itemId);
  if (!item) return false;
  if (item.p1_id !== userId && item.p2_id !== userId) return false;
  const isP1 = item.p1_id === userId;
  if (isP1) db.prepare('UPDATE shared_items SET hidden_p1=1 WHERE id=?').run(itemId);
  else       db.prepare('UPDATE shared_items SET hidden_p2=1 WHERE id=?').run(itemId);
  const updated = db.prepare('SELECT hidden_p1, hidden_p2 FROM shared_items WHERE id=?').get(itemId);
  if (updated && updated.hidden_p1 && updated.hidden_p2) {
    db.prepare('DELETE FROM shared_items WHERE id=?').run(itemId);
  }
  return true;
}

function cleanupOldMessages() {
  const r = db.prepare(`DELETE FROM messages WHERE created_at < datetime('now', '-3 months')`).run();
  return r.changes;
}

function getAccueilBlocks(userId) {
  const row = db.prepare("SELECT accueil_blocks FROM users WHERE id=?").get(userId);
  if (!row || !row.accueil_blocks) return null;
  try { return JSON.parse(row.accueil_blocks); } catch (_) { return null; }
}

function setAccueilBlocks(userId, blocks) {
  db.prepare("UPDATE users SET accueil_blocks=? WHERE id=?").run(JSON.stringify(blocks), userId);
}

// Token MCP personnel (connexion Grok/Claude par utilisateur)
try { db.exec("ALTER TABLE users ADD COLUMN mcp_token TEXT"); } catch (_) {}
try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_mcp_token ON users(mcp_token) WHERE mcp_token IS NOT NULL"); } catch (_) {}

function generateMcpToken(userId) {
  const token = require("crypto").randomBytes(32).toString("hex");
  db.prepare("UPDATE users SET mcp_token=? WHERE id=?").run(token, userId);
  return token;
}
function getUserByMcpToken(token) {
  if (!token) return null;
  return db.prepare("SELECT * FROM users WHERE mcp_token=?").get(token) || null;
}
function revokeMcpToken(userId) {
  db.prepare("UPDATE users SET mcp_token=NULL WHERE id=?").run(userId);
}

const BANNER_LOOTBOX_PRICE = 60;

module.exports = {
  db,
  setUserAccountStatus,
  setAdminTag,
  touchLastActive,
  listSubmissions,
  getSubmission,
  getAttempt,
  insertLink,
  listLinks,
  deleteLink,
  insertWikiPage,
  publishScheduledPages,
  listWikiDrafts,
  listWikiPages,
  listWikiPagesLight,
  getTagImageCounts,
  reactWikiPage,
  getWikiPage,
  getWikiPageBySlug,
  updateWikiPage,
  getWikiSubPages,
  getWikiParents,
  setWikiParents,
  getSfwSet, invalidateSfwSet, setWikiPageSfwPaths,
  updateWikiPageSlug,
  slugify,
  deleteWikiPage,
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
  incrementWikiViews,
  getImageLinks,
  addImageLink,
  removeImageLink,
  listGalleryImages,
  getGalleryImage,
  insertGalleryImage,
  setGalleryImageWikiSynced,
  updateGalleryImage,
  reactGalleryImage,
  deleteGalleryImage,
  listBdAuthors,
  listGalleryAuthors,
  listGalleryParodies,
  normalizeParody,
  listAllParodies,
  listAllSubParodies,
  listAllParodiesWithCounts,
  getContentByParody,
  updateGalleryImageMeta,
  setWikiPageFeatured,
  setWikiPageMaturity,
  listBdBooks,
  getBdBook,
  insertBdBook,
  updateBdBook,
  deleteBdBook,
  reactBdBook,
  getBdPageReactionsMap,
  reactBdPage,
  listHiddenBdPages,
  getUserByUsername,
  getUserByProfileSlug,
  getUserCredentials,
  getUserById,
  listUsers,
  searchUsers,
  searchWikiPages,
  getFirstAdminUser,
  getContactAdminUser,
  listAdminUsers,
  setAdminContactVisible,
  createUser,
  updateUser,
  updateOwnProfile,
  touchIdentityChange,
  updateUserSettings,
  updateUserPassword,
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
  touchLastLogin,
  addFavorite,
  removeFavorite,
  isFavorite,
  listFavoriteRows,
  listFavoriteIdsByType,
  getUserReaction,
  getUserReactionStats,
  countUserNotes,
  listUserWikiNotes,
  getAllUserCoffreAdmin,
  getAllCustomQuizAnswersForUser,
  getUserReactionsMap,
  mergeUserReactions,
  mergePartnerReaction,
  excludeHidden,
  setUserReaction,
  getUserNote,
  setUserNote,
  getAllTagMeta,
  getAllTagCategories,
  getAllTagParents,
  setTagType,
  setTagCategory,
  setTagParent,
  getAllTagSubcategories,
  setTagSubcategory,
  getAllCategories,
  getAllSubcategoriesList,
  getAllSubcategoriesByCategory,
  getAllCategoriesWithSubs,
  getTagsGroupedByCategory,
  groupTagListByCategory,
  createCategory,
  updateCategory,
  deleteCategory,
  createSubcategoryEntry,
  updateSubcategoryEntry,
  deleteSubcategoryEntry,
  createStandaloneTag,
  renameTagEverywhere,
  deleteUser,
  resetUserContent,
  getUserFavoritesWithDetails,
  logConnection,
  logSecurityEvent,
  listConnectionLogs,
  listConnectionLogsForUser,
  recordActivityPing,
  listActivitySessions,
  listPagePingsForUser,
  getRecentActivity,
  listBlacklistedTags,
  addBlacklistedTag,
  removeBlacklistedTag,
  listFilterProfiles,
  createFilterProfile,
  deleteFilterProfile,
  setCouplePartners,
  clearCouplePartner,
  sendCoupleRequest,
  acceptCoupleRequest,
  refuseCoupleRequest,
  cancelCoupleRequest,
  getPendingCoupleRequestReceived,
  getPendingCoupleRequestSent,
  listUnexploredWikiPages,
  listUnexploredGalleryImages,
  setGalleryImageFeatured,
  getGalleryLinks,
  setGalleryLinks,
  logGalleryView,
  logBdView,
  getUserDetail,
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
  listCollections,
  getCollection,
  createCollection,
  updateCollection,
  deleteCollection,
  getCollectionImages,
  addToCollection,
  removeFromCollection,
  listCollectionsForImagePopup,
  deleteUserCollections,
  listCustomQuizzes,
  getCustomQuiz,
  createCustomQuiz,
  updateCustomQuiz,
  deleteCustomQuiz,
  getCustomQuizQuestions,
  addCustomQuizQuestion,
  updateCustomQuizQuestion,
  deleteCustomQuizQuestion,
  getCustomQuizAnswer,
  saveCustomQuizAnswer,
  saveOneQuizAnswer,
  clearCustomQuizAnswer,
  getQuizParts,
  createQuizPart,
  updateQuizPart,
  deleteQuizPart,
  reorderAllQuizQuestions,
  getAllQuizAnswers,
  countCompletedQuizzes,
  getQuizFlags,
  saveQuizFlag,
  listNouvelles,
  getNouvelleById,
  createNouvelle,
  updateNouvelle,
  deleteNouvelle,
  listProtagonistes,
  listChildProtagonistes,
  setProtagonisteParent,
  getProtagoniste,
  createProtagoniste,
  updateProtagoniste,
  deleteProtagoniste,
  listNouvellesByProtagoniste,
  listGalleryImagesByProtagoniste,
  listWikiPagesByTag,
  listAllSiteTags,
  listNouvelleSeries,
  getNouvelleSerie,
  createNouvelleSerie,
  updateNouvelleSerie,
  deleteNouvelleSerie,
  listNouvellesBySerie,
  listNouvellesTags,
  listAiProfiles,
  createAiProfile,
  updateAiProfile,
  deleteAiProfile,
  getLootboxCount,
  grantLootbox,
  checkAndGrantDailyLoginLootbox,
  getMemoryImages,
  getMemoryTags,
  updateArcadeStats,
  adjustCoins,
  resetUserLootboxProgress,
  grantCharmDirect,
  checkAndGrantActionLootbox,
  countUserRatingsTotal,
  countUserFavoritesAll,
  getLootboxConfig,
  setLootboxConfigKey,
  setImageRarity,
  setImageTitle,
  setImageLootboxExcluded,
  setCharmRarity,
  toggleUnlockFavorite,
  grantGiftLootbox,
  grantSpecificImageToUser,
  getUserOwnedImageIds,
  getCodexFeatured,
  addCodexFeatured,
  removeCodexFeatured,
  getLootboxCountByType,
  listCharms,
  getCharmByKey,
  deleteCharmById,
  listUnownedImages,
  getUserUnlockedCharms,
  setUserCharm,
  getUserJokers,
  useJokerImage,
  useJokerCharm,
  openLootbox,
  pickChoiceReward,
  getUserUnlocks,
  fuseImageIdentique,
  fuseImageRarete,
  sellUnlock,
  sellCharmUnlock,
  sellTheme,
  buyItem,
  getShopItems,
  RARITY_BUY_PRICE,
  RARITY_SELL_PRICE,
  setProfileImageId,
  setProfileBanner,
  setActiveProfileBanner,
  getUserOwnedProfileBanners,
  setProfileImageCrop,
  setProfileBannerCrop,
  setLootboxFilters,
  getMemoryShop,
  setMemoryCardIcon,
  buyOrSetMemoryColor,
  getWordleDaily,
  getWordleUserGame,
  saveWordleGuess,
  updateWordleStreakAndStats,
  normalizeWordleWord,
  getFrenchDate,
  getUserThemes,
  setActiveTheme,
  buyTheme,
  setThemeRarity,
  THEME_DEFINITIONS,
  classifyUA,
  recordAnonVisit,
  getAnonStats,
  getVisitorProfile,
  getAnonVisitorList,
  isScanPath,
  recordIpLog,
  setIpPrivate,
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
  recordLoginFailure,
  getLoginFailureCount,
  resetLoginFailures,
  getTranslation,
  setTranslation,
  getTranslationsForEntity,
  getFieldTranslationsByEntity,
  getUserCards,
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
  getActiveCardGameSession,
  createCardGameSession,
  updateCardGameSession,
  getPlayerCardGameDeck,
  getAICardGameDeck,
  getAICardGamePersonnage,
  listClasseurs, getClasseur, createClasseur, updateClasseur, deleteClasseur, setWikiCardClasseur,
  setPersonnageClasseur,
  listClasseursWithProgress, getClasseurWithCards,
  listRaces, getRace, createRace, updateRace, deleteRace,
  listClansForRace, createClan, updateClan, deleteClan,
  setProtagonisteRace,
  createCardVariant,
  updateCardVariantRarity,
  updateCardVariantSummary,
  updateCardVariantTitle,
  deleteCardVariant,
  listCodexAuthors,
  getCodexAuthorBySlug,
  createCodexAuthor,
  updateCodexAuthor,
  deleteCodexAuthor,
  listProfilQuizTypes,
  getProfilQuizType,
  getProfilQuizAxes,
  getProfilQuizQuestions,
  getProfilQuizArchetypes,
  getProfilQuizAttempt,
  listProfilQuizAttempts,
  saveProfilQuizAttempt,
  createProfilQuizQuestion,
  updateProfilQuizQuestion,
  deleteProfilQuizQuestion,
  createProfilQuizArchetype,
  updateProfilQuizArchetype,
  deleteProfilQuizArchetype,
  getCodexPollAggregate,
  getCodexPollUserVote,
  getCodexPollAnonVote,
  saveCodexPoll,
  getPublicProfile,
  setPublicProfile,
  getDiscoverMembers,
  getMonthlyLeaderboard,
  checkAndGrantMonthlyLeaderboardRewards,
  getTopRatedWikiItems,
  getTopCommunityFlamed,
  listAllInviteUses,
  toggleProfileLike,
  countProfileLikes,
  hasProfileLike,
  getUserCoffreStats,
  getUserStreak,
  getUserWikiStatus,
  setUserWikiStatus,
  getUserWikiStatusList,
  listChangelogs,
  getChangelog,
  createChangelog,
  updateChangelog,
  deleteChangelog,
  listRoadmap,
  listRoadmapAdmin,
  createRoadmapItem,
  updateRoadmapItem,
  deleteRoadmapItem,
  toggleRoadmapVote,
  getUserRoadmapVotes,
  getOrCreateInviteToken,
  getInviteByToken,
  createInviteUse,
  listPendingInvites,
  countPendingInvites,
  setInviteUseStatus,
  getUserInviteStats,
  assignFriendCode,
  findUserByFriendCode,
  autoFriend,
  sendFriendRequest,
  acceptFriendRequest,
  rejectFriendRequest,
  removeFriend,
  getFriends,
  getPendingReceivedRequests,
  getSentPendingRequests,
  getPendingFriendRequestsCount,
  getFriendshipBetween,
  logAdminAudit,
  listAdminAudit,
  getFirstUnreadId,
  getMessageById,
  getMessagesAfter,
  getOrCreateConversation,
  getConversation,
  getConversations,
  insertMessage,
  getMessages,
  markRead,
  setMessageReaction,
  setConversationPinned,
  setConversationMuted,
  toggleConversationFav,
  markConversationUnread,
  clearConversation,
  getUnreadCount,
  ensureRecapUnsubToken,
  getUserByRecapUnsubToken,
  touchLastRecapSent,
  findUsersNeedingRecap,
  findUsersNeedingAdminMessageAlert,
  touchLastAdminMsgAlertSent,
  addSharedItem,
  getSharedItems,
  removeSharedItem,
  cleanupOldMessages,
  getOrCreateNewsletterToken,
  unsubscribeByNewsletterToken,
  listNewsletterSubscribers,
  setUserNewsletter,
  setOnboardingDone,
  markSectionIntroSeen,
  checkAndGrantNoteMilestones,
  checkAndGrantProfilQuizLootbox,
  checkAndGrantHeartsMilestones,
  giftItem,
  countNewGiftedItems,
  markGiftItemSeen,
  listOnMarketplace,
  unlistFromMarketplace,
  buyFromMarketplace,
  getMarketplaceListings,
  getMyMarketplaceListings,
  proposeExchange,
  acceptExchange,
  rejectExchange,
  cancelExchange,
  getExchangesReceived,
  getExchangesSent,
  getAccueilBlocks,
  setAccueilBlocks,
  generateMcpToken,
  getUserByMcpToken,
  revokeMcpToken,
  createAdminNotif,
  listUnreadAdminNotifs,
  markAdminNotifsRead,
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
  getBannerShopItems,
  buyBanner,
  buyBannerLootboxes,
  countUserBannerLootboxes,
  openBannerLootbox,
  BANNER_LOOTBOX_PRICE,
  getLootboxCountByType,
  buyTierLootbox,
  buySpecialLootbox,
  getTierAvailability,
  openLootbox,
  getNextLootboxType,
  SPECIAL_LOOTBOX_PRICES,
};

// ── Nouvelles ──────────────────────────────────────────────────────────────
function listNouvelles() {
  return db.prepare(`SELECT id, title, summary, tags, category, author, parody, featured, word_count, serie_id, serie_order, stage, hidden, protagoniste_ids, created_at, updated_at FROM nouvelles ORDER BY updated_at DESC`).all();
}
function getNouvelleById(id) {
  return db.prepare(`SELECT * FROM nouvelles WHERE id=?`).get(id);
}
function createNouvelle({ title, content, summary, tags, category, author, parody, subParody, featured, serie_id, serie_order, stage, hidden, protagoniste_ids, cover_path }) {
  const wordCount = content ? content.trim().split(/\s+/).filter(Boolean).length : 0;
  const r = db.prepare(`INSERT INTO nouvelles (title, content, summary, tags, category, author, parody, sub_parody, featured, word_count, serie_id, serie_order, stage, hidden, protagoniste_ids, cover_path) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(title || '', content || '', summary || '', JSON.stringify(tags || []), category || '', author || '', parody || '', subParody || '', featured ? 1 : 0, wordCount, serie_id || null, serie_order || 0, stage || 'brouillon', hidden ? 1 : 0, JSON.stringify(protagoniste_ids || []), cover_path || '');
  return r.lastInsertRowid;
}
function updateNouvelle(id, { title, content, summary, tags, category, author, parody, subParody, featured, serie_id, serie_order, stage, hidden, protagoniste_ids, cover_path }) {
  const wordCount = content ? content.trim().split(/\s+/).filter(Boolean).length : 0;
  const args = [title || '', content || '', summary || '', JSON.stringify(tags || []), category || '', author || '', parody || '', subParody || '', featured ? 1 : 0, wordCount, serie_id || null, serie_order || 0, stage || 'brouillon', hidden ? 1 : 0, JSON.stringify(protagoniste_ids || [])];
  if (cover_path !== undefined) {
    db.prepare(`UPDATE nouvelles SET title=?, content=?, summary=?, tags=?, category=?, author=?, parody=?, sub_parody=?, featured=?, word_count=?, serie_id=?, serie_order=?, stage=?, hidden=?, protagoniste_ids=?, cover_path=?, updated_at=unixepoch() WHERE id=?`)
      .run(...args, cover_path || '', id);
  } else {
    db.prepare(`UPDATE nouvelles SET title=?, content=?, summary=?, tags=?, category=?, author=?, parody=?, sub_parody=?, featured=?, word_count=?, serie_id=?, serie_order=?, stage=?, hidden=?, protagoniste_ids=?, updated_at=unixepoch() WHERE id=?`)
      .run(...args, id);
  }
}
function deleteNouvelle(id) {
  db.prepare(`DELETE FROM nouvelles WHERE id=?`).run(id);
}

// ── Séries de nouvelles ────────────────────────────────────────────────────
function listNouvelleSeries() {
  return db.prepare(`
    SELECT s.*, COUNT(n.id) as chapter_count, COALESCE(SUM(n.word_count), 0) as total_words
    FROM nouvelle_series s
    LEFT JOIN nouvelles n ON n.serie_id = s.id
    GROUP BY s.id
    ORDER BY s.updated_at DESC
  `).all();
}
function getNouvelleSerie(id) {
  return db.prepare(`SELECT * FROM nouvelle_series WHERE id=?`).get(id);
}
function createNouvelleSerie({ title, description }) {
  const r = db.prepare(`INSERT INTO nouvelle_series (title, description) VALUES (?,?)`).run(title || '', description || '');
  return r.lastInsertRowid;
}
function updateNouvelleSerie(id, { title, description }) {
  db.prepare(`UPDATE nouvelle_series SET title=?, description=?, updated_at=unixepoch() WHERE id=?`).run(title || '', description || '', id);
}
function deleteNouvelleSerie(id) {
  db.prepare(`UPDATE nouvelles SET serie_id=NULL, serie_order=0 WHERE serie_id=?`).run(id);
  db.prepare(`DELETE FROM nouvelle_series WHERE id=?`).run(id);
}
db.exec(`
  CREATE TABLE IF NOT EXISTS protagonistes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER DEFAULT (unixepoch()),
    updated_at INTEGER DEFAULT (unixepoch())
  )
`);
try { db.exec("ALTER TABLE protagonistes ADD COLUMN parody TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN sub_parody TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN gender TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN nature TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN image_path TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN evolutions TEXT NOT NULL DEFAULT '[]'"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN special TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN vitesse INTEGER NOT NULL DEFAULT 5"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN defense INTEGER NOT NULL DEFAULT 5"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN dom_sub INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN orientation TEXT NOT NULL DEFAULT 'bi'"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN action_prelim_name TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN action_prelim_power INTEGER NOT NULL DEFAULT 3"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN action_acte_name TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN action_acte_power INTEGER NOT NULL DEFAULT 7"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN action_finition_name TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN action_finition_power INTEGER NOT NULL DEFAULT 20"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN is_base_deck INTEGER NOT NULL DEFAULT 1"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN is_ultra INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN pv INTEGER NOT NULL DEFAULT 100"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN passif TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN affinites TEXT NOT NULL DEFAULT '[]'"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN action_prelim_effet TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN action_acte_effet TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN action_finition_effet TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN age INTEGER NOT NULL DEFAULT 0"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN prenom TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN nom TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN description_physique TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN description_oeuvre TEXT NOT NULL DEFAULT ''"); } catch (_) {}
try { db.exec("ALTER TABLE protagonistes ADD COLUMN parent_id INTEGER"); } catch (_) {}
// Migration : mettre le name existant dans prenom pour les entrées déjà créées
try { db.exec("UPDATE protagonistes SET prenom = name WHERE prenom = '' AND name != ''"); } catch (_) {}

// ── Publication programmée — articles Codex ────────────────────────────────
// stage : 'published' (défaut) | 'draft' | 'scheduled'
// publish_at : ISO datetime — null sauf si stage = 'scheduled'
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN stage TEXT NOT NULL DEFAULT 'published'"); } catch (_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN publish_at TEXT"); } catch (_) {}
try { db.exec("ALTER TABLE wiki_pages ADD COLUMN published_at TEXT"); } catch (_) {}
// Rétrocompat : marquer les articles déjà publiés (published_at NULL) avec created_at comme date de publication
try { db.exec("UPDATE wiki_pages SET published_at = created_at WHERE stage = 'published' AND published_at IS NULL"); } catch (_) {}

// ── Notifications admin ───────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS admin_notifs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    message TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);
function createAdminNotif(type, message) {
  db.prepare(`INSERT INTO admin_notifs (type, message) VALUES (?, ?)`).run(type, message);
}
function listUnreadAdminNotifs() {
  return db.prepare(`SELECT id, type, message, created_at FROM admin_notifs WHERE read = 0 ORDER BY created_at DESC LIMIT 50`).all();
}
function markAdminNotifsRead(ids) {
  if (!ids || !ids.length) {
    db.prepare(`UPDATE admin_notifs SET read = 1`).run();
    return;
  }
  const ph = ids.map(() => '?').join(',');
  db.prepare(`UPDATE admin_notifs SET read = 1 WHERE id IN (${ph})`).run(...ids);
}

const VALID_SPECIALS = new Set(['', 'ultra', 'irrealiste']);
const VALID_ORIENTATIONS = new Set(['', 'hetero', 'homo', 'bi', 'pan', 'ace', 'autre']);
function parseEvolutions(raw) {
  try {
    const a = JSON.parse(raw || '[]');
    if (!Array.isArray(a)) return [];
    return a.filter(Boolean).map(item => {
      if (typeof item === 'string') return { name: item, linked_id: null };
      return { name: String(item.name || ''), linked_id: item.linked_id ? Number(item.linked_id) : null };
    });
  } catch { return []; }
}

function listProtagonistes({ includeChildren = false } = {}) {
  const where = includeChildren ? '' : 'WHERE p.parent_id IS NULL';
  return db.prepare(`
    SELECT p.id, p.name, p.description, p.tags, p.parody, p.sub_parody, p.gender, p.nature,
           p.image_path, p.evolutions, p.special, p.created_at, p.updated_at,
           p.race_id, p.clan_id, p.parent_id,
           r.name  AS race_name,  r.color AS race_color,  r.icon AS race_icon,
           rc.name AS clan_name,  rc.color AS clan_color
    FROM protagonistes p
    LEFT JOIN races r       ON r.id  = p.race_id
    LEFT JOIN race_clans rc ON rc.id = p.clan_id
    ${where}
    ORDER BY p.name COLLATE NOCASE
  `).all().map(p => {
    try { p.tags = JSON.parse(p.tags); } catch { p.tags = []; }
    p.evolutions = parseEvolutions(p.evolutions);
    return p;
  });
}
function getProtagoniste(id) {
  const p = db.prepare(`
    SELECT p.*, r.name AS race_name, r.color AS race_color, r.icon AS race_icon,
           rc.name AS clan_name, rc.color AS clan_color
    FROM protagonistes p
    LEFT JOIN races r       ON r.id  = p.race_id
    LEFT JOIN race_clans rc ON rc.id = p.clan_id
    WHERE p.id=?
  `).get(id);
  if (p) { try { p.tags = JSON.parse(p.tags); } catch { p.tags = []; } p.evolutions = parseEvolutions(p.evolutions); }
  return p;
}
function setProtagonisteParent(id, parentId) {
  db.prepare("UPDATE protagonistes SET parent_id = ? WHERE id = ?").run(parentId || null, id);
}

function listChildProtagonistes(parentId) {
  return db.prepare(`
    SELECT p.id, p.name, p.prenom, p.nom, p.image_path, p.description
    FROM protagonistes p
    WHERE p.parent_id = ?
    ORDER BY p.name COLLATE NOCASE
  `).all(parentId);
}
function computeDisplayName(prenom, nom) {
  return [prenom, nom].filter(Boolean).join(' ');
}
const VALID_ORIGINES = new Set(["manga", "roman", "film", "serie", "bd", "jeu", "original", "autre", ""]);
function createProtagoniste({ name, prenom, nom, description, descriptionPhysique, descriptionOeuvre, tags, parody, subParody, gender, nature, imagePath, evolutions, special, age, orientation, origine, parentId }) {
  const displayName = computeDisplayName(prenom, nom) || name || '';
  const r = db.prepare(`INSERT INTO protagonistes (name, prenom, nom, description, description_physique, description_oeuvre, tags, parody, sub_parody, gender, nature, image_path, evolutions, special, age, orientation, origine, parent_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(displayName, prenom || '', nom || '', description || '', descriptionPhysique || '', descriptionOeuvre || '', JSON.stringify(tags || []), parody || '', subParody || '', gender || '', nature || '', imagePath || '', JSON.stringify(evolutions || []), VALID_SPECIALS.has(special) ? special : '', Math.max(0, parseInt(age || 0) || 0), VALID_ORIENTATIONS.has(orientation) ? orientation : '', VALID_ORIGINES.has(origine) ? origine : '', parentId || null);
  return r.lastInsertRowid;
}
function updateProtagoniste(id, { name, prenom, nom, description, descriptionPhysique, descriptionOeuvre, tags, parody, subParody, gender, nature, imagePath, evolutions, special, age, orientation, origine }) {
  const displayName = computeDisplayName(prenom, nom) || name || '';
  const sets = ['name=?', 'prenom=?', 'nom=?', 'description=?', 'description_physique=?', 'description_oeuvre=?', 'tags=?', 'parody=?', 'sub_parody=?', 'gender=?', 'nature=?', 'evolutions=?', 'special=?', 'age=?', 'orientation=?', 'origine=?', 'updated_at=unixepoch()'];
  const params = [displayName, prenom || '', nom || '', description || '', descriptionPhysique || '', descriptionOeuvre || '', JSON.stringify(tags || []), parody || '', subParody || '', gender || '', nature || '', JSON.stringify(evolutions || []), VALID_SPECIALS.has(special) ? special : '', Math.max(0, parseInt(age || 0) || 0), VALID_ORIENTATIONS.has(orientation) ? orientation : '', VALID_ORIGINES.has(origine) ? origine : ''];
  if (imagePath !== undefined) { sets.splice(sets.length - 1, 0, 'image_path=?'); params.push(imagePath || ''); }
  params.push(id);
  db.prepare(`UPDATE protagonistes SET ${sets.join(',')} WHERE id=?`).run(...params);
}
function deleteProtagoniste(id) {
  db.prepare(`DELETE FROM protagonistes WHERE id=?`).run(id);
}
function listNouvellesByProtagoniste(protagonisteId) {
  return db.prepare(`SELECT id, title, summary, tags, category, author, word_count, stage, hidden, serie_id, serie_order FROM nouvelles WHERE protagoniste_ids LIKE ? ORDER BY updated_at DESC`)
    .all(`%${protagonisteId}%`)
    .filter(n => { try { return JSON.parse(n.protagoniste_ids || '[]').includes(protagonisteId); } catch { return false; } })
    .map(n => { try { n.tags = JSON.parse(n.tags); } catch { n.tags = []; } return n; });
}
function listGalleryImagesByProtagoniste(protagonisteId) {
  return db.prepare(`SELECT id, filename, image_paths, title, title_visible, tags, protagonist_ids FROM gallery_images WHERE protagonist_ids LIKE ? ORDER BY created_at DESC`)
    .all(`%${protagonisteId}%`)
    .filter(r => { try { return JSON.parse(r.protagonist_ids || '[]').includes(protagonisteId); } catch { return false; } })
    .map(r => {
      try { r.imagePaths = JSON.parse(r.image_paths || '[]'); } catch { r.imagePaths = []; }
      try { r.tags = JSON.parse(r.tags || '[]'); } catch { r.tags = []; }
      return r;
    });
}
function listWikiPagesByTag(tag) {
  const tagLower = (tag || '').toLowerCase();
  return db.prepare(`SELECT id, title, category, tags, image_path FROM wiki_pages ORDER BY title COLLATE NOCASE`).all()
    .filter(p => {
      try { return JSON.parse(p.tags || '[]').some(t => t.toLowerCase() === tagLower); } catch { return false; }
    });
}

function listAllSiteTags() {
  const tagSet = new Set();
  db.prepare("SELECT tag FROM tag_meta").all().forEach(r => tagSet.add(r.tag));
  db.prepare("SELECT tags FROM wiki_pages WHERE tags != '[]'").all().forEach(r => {
    try { JSON.parse(r.tags).forEach(t => tagSet.add(t)); } catch (_) {}
  });
  db.prepare("SELECT tags FROM gallery_images WHERE tags != '[]'").all().forEach(r => {
    try { JSON.parse(r.tags).forEach(t => tagSet.add(t)); } catch (_) {}
  });
  return Array.from(tagSet).filter(Boolean).sort((a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' }));
}
function listNouvellesBySerie(serieId) {
  return db.prepare(`SELECT id, title, summary, tags, category, author, featured, word_count, serie_id, serie_order, created_at, updated_at FROM nouvelles WHERE serie_id=? ORDER BY serie_order ASC, id ASC`).all(serieId);
}
function listNouvellesTags() {
  const tagSet = new Set();
  db.prepare("SELECT tags FROM nouvelles WHERE tags != '[]'").all().forEach(r => {
    try { JSON.parse(r.tags).forEach(t => tagSet.add(t)); } catch (_) {}
  });
  return Array.from(tagSet).filter(Boolean).sort((a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' }));
}

// ── AI Profiles ────────────────────────────────────────────────────────────
function listAiProfiles({ adminView = false } = {}) {
  if (adminView) return db.prepare(`SELECT * FROM ai_profiles ORDER BY updated_at DESC`).all();
  return db.prepare(`SELECT * FROM ai_profiles WHERE status = 'public' ORDER BY updated_at DESC`).all();
}
function createAiProfile({ name, description, fantasmes, age, sexe, physical_desc, relation_type, sex_fantasmes, sex_practiced, sex_details, image_path, custom_prompt, status }) {
  const s = status === 'public' ? 'public' : 'invisible';
  const r = db.prepare(`INSERT INTO ai_profiles (name, description, fantasmes, age, sexe, physical_desc, relation_type, sex_fantasmes, sex_practiced, sex_details, image_path, custom_prompt, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(name || '', description || '', JSON.stringify(fantasmes || []), age || '', sexe || '', physical_desc || '', relation_type || '', sex_fantasmes || '', sex_practiced || '', sex_details || '', image_path || '', custom_prompt || '', s);
  return r.lastInsertRowid;
}
function updateAiProfile(id, { name, description, fantasmes, age, sexe, physical_desc, relation_type, sex_fantasmes, sex_practiced, sex_details, image_path, custom_prompt, status }) {
  const s = status === 'public' ? 'public' : 'invisible';
  db.prepare(`UPDATE ai_profiles SET name=?, description=?, fantasmes=?, age=?, sexe=?, physical_desc=?, relation_type=?, sex_fantasmes=?, sex_practiced=?, sex_details=?, image_path=?, custom_prompt=?, status=?, updated_at=unixepoch() WHERE id=?`)
    .run(name || '', description || '', JSON.stringify(fantasmes || []), age || '', sexe || '', physical_desc || '', relation_type || '', sex_fantasmes || '', sex_practiced || '', sex_details || '', image_path || '', custom_prompt || '', s, id);
}
function deleteAiProfile(id) {
  db.prepare(`DELETE FROM ai_profiles WHERE id=?`).run(id);
}

// ── Newsletter ─────────────────────────────────────────────────────────────
function getOrCreateNewsletterToken(userId) {
  const row = db.prepare('SELECT newsletter_token FROM users WHERE id = ?').get(userId);
  if (row && row.newsletter_token) return row.newsletter_token;
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('UPDATE users SET newsletter_token = ? WHERE id = ?').run(token, userId);
  return token;
}

function unsubscribeByNewsletterToken(token) {
  const row = db.prepare('SELECT id FROM users WHERE newsletter_token = ?').get(token);
  if (!row) return false;
  db.prepare('UPDATE users SET newsletter = 0 WHERE id = ?').run(row.id);
  return true;
}

function listNewsletterSubscribers() {
  return db.prepare("SELECT id, display_name, email FROM users WHERE newsletter = 1 AND email != '' AND email IS NOT NULL").all()
    .map(r => ({ id: r.id, displayName: r.display_name, email: r.email }));
}

function setUserNewsletter(userId, value) {
  db.prepare('UPDATE users SET newsletter = ? WHERE id = ?').run(value ? 1 : 0, userId);
}

function setOnboardingDone(userId) {
  db.prepare('UPDATE users SET onboarding_done = 1 WHERE id = ?').run(userId);
}

const VALID_INTRO_SECTIONS = ['codex', 'galerie', 'bd', 'personnages', 'quizz'];
function markSectionIntroSeen(userId, section) {
  if (!VALID_INTRO_SECTIONS.includes(section)) return false;
  const row = db.prepare('SELECT section_intros_seen FROM users WHERE id = ?').get(userId);
  if (!row) return false;
  let seen = []; try { seen = JSON.parse(row.section_intros_seen || '[]'); } catch (_) {}
  if (!seen.includes(section)) seen.push(section);
  db.prepare('UPDATE users SET section_intros_seen = ? WHERE id = ?').run(JSON.stringify(seen), userId);
  return true;
}

// ── Bannières profil (item type distinct des images de galerie) ─────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS profile_banners (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    title          TEXT    NOT NULL DEFAULT '',
    rarity         TEXT    NOT NULL DEFAULT 'common',
    image_path     TEXT    NOT NULL DEFAULT '',
    display_height INTEGER NOT NULL DEFAULT 160,
    lootbox_excluded INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
  )
`);

try { db.exec("ALTER TABLE profile_banners ADD COLUMN pan_x REAL NOT NULL DEFAULT 0.5"); } catch (_) {}
try { db.exec("ALTER TABLE profile_banners ADD COLUMN pan_y REAL NOT NULL DEFAULT 0.5"); } catch (_) {}
try { db.exec("ALTER TABLE profile_banners ADD COLUMN gallery_image_id INTEGER"); } catch (_) {}

function insertProfileBanner({ title, rarity, imagePath, displayHeight, galleryImageId }) {
  const info = db.prepare(
    `INSERT INTO profile_banners (title, rarity, image_path, display_height, gallery_image_id) VALUES (?, ?, ?, ?, ?)`
  ).run(title || '', rarity || 'common', imagePath || '', displayHeight || 160, galleryImageId || null);
  return info.lastInsertRowid;
}

function rowToProfileBanner(r) {
  return {
    id: r.id,
    title: r.title,
    rarity: r.rarity,
    imagePath: r.image_path,
    displayHeight: r.display_height,
    panX: typeof r.pan_x === 'number' ? r.pan_x : 0.5,
    panY: typeof r.pan_y === 'number' ? r.pan_y : 0.5,
    galleryImageId: r.gallery_image_id || null,
    lootboxExcluded: r.lootbox_excluded !== 0,
    createdAt: r.created_at,
  };
}

function getProfileBannerByGalleryImageId(galleryImageId) {
  const r = db.prepare('SELECT * FROM profile_banners WHERE gallery_image_id = ?').get(galleryImageId);
  return r ? rowToProfileBanner(r) : null;
}

function deleteProfileBannerByGalleryImageId(galleryImageId) {
  db.prepare('DELETE FROM profile_banners WHERE gallery_image_id = ?').run(galleryImageId);
}

function listProfileBanners() {
  return db.prepare('SELECT * FROM profile_banners ORDER BY created_at DESC').all().map(rowToProfileBanner);
}

function getProfileBanner(id) {
  const r = db.prepare('SELECT * FROM profile_banners WHERE id = ?').get(id);
  if (!r) return null;
  return rowToProfileBanner(r);
}

function setProfileBannerPan(id, panX, panY) {
  const px = Math.max(0, Math.min(1, typeof panX === 'number' ? panX : 0.5));
  const py = Math.max(0, Math.min(1, typeof panY === 'number' ? panY : 0.5));
  db.prepare('UPDATE profile_banners SET pan_x = ?, pan_y = ? WHERE id = ?').run(px, py, id);
  return true;
}

function setProfileBannerRarity(id, rarity) {
  const VALID = ['common','rare','epic','legendary','mythic'];
  if (!VALID.includes(rarity)) return false;
  db.prepare('UPDATE profile_banners SET rarity = ? WHERE id = ?').run(rarity, id);
  return true;
}

function setProfileBannerTitle(id, title) {
  db.prepare('UPDATE profile_banners SET title = ? WHERE id = ?').run(title || '', id);
  return true;
}

function setProfileBannerHeight(id, height) {
  const h = Math.max(80, Math.min(400, parseInt(height, 10) || 160));
  db.prepare('UPDATE profile_banners SET display_height = ? WHERE id = ?').run(h, id);
  return true;
}

function setProfileBannerLootboxExcluded(id, excluded) {
  db.prepare('UPDATE profile_banners SET lootbox_excluded = ? WHERE id = ?').run(excluded ? 1 : 0, id);
  return true;
}

function deleteProfileBannerById(id) {
  const row = db.prepare('SELECT image_path FROM profile_banners WHERE id = ?').get(id);
  if (!row) return false;
  db.prepare('DELETE FROM profile_banners WHERE id = ?').run(id);
  return { imagePath: row.image_path };
}

// ── Boutique bannières ─────────────────────────────────────────────────────

function getBannerShopItems(userId) {
  const owned = new Set(
    db.prepare("SELECT ref_id FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_banner'").all(userId).map(r => r.ref_id)
  );
  const cfgBuy = getLootboxConfig().buyPrices;
  return listProfileBanners()
    .filter(b => !b.lootboxExcluded)
    .map(b => ({
      ...b,
      owned: owned.has(b.id),
      price: cfgBuy[b.rarity] || RARITY_BUY_PRICE[b.rarity] || RARITY_BUY_PRICE.common,
    }));
}

function buyBanner(userId, bannerId) {
  const banner = getProfileBanner(bannerId);
  if (!banner) return { ok: false, error: 'not_found' };
  const cfgBuy = getLootboxConfig().buyPrices;
  const price = cfgBuy[banner.rarity] || RARITY_BUY_PRICE[banner.rarity] || RARITY_BUY_PRICE.common;
  const user = db.prepare("SELECT coins FROM users WHERE id = ?").get(userId);
  if (!user) return { ok: false, error: 'user_not_found' };
  if (user.coins < price) return { ok: false, error: 'not_enough_coins', need: price, have: user.coins };
  const already = db.prepare("SELECT id FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_banner' AND ref_id = ?").get(userId, bannerId);
  if (already) return { ok: false, error: 'already_owned' };
  db.prepare("INSERT INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, 'profile_banner', ?, ?, ?)").run(userId, bannerId, banner.rarity, new Date().toISOString());
  db.prepare("UPDATE users SET coins = coins - ? WHERE id = ?").run(price, userId);
  return { ok: true, banner, coinsSpent: price, newBalance: user.coins - price };
}

function buyBannerLootboxes(userId, count) {
  const n = Math.max(1, Math.min(10, parseInt(count, 10) || 1));
  const price = BANNER_LOOTBOX_PRICE * n;
  const user = db.prepare("SELECT coins FROM users WHERE id = ?").get(userId);
  if (!user) return { ok: false, error: 'user_not_found' };
  if (user.coins < price) return { ok: false, error: 'not_enough_coins', need: price, have: user.coins };
  const now = new Date().toISOString();
  for (let i = 0; i < n; i++) {
    db.prepare("INSERT INTO user_lootboxes (user_id, loot_type, opened, created_at) VALUES (?, 'banner', 0, ?)").run(userId, now);
  }
  db.prepare("UPDATE users SET coins = coins - ? WHERE id = ?").run(price, userId);
  return { ok: true, count: n, coinsSpent: price, newBalance: user.coins - price };
}

function countUserBannerLootboxes(userId) {
  const r = db.prepare("SELECT COUNT(*) as n FROM user_lootboxes WHERE user_id = ? AND loot_type = 'banner' AND opened = 0").get(userId);
  return r ? r.n : 0;
}

function openBannerLootbox(userId) {
  const box = db.prepare("SELECT id FROM user_lootboxes WHERE user_id = ? AND loot_type = 'banner' AND opened = 0 ORDER BY id ASC LIMIT 1").get(userId);
  if (!box) return { ok: false, error: 'no_lootbox' };
  const owned = new Set(
    db.prepare("SELECT ref_id FROM user_unlocks WHERE user_id = ? AND item_type = 'profile_banner'").all(userId).map(r => r.ref_id)
  );
  const available = listProfileBanners().filter(b => !owned.has(b.id));
  const now = new Date().toISOString();
  db.prepare("UPDATE user_lootboxes SET opened = 1, opened_at = ? WHERE id = ?").run(now, box.id);
  if (!available.length) {
    const coins = BANNER_LOOTBOX_PRICE;
    db.prepare("UPDATE users SET coins = coins + ? WHERE id = ?").run(coins, userId);
    const newBal = db.prepare("SELECT coins FROM users WHERE id = ?").get(userId);
    return { ok: true, isDuplicate: true, coins, newBalance: newBal ? newBal.coins : 0 };
  }
  const weights = { common: 50, rare: 30, epic: 15, legendary: 4, mythic: 1 };
  const pool = [];
  available.forEach(b => { for (let i = 0; i < (weights[b.rarity] || 10); i++) pool.push(b); });
  const banner = pool[Math.floor(Math.random() * pool.length)];
  db.prepare("INSERT INTO user_unlocks (user_id, item_type, ref_id, rarity, obtained_at) VALUES (?, 'profile_banner', ?, ?, ?)").run(userId, banner.id, banner.rarity, now);
  db.prepare("UPDATE user_lootboxes SET reward_ref_id = ?, reward_rarity = ? WHERE id = ?").run(banner.id, banner.rarity, box.id);
  return { ok: true, banner, isDuplicate: false };
}
