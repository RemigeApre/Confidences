// Ralentissement progressif par IP, persisté en SQLite.
// Avantage vs mémoire : un redémarrage du container ne remet pas les compteurs
// à zéro — un bot en cours de brute-force reste bloqué après un restart.
//
// Algorithme : les FREE_ATTEMPTS premiers essais sont gratuits (faute de
// frappe humaine), puis chaque nouvel échec double le délai, plafonné à 24h.

const FREE_ATTEMPTS = 3;
const BASE_DELAY_MS = 30 * 1000;          // 30s au 4e essai
const MAX_DELAY_MS  = 24 * 60 * 60 * 1000; // plafond 24h

function delayFor(failures) {
  if (failures <= FREE_ATTEMPTS) return 0;
  const exp = failures - FREE_ATTEMPTS - 1;
  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** exp);
}

// Un seul nettoyage planifié pour toutes les instances (même table partagée).
let _cleanupScheduled = false;

function createThrottle(db, namespace = 'default') {
  // Création de la table si elle n'existe pas encore.
  db.exec(`CREATE TABLE IF NOT EXISTS login_throttle (
    ns               TEXT    NOT NULL,
    key              TEXT    NOT NULL,
    failures         INTEGER NOT NULL DEFAULT 0,
    last_failure_at  INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (ns, key)
  )`);

  // Nettoyage horaire des entrées expirées (délai max dépassé + marge 1h).
  if (!_cleanupScheduled) {
    _cleanupScheduled = true;
    setInterval(() => {
      try {
        db.prepare("DELETE FROM login_throttle WHERE last_failure_at < ?")
          .run(Date.now() - MAX_DELAY_MS - 3_600_000);
      } catch (_) {}
    }, 60 * 60 * 1000).unref();
  }

  const _get  = db.prepare("SELECT failures, last_failure_at FROM login_throttle WHERE ns = ? AND key = ?");
  const _ups  = db.prepare(`
    INSERT INTO login_throttle (ns, key, failures, last_failure_at)
    VALUES (?, ?, 1, ?)
    ON CONFLICT(ns, key) DO UPDATE SET
      failures        = failures + 1,
      last_failure_at = excluded.last_failure_at
  `);
  const _del  = db.prepare("DELETE FROM login_throttle WHERE ns = ? AND key = ?");

  return {
    secondsToWait(key) {
      const row = _get.get(namespace, key);
      if (!row || row.failures === 0) return 0;
      const required = delayFor(row.failures);
      const elapsed  = Date.now() - row.last_failure_at;
      if (elapsed >= required) return 0;
      return Math.ceil((required - elapsed) / 1000);
    },
    recordFailure(key) {
      _ups.run(namespace, key, Date.now());
    },
    recordSuccess(key) {
      _del.run(namespace, key);
    },
  };
}

module.exports = { createThrottle };
