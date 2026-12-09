'use strict';
const express = require('express');
const { db } = require('../db');
const { wrap, auth, str } = require('../http');
const svc = require('../services/passes');

const r = express.Router();

/**
 * POST /api/gate/verify  { token | pass_no }
 * Read-only preview for the guard: who is this, is the pass valid, what will happen (exit or return)?
 */
r.post('/verify', auth('security', 'admin'), wrap((req, res) => {
  const { pass, method } = svc.resolvePass({ token: req.body.token, pass_no: req.body.pass_no });
  res.json({ pass, method, evaluation: svc.evaluate(pass) });
}));

/**
 * POST /api/gate/confirm  { token | pass_no, lat?, lng?, gate?, note? }
 * Records the exit or return (decided automatically from the pass state).
 * /scan is kept as an alias.
 */
const confirm = wrap((req, res) => {
  const b = req.body || {};
  const out = svc.confirmMovement({ token: b.token, pass_no: b.pass_no }, req.user, {
    lat: b.lat, lng: b.lng, gate: str(b.gate, { max: 60 }), note: str(b.note, { max: 300 }),
  });
  res.json(out);
});
r.post('/confirm', auth('security', 'admin'), confirm);
r.post('/scan', auth('security', 'admin'), confirm);

/** GET /api/gate/board - everyone currently outside, with overdue flags and last GPS state */
r.get('/board', auth('security', 'staff', 'admin'), wrap((req, res) => {
  const items = svc.liveBoard();
  res.json({ items, overdue: items.filter((i) => i.overdue).length, now: new Date().toISOString() });
}));

/** GET /api/gate/recent - the guard's last 20 scans */
r.get('/recent', auth('security', 'admin'), wrap((req, res) => {
  const rows = db.all(
    `SELECT m.*, u.name AS student_name, u.reg_no, p.pass_no FROM movements m
     JOIN users u ON u.id = m.student_id JOIN passes p ON p.id = m.pass_id
     WHERE m.guard_id = ? ORDER BY m.id DESC LIMIT 20`, req.user.id
  );
  res.json({ items: rows.map((m) => ({ ...m, is_late: !!m.is_late })) });
}));

module.exports = r;
