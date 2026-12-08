/**
 * strip-exif.js — Sanitisation des fichiers image uploadés.
 *
 * Deux protections :
 *  1. Magic bytes : vérifie que la signature binaire du fichier correspond
 *     au MIME type déclaré par le client. Protège contre les uploads
 *     déguisés (ex : script renommé en .jpg).
 *  2. EXIF stripping : réencode les JPEG/PNG/WebP avec sharp en supprimant
 *     toutes les métadonnées (GPS, appareil, auteur…). Critique vu le thème
 *     du site — une photo peut révéler la position géographique.
 *     Les GIF n'ont pas d'EXIF GPS, skip.
 */

'use strict';

const fs    = require('fs');
const sharp = require('sharp');

// Signatures binaires attendues par type MIME
const MAGIC = {
  'image/jpeg': Buffer.from([0xFF, 0xD8, 0xFF]),
  'image/png':  Buffer.from([0x89, 0x50, 0x4E, 0x47]),
  'image/gif':  Buffer.from([0x47, 0x49, 0x46, 0x38]),  // "GIF8"
};

function _isWebp(buf) {
  // RIFF????WEBP
  return buf.slice(0, 4).toString('hex') === '52494646' &&
         buf.slice(8, 12).toString('ascii') === 'WEBP';
}

function checkMagicBytes(filePath, mimetype) {
  try {
    const buf = Buffer.alloc(12);
    const fd  = fs.openSync(filePath, 'r');
    fs.readSync(fd, buf, 0, 12, 0);
    fs.closeSync(fd);
    if (mimetype === 'image/webp') return _isWebp(buf);
    const magic = MAGIC[mimetype];
    if (!magic) return false;
    return buf.slice(0, magic.length).equals(magic);
  } catch (_) {
    return false;
  }
}

async function stripExif(filePath, mimetype) {
  if (mimetype === 'image/gif') return;  // GIF n'a pas d'EXIF GPS
  const tmp = filePath + '.__tmp';
  try {
    await sharp(filePath)
      .withMetadata(false)   // Supprime EXIF, XMP, IPTC, ICC profile
      .toFile(tmp);
    fs.renameSync(tmp, filePath);
  } catch (err) {
    if (fs.existsSync(tmp)) { try { fs.unlinkSync(tmp); } catch (_) {} }
    // Best-effort : si sharp échoue (format exotique, fichier corrompu…),
    // on garde l'original plutôt que de bloquer l'upload.
    console.warn('[strip-exif] échec pour', require('path').basename(filePath), ':', err.message);
  }
}

/**
 * Vérifie les magic bytes puis supprime les métadonnées EXIF.
 * Lève une erreur 'magic_bytes_invalid' si la signature est fausse
 * (le fichier est alors supprimé).
 *
 * @param {{ path: string, mimetype: string }} file  objet multer
 */
async function sanitizeUpload(file) {
  if (!checkMagicBytes(file.path, file.mimetype)) {
    try { fs.unlinkSync(file.path); } catch (_) {}
    const err = new Error('magic_bytes_invalid');
    err.code  = 'EBADMAGIC';
    throw err;
  }
  await stripExif(file.path, file.mimetype);
}

/**
 * Middleware Express : sanitise tous les fichiers de req.files (ou req.file).
 * Doit être placé après le middleware multer.
 */
function sanitizeUploadsMiddleware(req, res, next) {
  const files = req.files
    ? (Array.isArray(req.files) ? req.files : Object.values(req.files).flat())
    : req.file ? [req.file] : [];
  if (!files.length) return next();
  Promise.all(files.map((f) => sanitizeUpload(f)))
    .then(() => next())
    .catch((err) => {
      if (err.code === 'EBADMAGIC') {
        return res.status(400).json({ error: 'invalid_file_type' });
      }
      console.error('[strip-exif] erreur middleware:', err);
      next(err);
    });
}

module.exports = { sanitizeUpload, sanitizeUploadsMiddleware };
