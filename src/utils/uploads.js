/**
 * src/utils/uploads.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Utilitaires partagés pour la gestion des uploads (fichiers, miniatures).
 *
 * Utilisé par : bd.js, gallery.js, nouvelles.js, wiki.js, protagonistes.js
 * ─────────────────────────────────────────────────────────────────────────────
 */

const path   = require("path");
const fs     = require("fs");
const multer = require("multer");
const { deleteThumb } = require("../thumbs");

/** Dossier racine de tous les uploads (data/uploads/). */
const UPLOADS_BASE = path.join(__dirname, "..", "..", "data", "uploads");

/**
 * Extensions acceptées pour les images uploadées.
 * Clé = mimetype → valeur = extension de fichier.
 */
const ALLOWED_IMAGE_TYPES = {
  "image/jpeg": ".jpg",
  "image/png":  ".png",
  "image/gif":  ".gif",
  "image/webp": ".webp",
};

/**
 * Supprime un fichier uploadé + sa miniature associée.
 *
 * @param {string} filePath  - Chemin relatif stocké en DB (ex: "/uploads/bd/abc.jpg")
 * @param {string} uploadsDir - Dossier physique local du module (ex: data/uploads/bd)
 */
function deleteUploadedFile(filePath, uploadsDir) {
  if (!filePath) return;
  try { fs.unlinkSync(path.join(uploadsDir, path.basename(filePath))); } catch (_) {}
  deleteThumb(filePath);
}

/**
 * Crée une instance multer pour un dossier d'upload donné.
 *
 * @param {string} uploadsDir   - Dossier de destination des fichiers
 * @param {number} maxSizeMB    - Taille max en mégaoctets (défaut : 20)
 * @returns {import("multer").Multer}
 */
function createImageUpload(uploadsDir, maxSizeMB = 20) {
  return multer({
    storage: multer.diskStorage({
      destination: uploadsDir,
      filename(req, file, cb) {
        const ext = ALLOWED_IMAGE_TYPES[file.mimetype] || "";
        cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
      },
    }),
    limits: { fileSize: maxSizeMB * 1024 * 1024 },
    fileFilter(req, file, cb) {
      cb(null, Object.prototype.hasOwnProperty.call(ALLOWED_IMAGE_TYPES, file.mimetype));
    },
  });
}

module.exports = { UPLOADS_BASE, ALLOWED_IMAGE_TYPES, deleteUploadedFile, createImageUpload };
