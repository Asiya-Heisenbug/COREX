'use strict';
/** Small HTTP helpers: errors, async wrapper, auth middleware, CORS, rate limiting. */
const { db } = require('./db');
const { verifySession } = require('./security');
const cfg = require('./config');

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
const bad = (msg, extra) => new HttpError(400, msg, extra);
const forbidden = (msg = 'You are not allowed to do that') => new HttpError(403, msg);
const notFound = (msg = 'Not found') => new HttpError(404, msg);
const conflict = (msg, extra) => new HttpError(409, msg, extra);

const wrap = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res, next)).catch(next);

function publicUser(u) {
  if (!u) return null;
  const { password_hash, ...rest } = u; // eslint-disable-line no-unused-vars
  return rest;
}

/** Attach req.user (or 401). Pass roles to restrict: auth('staff','admin'). */
function auth(...roles) {
  return (req, res, next) => {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : req.query.token; // ?token= only for SSE/EventSource
    const payload = verifySession(token);
    if (!payload) return next(new HttpError(401, 'Please sign in'));
    const user = db.get('SELECT * FROM users WHERE id = ?', payload.sub);
    if (!user || !user.active) return next(new HttpError(401, 'Account is disabled or no longer exists'));
    if (roles.length && !roles.includes(user.role)) return next(forbidden(`This action needs one of: ${roles.join(', ')}`));
    req.user = user;
    next();
  };
}

function cors(req, res, next) {
  const origin = req.headers.origin;
  if (cfg.corsOrigin === '*') {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (origin && cfg.corsOrigin.split(',').map((s) => s.trim()).includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
}

/** Tiny in-memory sliding-window limiter (per key). */
function rateLimiter({ windowMs, max }) {
  const hits = new Map();
  return (keyFn) => (req, res, next) => {
    const key = keyFn(req);
    const now = Date.now();
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) return next(new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.'));
    arr.push(now);
    hits.set(key, arr);
    next();
  };
}

function errorHandler(err, req, res, _next) { // eslint-disable-line no-unused-vars
  const status = err.status || 500;
  if (status >= 500) console.error('[error]', err);
  res.status(status).json({ error: status >= 500 ? 'Internal server error' : err.message, ...(err.extra || {}) });
}

/* ------------------------- tiny validators ------------------------- */
const str = (v, { max = 500, required = false, name = 'value' } = {}) => {
  const s = v === undefined || v === null ? '' : String(v).trim();
  if (required && !s) throw bad(`${name} is required`);
  if (s.length > max) throw bad(`${name} is too long (max ${max} characters)`);
  return s || null;
};
const num = (v, name = 'value') => {
  const n = Number(v);
  if (v === undefined || v === null || v === '' || !Number.isFinite(n)) throw bad(`${name} must be a number`);
  return n;
};
const iso = (v, name = 'date') => {
  const d = new Date(v);
  if (!v || Number.isNaN(d.getTime())) throw bad(`${name} is not a valid date/time`);
  return d.toISOString();
};
const lat = (v) => { const n = num(v, 'latitude'); if (n < -90 || n > 90) throw bad('latitude out of range'); return n; };
const lng = (v) => { const n = num(v, 'longitude'); if (n < -180 || n > 180) throw bad('longitude out of range'); return n; };

module.exports = { HttpError, bad, forbidden, notFound, conflict, wrap, publicUser, auth, cors, rateLimiter, errorHandler, str, num, iso, lat, lng };
