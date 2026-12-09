'use strict';
const express = require('express');
const QRCode = require('qrcode');
const { wrap, auth, forbidden, notFound, conflict } = require('../http');
const svc = require('../services/passes');

const r = express.Router();

/** POST /api/passes  (student)  { reason_type, reason, destination, from_time, to_time, lat?, lng? } */
r.post('/', auth('student'), wrap((req, res) => {
  res.status(201).json({ pass: svc.createPass(req.user, req.body || {}) });
}));

/** GET /api/passes?status=pending,approved&q=&from=&to=&student_id=&limit=&offset=
 *  Students automatically only see their own passes. */
r.get('/', auth(), wrap((req, res) => res.json(svc.listPasses(req.query, req.user))));

/** GET /api/passes/queue  (staff/admin) - pending approvals, oldest first */
r.get('/queue', auth('staff', 'admin'), wrap((req, res) => {
  const out = svc.listPasses({ status: 'pending', limit: 200 }, req.user);
  out.items.sort((a, b) => a.id - b.id);
  res.json(out);
}));

/** GET /api/passes/mine/active - the student's current pass (pending/approved/out) or null */
r.get('/mine/active', auth('student'), wrap((req, res) => {
  const { items } = svc.listPasses({ status: svc.ACTIVE.join(','), limit: 1 }, req.user);
  res.json({ pass: items[0] || null });
}));

function loadVisible(req) {
  const pass = svc.getPass(Number(req.params.id));
  if (!pass) throw notFound('Pass not found');
  if (req.user.role === 'student' && pass.student_id !== req.user.id) throw forbidden('This is not your pass');
  return pass;
}

/** GET /api/passes/:id */
r.get('/:id', auth(), wrap((req, res) => {
  const pass = loadVisible(req);
  res.json({ pass, evaluation: svc.evaluate(pass) });
}));

/** POST /api/passes/:id/approve | reject   { note }  (staff/admin) */
r.post('/:id/approve', auth('staff', 'admin'), wrap((req, res) => {
  res.json({ pass: svc.decide(Number(req.params.id), req.user, 'approve', req.body && req.body.note) });
}));
r.post('/:id/reject', auth('staff', 'admin'), wrap((req, res) => {
  res.json({ pass: svc.decide(Number(req.params.id), req.user, 'reject', req.body && req.body.note) });
}));

/** POST /api/passes/:id/cancel  (owner) */
r.post('/:id/cancel', auth('student', 'admin'), wrap((req, res) => {
  res.json({ pass: svc.cancel(Number(req.params.id), req.user) });
}));

/** GET /api/passes/:id/qr  (owner) -> { token, svg, data_url, expires_at, pass } */
r.get('/:id/qr', auth('student', 'admin'), wrap(async (req, res) => {
  const pass = loadVisible(req);
  if (!['approved', 'out'].includes(pass.status)) throw conflict(`No QR code is available while the pass is ${pass.status}`);
  const { token, expires_at } = svc.qrToken(pass);
  const opts = { errorCorrectionLevel: 'M', margin: 1, width: 320 };
  const [svg, data_url] = await Promise.all([QRCode.toString(token, { ...opts, type: 'svg' }), QRCode.toDataURL(token, opts)]);
  res.json({ token, svg, data_url, expires_at, pass });
}));

module.exports = r;
