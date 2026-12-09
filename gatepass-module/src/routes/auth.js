'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');
const { signSession } = require('../security');
const {
  hydrateUser,
  apiRole,
  isActiveUser,
  passwordHashFor,
  findByEmail,
} = require('../services/mongo-users');
const { audit } = require('../services/audit');
const { wrap, auth, publicUser: safeUser, HttpError, rateLimiter, str } = require('../http');

const r = express.Router();
const limit = rateLimiter({ windowMs: 15 * 60 * 1000, max: 15 });

r.post('/login', limit((req) => `${req.ip}|${String((req.body || {}).email || '').toLowerCase()}`), wrap(async (req, res) => {
  const email = str((req.body || {}).email, { required: true, name: 'Email', max: 200 }).toLowerCase();
  const password = (req.body || {}).password;
  if (typeof password !== 'string' || password.length === 0 || password.length > 200) {
    throw new HttpError(400, 'Password is required');
  }
  const userDocument = await findByEmail(email);
  if (!userDocument) throw new HttpError(401, 'Incorrect email or password');
  if (String(userDocument.status || '').toUpperCase() === 'LOCKED') {
    throw new HttpError(429, 'This account is locked. Contact the administrator.');
  }
  if (!isActiveUser(userDocument)) throw new HttpError(403, 'This account has been disabled. Contact the administrator.');
  if (!apiRole(userDocument.roleName || userDocument.role)) {
    throw new HttpError(403, 'This account does not have a GatePass role.');
  }
  const passwordHash = passwordHashFor(userDocument);
  const validPassword = passwordHash ? await bcrypt.compare(password, passwordHash) : false;
  if (!validPassword) throw new HttpError(401, 'Incorrect email or password');

  const user = await hydrateUser(userDocument);
  await audit(user.id, 'auth.login', 'user', user.id);
  res.json({ token: signSession(user), user: safeUser(user) });
}));

r.get('/me', auth(), wrap((req, res) => res.json({ user: safeUser(req.user) })));

r.post('/change-password', auth(), wrap(() => {
  throw new HttpError(403, 'Change your password in the Campus Operations account system.');
}));

module.exports = r;
