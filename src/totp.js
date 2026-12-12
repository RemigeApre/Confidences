'use strict';
/**
 * totp.js — TOTP (RFC 6238) pur Node.js crypto.
 * Compatible Google Authenticator, Aegis, Bitwarden...
 * Aucune dépendance externe.
 */

const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function b32encode(buf) {
  let result = '', bits = 0, value = 0;
  for (let i = 0; i < buf.length; i++) {
    value = (value << 8) | buf[i]; bits += 8;
    while (bits >= 5) { bits -= 5; result += B32[(value >> bits) & 31]; }
  }
  if (bits > 0) result += B32[(value << (5 - bits)) & 31];
  return result;
}

function b32decode(str) {
  const s = str.toUpperCase().replace(/[^A-Z2-7]/g, '');
  const bytes = []; let bits = 0, value = 0;
  for (let i = 0; i < s.length; i++) {
    const idx = B32.indexOf(s[i]);
    if (idx < 0) continue;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((value >> bits) & 0xff); }
  }
  return Buffer.from(bytes);
}

function hotp(secret, counter) {
  const key = b32decode(secret);
  const msg = Buffer.alloc(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) { msg[i] = c & 0xff; c = Math.floor(c / 256); }
  const hmac   = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code   = ((hmac[offset]     & 0x7f) << 24)
               | ((hmac[offset + 1] & 0xff) << 16)
               | ((hmac[offset + 2] & 0xff) <<  8)
               |  (hmac[offset + 3] & 0xff);
  return String(code % 1000000).padStart(6, '0');
}

/** Vérifie un code TOTP sur une fenêtre de ±1 intervalle (90 s). */
function totpVerify(secret, token) {
  const t = String(token).trim();
  if (!/^\d{6}$/.test(t)) return false;
  const now = Math.floor(Date.now() / 1000 / 30);
  for (let i = -1; i <= 1; i++) {
    if (hotp(secret, now + i) === t) return true;
  }
  return false;
}

/** Génère un nouveau secret aléatoire (20 octets = 160 bits, encodé base32). */
function generateSecret() {
  return b32encode(crypto.randomBytes(20));
}

/** Retourne l'URI otpauth:// pour QR code / import manuel. */
function totpUri(secret, label, issuer) {
  return 'otpauth://totp/' + encodeURIComponent(label)
       + '?secret=' + secret
       + '&issuer=' + encodeURIComponent(issuer)
       + '&algorithm=SHA1&digits=6&period=30';
}

module.exports = { generateSecret, totpVerify, totpUri };
