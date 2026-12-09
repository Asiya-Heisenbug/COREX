'use strict';

const express = require('express');
const { getDb } = require('../mongo');
const { wrap, auth, publicUser, HttpError, bad } = require('../http');
const {
  hydrateUser,
  usesJsonUserFile,
  listJsonUsers,
} = require('../services/mongo-users');

const r = express.Router();
const ROLES = ['student', 'faculty', 'hod', 'security', 'admin'];

r.get('/', auth('admin', 'faculty', 'hod'), wrap(async (req, res) => {
  const inactiveOnly = req.query.active === '0' || req.query.active === 'false';
  if (req.user.role === 'admin' && req.query.role && !ROLES.includes(req.query.role)) {
    throw bad('role is not supported');
  }
  if (usesJsonUserFile()) {
    const users = await listJsonUsers({
      requester: req.user,
      role: req.query.role,
      query: req.query.q,
      activeOnly: !inactiveOnly,
    });
    res.json({ items: users.map(publicUser) });
    return;
  }

  const query = {};
  if (req.user.role === 'faculty') {
    query.roleName = 'STUDENT';
    query['studentProfile.mentorId'] = req.user._id;
  } else if (req.user.role === 'hod') {
    query.roleName = 'STUDENT';
    query.departmentId = req.user.departmentId;
  } else if (req.query.role) {
    if (!ROLES.includes(req.query.role)) throw bad('role is not supported');
    const roles = req.query.role === 'admin'
      ? ['SUPER_ADMIN', 'CAMPUS_ADMIN']
      : Object.keys(require('../services/mongo-users').ROLE_NAMES)
        .filter((name) => require('../services/mongo-users').ROLE_NAMES[name] === req.query.role);
    query.roleName = { $in: roles };
  }
  if (req.query.q) {
    const escaped = String(req.query.q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.$or = [
      { name: { $regex: escaped, $options: 'i' } },
      { email: { $regex: escaped, $options: 'i' } },
      { 'studentProfile.rollNo': { $regex: escaped, $options: 'i' } },
    ];
  }
  if (req.query.active === '0' || req.query.active === 'false') query.status = { $ne: 'ACTIVE' };
  else query.status = 'ACTIVE';

  const documents = await getDb().collection('users').find(query)
    .sort({ roleName: 1, name: 1 })
    .limit(500)
    .toArray();
  const users = await Promise.all(documents.map((document) => hydrateUser(document)));
  res.json({ items: users.map(publicUser) });
}));

r.post('/', auth('admin'), wrap(() => {
  throw new HttpError(403, 'Create accounts and assign roles in the Campus Operations account system.');
}));

r.patch('/:id', auth('admin'), wrap(() => {
  throw new HttpError(403, 'Edit accounts and assign mentors in the Campus Operations account system.');
}));

module.exports = r;
