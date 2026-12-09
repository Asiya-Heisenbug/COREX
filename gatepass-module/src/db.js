'use strict';
/**
 * SQLite access with a tiny adapter so the project works with either:
 *   1. better-sqlite3 (fast, installed by `npm install`), or
 *   2. the built-in node:sqlite (Node >= 22.5) if the native module could not be built.
 * Force a driver with DB_DRIVER=better-sqlite3 | node-sqlite.
 */
const fs = require('fs');
const path = require('path');
const cfg = require('./config');

fs.mkdirSync(path.dirname(cfg.dbPath), { recursive: true });

let raw;
let driver;
(function open() {
  const want = process.env.DB_DRIVER;
  if (want !== 'node-sqlite') {
    try {
      const Better = require('better-sqlite3');
      raw = new Better(cfg.dbPath);
      driver = 'better-sqlite3';
      return;
    } catch (e) {
      if (want === 'better-sqlite3') throw e;
    }
  }
  // eslint-disable-next-line global-require
  const { DatabaseSync } = require('node:sqlite');
  raw = new DatabaseSync(cfg.dbPath);
  driver = 'node:sqlite';
})();

const plain = (row) => (row ? Object.assign({}, row) : null);

// Booleans / undefined are not bindable in every driver; normalise.
const norm = (args) => args.map((a) => (a === undefined ? null : typeof a === 'boolean' ? (a ? 1 : 0) : a));

const db = {
  driver,
  prepare(sql) {
    const st = raw.prepare(sql);
    return {
      run: (...a) => {
        const r = st.run(...norm(a));
        return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
      },
      get: (...a) => plain(st.get(...norm(a))),
      all: (...a) => st.all(...norm(a)).map(plain),
    };
  },
  exec: (sql) => raw.exec(sql),
  get: (sql, ...a) => db.prepare(sql).get(...a),
  all: (sql, ...a) => db.prepare(sql).all(...a),
  run: (sql, ...a) => db.prepare(sql).run(...a),
  /** Run fn inside a transaction (sync). */
  tx(fn) {
    raw.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      raw.exec('COMMIT');
      return r;
    } catch (e) {
      try { raw.exec('ROLLBACK'); } catch (_) { /* ignore */ }
      throw e;
    }
  },
};

raw.exec('PRAGMA journal_mode = WAL;');
raw.exec('PRAGMA foreign_keys = ON;');
raw.exec('PRAGMA busy_timeout = 5000;');

raw.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  role          TEXT NOT NULL CHECK (role IN ('student','staff','security','admin')),
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  reg_no        TEXT UNIQUE,
  department    TEXT,
  year          TEXT,
  hostel        TEXT,
  phone         TEXT,
  guardian_phone TEXT,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS passes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  pass_no        TEXT NOT NULL UNIQUE,
  student_id     INTEGER NOT NULL REFERENCES users(id),
  reason_type    TEXT NOT NULL,
  reason         TEXT,
  destination    TEXT,
  from_time      TEXT NOT NULL,
  to_time        TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','approved','rejected','cancelled','out','returned','expired')),
  approver_id    INTEGER REFERENCES users(id),
  decision_note  TEXT,
  decided_at     TEXT,
  qr_nonce       TEXT NOT NULL,
  exit_at        TEXT,
  return_at      TEXT,
  is_late        INTEGER NOT NULL DEFAULT 0,
  late_minutes   INTEGER NOT NULL DEFAULT 0,
  overdue_level  INTEGER NOT NULL DEFAULT 0,
  request_lat    REAL,
  request_lng    REAL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_passes_student ON passes(student_id, status);
CREATE INDEX IF NOT EXISTS idx_passes_status  ON passes(status);

CREATE TABLE IF NOT EXISTS movements (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  pass_id    INTEGER NOT NULL REFERENCES passes(id),
  student_id INTEGER NOT NULL REFERENCES users(id),
  type       TEXT NOT NULL CHECK (type IN ('exit','return')),
  at         TEXT NOT NULL,
  guard_id   INTEGER REFERENCES users(id),
  gate       TEXT,
  method     TEXT NOT NULL DEFAULT 'qr',
  lat        REAL,
  lng        REAL,
  note       TEXT,
  is_late    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_movements_at ON movements(at);
CREATE INDEX IF NOT EXISTS idx_movements_student ON movements(student_id);

CREATE TABLE IF NOT EXISTS geofences (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'campus' CHECK (kind IN ('campus','gate')),
  shape      TEXT NOT NULL DEFAULT 'circle' CHECK (shape IN ('circle','polygon')),
  center_lat REAL,
  center_lng REAL,
  radius_m   REAL,
  polygon    TEXT,
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS location_pings (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL REFERENCES users(id),
  pass_id    INTEGER REFERENCES passes(id),
  lat        REAL NOT NULL,
  lng        REAL NOT NULL,
  accuracy   REAL,
  inside     INTEGER NOT NULL,
  at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pings_student ON location_pings(student_id, at);

CREATE TABLE IF NOT EXISTS student_location (
  student_id      INTEGER PRIMARY KEY REFERENCES users(id),
  lat             REAL,
  lng             REAL,
  accuracy        REAL,
  inside          INTEGER,
  updated_at      TEXT,
  last_alert_at   TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  type       TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT,
  pass_id    INTEGER,
  read       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read, id);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id  INTEGER,
  action    TEXT NOT NULL,
  entity    TEXT,
  entity_id INTEGER,
  meta      TEXT,
  at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
`);

/* ---------- settings helpers (DB overrides config defaults) ---------- */
function getSettings() {
  const out = { ...cfg.defaults };
  for (const r of db.all('SELECT key, value FROM settings')) {
    try { out[r.key] = JSON.parse(r.value); } catch (_) { out[r.key] = r.value; }
  }
  return out;
}
function setSetting(key, value) {
  db.run(
    'INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    key,
    JSON.stringify(value)
  );
}
function audit(actorId, action, entity, entityId, meta) {
  try {
    db.run(
      'INSERT INTO audit_log(actor_id,action,entity,entity_id,meta) VALUES(?,?,?,?,?)',
      actorId || null, action, entity || null, entityId || null, meta ? JSON.stringify(meta) : null
    );
  } catch (_) { /* never break a request because of audit */ }
}

module.exports = { db, getSettings, setSetting, audit };
