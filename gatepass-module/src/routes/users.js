'use strict';
const express = require('express');
const { db, audit } = require('../db');
const { hashPassword } = require('../security');
const { wrap, auth, publicUser, bad, conflict, notFound, str } = require('../http');

const r = express.Router();
const ROLES = ['student', 'staff', 'security', 'admin'];

/** GET /api/users?role=&q=&active=   (admin; staff may list students) */
r.get('/', auth('admin', 'staff'), wrap((req, res) => {
  const where = [];
  const args = [];
  if (req.user.role === 'staff') where.push(`role = 'student'`);
  else if (req.query.role && ROLES.includes(req.query.role)) { where.push('role = ?'); args.push(req.query.role); }
  if (req.query.q) {
    const like = `%${String(req.query.q).trim()}%`;
    where.push('(name LIKE ? OR email LIKE ? OR reg_no LIKE ?)');
    args.push(like, like, like);
  }
  if (req.query.active !== undefined) { where.push('active = ?'); args.push(req.query.active === '0' || req.query.active === 'false' ? 0 : 1); }
  const rows = db.all(`SELECT * FROM users ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY role, name LIMIT 500`, ...args);
  res.json({ items: rows.map(publicUser) });
}));

/** POST /api/users  (admin) */
r.post('/', auth('admin'), wrap((req, res) => {
  const b = req.body || {};
  const role = ROLES.includes(b.role) ? b.role : null;
  if (!role) throw bad(`role must be one of ${ROLES.join(', ')}`);
  const name = str(b.name, { required: true, name: 'Name', max: 120 });
  const email = str(b.email, { required: true, name: 'Email', max: 200 });
  if (!/^\S+@\S+\.\S+$/.test(email)) throw bad('Email is not valid');
  const password = String(b.password || '');
  if (password.length < 8) throw bad('Password must be at least 8 characters');
  if (db.get('SELECT 1 FROM users WHERE email = ?', email)) throw conflict('A user with this email already exists');
  const reg_no = str(b.reg_no, { max: 40 });
  if (role === 'student' && !reg_no) throw bad('Register number is required for students');
  if (reg_no && db.get('SELECT 1 FROM users WHERE reg_no = ?', reg_no)) throw conflict('That register number is already in use');
  const info = db.run(
    `INSERT INTO users(role,name,email,password_hash,reg_no,department,year,hostel,phone,guardian_phone) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    role, name, email, hashPassword(password), reg_no, str(b.department, { max: 80 }), str(b.year, { max: 20 }), str(b.hostel, { max: 80 }), str(b.phone, { max: 30 }), str(b.guardian_phone, { max: 30 })
  );
  audit(req.user.id, 'user.create', 'user', info.lastInsertRowid, { role });
  res.status(201).json({ user: publicUser(db.get('SELECT * FROM users WHERE id = ?', info.lastInsertRowid)) });
}));

/** PATCH /api/users/:id  (admin) - edit profile, enable/disable, reset password */
r.patch('/:id', auth('admin'), wrap((req, res) => {
  const u = db.get('SELECT * FROM users WHERE id = ?', Number(req.params.id));
  if (!u) throw notFound('User not found');
  const b = req.body || {};
  if (b.active === false && u.id === req.user.id) throw bad('You cannot disable your own account');
  const fields = {
    name: b.name !== undefined ? str(b.name, { required: true, max: 120, name: 'Name' }) : u.name,
    department: b.department !== undefined ? str(b.department, { max: 80 }) : u.department,
    year: b.year !== undefined ? str(b.year, { max: 20 }) : u.year,
    hostel: b.hostel !== undefined ? str(b.hostel, { max: 80 }) : u.hostel,
    phone: b.phone !== undefined ? str(b.phone, { max: 30 }) : u.phone,
    guardian_phone: b.guardian_phone !== undefined ? str(b.guardian_phone, { max: 30 }) : u.guardian_phone,
    active: b.active !== undefined ? (b.active ? 1 : 0) : u.active,
    role: b.role !== undefined ? (ROLES.includes(b.role) ? b.role : u.role) : u.role,
  };
  if (u.id === req.user.id && fields.role !== u.role) throw bad('You cannot change your own role');
  db.run(
    'UPDATE users SET name=?,department=?,year=?,hostel=?,phone=?,guardian_phone=?,active=?,role=? WHERE id=?',
    fields.name, fields.department, fields.year, fields.hostel, fields.phone, fields.guardian_phone, fields.active, fields.role, u.id
  );
  if (b.password) {
    if (String(b.password).length < 8) throw bad('Password must be at least 8 characters');
    db.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(b.password), u.id);
  }
  audit(req.user.id, 'user.update', 'user', u.id);
  res.json({ user: publicUser(db.get('SELECT * FROM users WHERE id = ?', u.id)) });
}));

module.exports = r;
