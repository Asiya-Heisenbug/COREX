'use strict';
/**
 * Central configuration. Everything can be overridden with environment
 * variables (or a .env file - see .env.example). Runtime-editable business
 * rules are stored in the MongoDB `gate_pass_settings` collection.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
require('dotenv').config({ path: path.resolve(root, '..', 'campus-db', '.env') });
require('dotenv').config({ path: path.join(root, '.env') });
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

const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

module.exports = {
  root,
  dataDir,
  port: int(process.env.PORT, 3000),
  host: process.env.HOST || '',
  mongoUri: process.env.MONGODB_URI || '',
  mongoDbName: process.env.MONGODB_DB || 'CODEX',
  usersFile: process.env.GATEPASS_USERS_FILE
    ? path.resolve(root, process.env.GATEPASS_USERS_FILE)
    : '',
  jwtSecret: persistentSecret('jwt_secret', process.env.JWT_SECRET),
  qrSecret: persistentSecret('qr_secret', process.env.QR_SECRET),
  tokenTtlHours: int(process.env.TOKEN_TTL_HOURS, 12),
  // Which folder under public/layouts is served at "/"
  layout: process.env.LAYOUT || 'classic',
  // CORS: set to your front-end origin when the layout runs on another dev server
  // (e.g. http://localhost:5173). "*" allows any origin (fine for a college intranet demo).
  corsOrigin: process.env.CORS_ORIGIN || '*',
  institution: process.env.INSTITUTION_NAME || 'Your College',
};
