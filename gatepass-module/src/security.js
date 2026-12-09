'use strict';
/**
 * Auth + signing primitives built on Node's crypto (no extra dependencies):
 *  - scrypt password hashing
 *  - HS256 JWT-style session tokens
 *  - HMAC-signed QR tokens (tamper-proof, no DB lookup needed to detect forgery)
 */
const crypto = require('crypto');
const cfg = require('./config');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(s, 'base64url');

/* ----------------------------- passwords ----------------------------- */
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(password, stored) {
  try {
    const [algo, saltHex, hashHex] = String(stored).split('$');
    if (algo !== 'scrypt') return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length);
    return crypto.timingSafeEqual(expected, actual);
  } catch (_) {
    return false;
  }
}

function verifyWerkzeugPassword(password, stored) {
  try {
    const [method, salt, hashHex] = String(stored).split('$');
    const expected = Buffer.from(hashHex, 'hex');
    if (!expected.length) return false;
    let actual;
    if (method.startsWith('scrypt:')) {
      const [, n, r, p] = method.split(':');
      actual = crypto.scryptSync(String(password), salt, expected.length, {
        N: Number(n),
        r: Number(r),
        p: Number(p),
        maxmem: 128 * 1024 * 1024,
      });
    } else if (method.startsWith('pbkdf2:')) {
      const [, digest, iterations] = method.split(':');
      actual = crypto.pbkdf2Sync(String(password), salt, Number(iterations), expected.length, digest);
    } else {
      return false;
    }
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (_) {
    return false;
  }
}

/* ------------------------------ signing ------------------------------ */
function sign(data, secret) {
  return b64u(crypto.createHmac('sha256', secret).update(data).digest());
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/* --------------------------- session tokens --------------------------- */
function signSession(user) {
  const payload = {
    sub: user.id,
    role: user.role,
    exp: Math.floor(Date.now() / 1000) + cfg.tokenTtlHours * 3600,
  };
  const body = b64u(JSON.stringify(payload));
  return `${body}.${sign(body, cfg.jwtSecret)}`;
}
function verifySession(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  if (!safeEqual(sig, sign(body, cfg.jwtSecret))) return null;
  try {
    const payload = JSON.parse(fromB64u(body).toString('utf8'));
    if (!payload.exp || payload.exp < Date.now() / 1000) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

/* ------------------------------ QR tokens ------------------------------ */
// Compact payload: GP1.<base64url(json)>.<sig>   json = { p: passId, n: nonce, e: expiryEpoch }
function signQr({ passId, nonce, expiresAt }) {
  const body = b64u(JSON.stringify({ p: passId, n: nonce, e: Math.floor(new Date(expiresAt).getTime() / 1000) }));
  return `GP1.${body}.${sign(`GP1.${body}`, cfg.qrSecret)}`;
}
function verifyQr(token) {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'GP1') return { ok: false, reason: 'Not a valid gate pass QR code' };
  if (!safeEqual(parts[2], sign(`GP1.${parts[1]}`, cfg.qrSecret))) return { ok: false, reason: 'QR code signature is invalid (possible forgery)' };
  try {
    const p = JSON.parse(fromB64u(parts[1]).toString('utf8'));
    if (p.e && p.e < Date.now() / 1000) return { ok: false, reason: 'QR code has expired' };
    return { ok: true, passId: p.p, nonce: p.n };
  } catch (_) {
    return { ok: false, reason: 'QR code is unreadable' };
  }
}

function randomQrToken() {
  return `GP2.${crypto.randomBytes(32).toString('base64url')}`;
}

function hashQrToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function encryptQrToken(token) {
  const key = crypto.createHash('sha256').update(cfg.qrSecret).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(token), 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url')).join('.');
}

function decryptQrToken(value) {
  const [iv, tag, encrypted] = String(value).split('.').map((part) => Buffer.from(part, 'base64url'));
  if (!iv || !tag || !encrypted || iv.length !== 12 || tag.length !== 16) {
    throw new Error('Stored QR token could not be decrypted');
  }
  const key = crypto.createHash('sha256').update(cfg.qrSecret).digest();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

const randomNonce = () => crypto.randomBytes(12).toString('hex');
const randomPassNo = () => {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `GP-${ymd}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
};

module.exports = {
  hashPassword, verifyPassword, verifyWerkzeugPassword, signSession, verifySession,
  signQr, verifyQr, randomQrToken, hashQrToken, encryptQrToken, decryptQrToken,
  randomNonce, randomPassNo,
};
