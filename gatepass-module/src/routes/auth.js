'use strict';
const express = require('express');
const { db, audit } = require('../db');
const { hashPassword, verifyPassword, signSession } = require('../security');
const { wrap, auth, publicUser, bad, HttpError, rateLimiter, str } = require('../http');

const r = express.Router();
const limit = rateLimiter({ windowMs: 15 * 60 * 1000, max: 15 });

/** POST /api/auth/login  { email, password }  ->  { token, user } */
r.post('/login', limit((req) => `${req.ip}|${String(req.body.email || '').toLowerCase()}`), wrap((req, res) => {
  const email = str(req.body.email, { required: true, name: 'Email', max: 200 });
  const password = str(req.body.password, { required: true, name: 'Password', max: 200 });
  const user = db.get('SELECT * FROM users WHERE email = ?', email);
  if (!user || !verifyPassword(password, user.password_hash)) throw new HttpError(401, 'Incorrect email or password');
  if (!user.active) throw new HttpError(403, 'This account has been disabled. Contact the administrator.');
  audit(user.id, 'auth.login', 'user', user.id);
  res.json({ token: signSession(user), user: publicUser(user) });
}));

/** GET /api/auth/me */
r.get('/me', auth(), wrap((req, res) => res.json({ user: publicUser(req.user) })));

/** POST /api/auth/change-password { current, next } */
r.post('/change-password', auth(), wrap((req, res) => {
  const { current, next } = req.body || {};
  if (!verifyPassword(current || '', req.user.password_hash)) throw bad('Current password is incorrect');
  if (!next || String(next).length < 8) throw bad('New password must be at least 8 characters');
  db.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(next), req.user.id);
  audit(req.user.id, 'auth.change_password', 'user', req.user.id);
  res.json({ ok: true });
}));

module.exports = r;
