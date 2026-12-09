'use strict';
/**
 * Central configuration. Everything can be overridden with environment
 * variables (or a .env file - see .env.example). Runtime-editable business
 * rules (grace minutes, max pass length, ...) live in the `settings` table and
 * are edited by an admin from the UI; the values here are only their defaults.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Tiny .env loader (no dependency)
try {
  const envFile = path.join(__dirname, '..', '.env');
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
      if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    }
  }
} catch (_) { /* ignore */ }

const root = path.join(__dirname, '..');
const dataDir = path.resolve(root, process.env.DATA_DIR || 'data');
fs.mkdirSync(dataDir, { recursive: true });

// Secrets: use env if provided, otherwise generate once and persist so that
// restarting the server does not log everybody out / invalidate printed QR codes.
function persistentSecret(name, envValue) {
  if (envValue) return envValue;
  const file = path.join(dataDir, `.${name}`);
  try {
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
    const s = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(file, s, { mode: 0o600 });
    return s;
  } catch (_) {
    return crypto.randomBytes(48).toString('hex');
  }
}

const bool = (v, d) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(String(v)));
const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

module.exports = {
  root,
  dataDir,
  port: int(process.env.PORT, 3000),
  dbPath: path.resolve(root, process.env.DB_PATH || path.join(dataDir, 'gatepass.db')),
  jwtSecret: persistentSecret('jwt_secret', process.env.JWT_SECRET),
  qrSecret: persistentSecret('qr_secret', process.env.QR_SECRET),
  tokenTtlHours: int(process.env.TOKEN_TTL_HOURS, 12),
  // Which folder under public/layouts is served at "/"
  layout: process.env.LAYOUT || 'classic',
  // CORS: set to your front-end origin when the layout runs on another dev server
  // (e.g. http://localhost:5173). "*" allows any origin (fine for a college intranet demo).
  corsOrigin: process.env.CORS_ORIGIN || '*',
  institution: process.env.INSTITUTION_NAME || 'Your College',
  // Default business rules (admin can change these at runtime)
  defaults: {
    grace_minutes: int(process.env.GRACE_MINUTES, 10), // lateness allowed before a pass is "overdue"
    early_exit_minutes: int(process.env.EARLY_EXIT_MINUTES, 15), // can leave this much before from_time
    max_pass_hours: int(process.env.MAX_PASS_HOURS, 72),
    require_gate_geofence: bool(process.env.REQUIRE_GATE_GEOFENCE, false), // guard device must be inside a gate/campus fence to confirm
    require_on_campus_to_request: bool(process.env.REQUIRE_ON_CAMPUS_TO_REQUEST, false),
    max_gps_accuracy_m: int(process.env.MAX_GPS_ACCURACY_M, 150), // ignore worse fixes for breach alerts
    ping_interval_seconds: int(process.env.PING_INTERVAL_SECONDS, 30),
    overdue_escalation_minutes: int(process.env.OVERDUE_ESCALATION_MINUTES, 60),
    // A second scan sooner than this after the exit scan is treated as an accidental double-scan, not a return.
    min_trip_seconds: int(process.env.MIN_TRIP_SECONDS, 60),
    reason_types: ['Medical', 'Home visit', 'Personal / Shopping', 'Internship / Interview', 'Event / Competition', 'Other'],
  },
};
