'use strict';
/** Notifications, movements log, stats, settings and meta endpoints. */
const express = require('express');
const fs = require('fs');
const path = require('path');
const { db, getSettings, setSetting, audit } = require('../db');
const cfg = require('../config');
const { wrap, auth, bad, notFound } = require('../http');
const { subscribe } = require('../services/notifications');

/* ============================ notifications ============================ */
const notifications = express.Router();

/** GET /api/notifications?unread=1&limit=30 */
notifications.get('/', auth(), wrap((req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 30, 100);
  const only = req.query.unread === '1' || req.query.unread === 'true';
  const items = db.all(
    `SELECT * FROM notifications WHERE user_id = ? ${only ? 'AND read = 0' : ''} ORDER BY id DESC LIMIT ?`, req.user.id, limit
  ).map((n) => ({ ...n, read: !!n.read }));
  const unread = db.get('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read = 0', req.user.id).c;
  res.json({ items, unread });
}));

/** GET /api/notifications/stream?token=...   Server-Sent Events (live push) */
notifications.get('/stream', auth(), (req, res) => subscribe(req.user.id, res));

notifications.post('/read-all', auth(), wrap((req, res) => {
  db.run('UPDATE notifications SET read = 1 WHERE user_id = ?', req.user.id);
  res.json({ ok: true });
}));
notifications.post('/:id/read', auth(), wrap((req, res) => {
  const info = db.run('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?', Number(req.params.id), req.user.id);
  if (!info.changes) throw notFound('Notification not found');
  res.json({ ok: true });
}));

/* ============================== movements ============================== */
const movements = express.Router();

function movementQuery(req) {
  const where = [];
  const args = [];
  if (req.user.role === 'student') { where.push('m.student_id = ?'); args.push(req.user.id); }
  else if (req.query.student_id) { where.push('m.student_id = ?'); args.push(Number(req.query.student_id)); }
  if (req.query.type === 'exit' || req.query.type === 'return') { where.push('m.type = ?'); args.push(req.query.type); }
  if (req.query.from) { where.push('m.at >= ?'); args.push(new Date(req.query.from).toISOString()); }
  if (req.query.to) { where.push('m.at <= ?'); args.push(new Date(req.query.to).toISOString()); }
  if (req.query.late === '1') where.push('m.is_late = 1');
  if (req.query.q) {
    const like = `%${String(req.query.q).trim()}%`;
    where.push('(u.name LIKE ? OR u.reg_no LIKE ? OR p.pass_no LIKE ?)');
    args.push(like, like, like);
  }
  return { w: where.length ? `WHERE ${where.join(' AND ')}` : '', args };
}
const MOVE_SQL = `SELECT m.*, u.name AS student_name, u.reg_no, u.department, p.pass_no, p.destination, p.to_time, g.name AS guard_name
  FROM movements m JOIN users u ON u.id = m.student_id JOIN passes p ON p.id = m.pass_id LEFT JOIN users g ON g.id = m.guard_id`;

/** GET /api/movements?type=exit|return&from=&to=&student_id=&late=1&q=&limit=&offset= */
movements.get('/', auth(), wrap((req, res) => {
  const { w, args } = movementQuery(req);
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 500);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const total = db.get(`SELECT COUNT(*) AS c FROM movements m JOIN users u ON u.id = m.student_id JOIN passes p ON p.id = m.pass_id ${w}`, ...args).c;
  const items = db.all(`${MOVE_SQL} ${w} ORDER BY m.id DESC LIMIT ? OFFSET ?`, ...args, limit, offset).map((m) => ({ ...m, is_late: !!m.is_late }));
  res.json({ items, total, limit, offset });
}));

/** GET /api/movements/export.csv  (same filters; send the Authorization header) */
movements.get('/export.csv', auth('staff', 'security', 'admin'), wrap((req, res) => {
  const { w, args } = movementQuery(req);
  const rows = db.all(`${MOVE_SQL} ${w} ORDER BY m.id DESC LIMIT 20000`, ...args);
  const esc = (v) => (v === null || v === undefined ? '' : `"${String(v).replace(/"/g, '""')}"`);
  const head = ['Time', 'Type', 'Pass No', 'Student', 'Reg No', 'Department', 'Destination', 'Gate', 'Method', 'Guard', 'Late', 'Note'];
  const lines = [head.join(',')].concat(rows.map((m) => [m.at, m.type, m.pass_no, m.student_name, m.reg_no, m.department, m.destination, m.gate, m.method, m.guard_name, m.is_late ? 'yes' : 'no', m.note].map(esc).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="gate-movements.csv"');
  res.send(lines.join('\n'));
}));

/* ================================ stats ================================ */
const stats = express.Router();
/** GET /api/stats - dashboard counters */
stats.get('/', auth(), wrap((req, res) => {
  const s = getSettings();
  const now = Date.now();
  const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
  const since = startOfDay.toISOString();
  if (req.user.role === 'student') {
    const mine = (st) => db.get('SELECT COUNT(*) AS c FROM passes WHERE student_id = ? AND status = ?', req.user.id, st).c;
    return res.json({
      pending: mine('pending'), approved: mine('approved'), out: mine('out'), returned: mine('returned'), rejected: mine('rejected'),
      late_returns: db.get('SELECT COUNT(*) AS c FROM passes WHERE student_id = ? AND is_late = 1', req.user.id).c,
    });
  }
  const outRows = db.all(`SELECT to_time FROM passes WHERE status = 'out'`);
  const overdue = outRows.filter((p) => now > new Date(p.to_time).getTime() + s.grace_minutes * 60000).length;
  res.json({
    pending: db.get(`SELECT COUNT(*) AS c FROM passes WHERE status = 'pending'`).c,
    approved: db.get(`SELECT COUNT(*) AS c FROM passes WHERE status = 'approved'`).c,
    out_now: outRows.length,
    overdue,
    exits_today: db.get(`SELECT COUNT(*) AS c FROM movements WHERE type = 'exit' AND at >= ?`, since).c,
    returns_today: db.get(`SELECT COUNT(*) AS c FROM movements WHERE type = 'return' AND at >= ?`, since).c,
    late_returns_today: db.get(`SELECT COUNT(*) AS c FROM movements WHERE type = 'return' AND is_late = 1 AND at >= ?`, since).c,
    requests_today: db.get('SELECT COUNT(*) AS c FROM passes WHERE created_at >= ?', since).c,
  });
}));

/* =============================== settings =============================== */
const settings = express.Router();
const EDITABLE = {
  grace_minutes: (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 240) throw bad('grace_minutes must be 0-240'); return n; },
  early_exit_minutes: (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 240) throw bad('early_exit_minutes must be 0-240'); return n; },
  max_pass_hours: (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 720) throw bad('max_pass_hours must be 1-720'); return n; },
  require_gate_geofence: (v) => !!v,
  require_on_campus_to_request: (v) => !!v,
  max_gps_accuracy_m: (v) => { const n = Number(v); if (!(n >= 10 && n <= 2000)) throw bad('max_gps_accuracy_m must be 10-2000'); return n; },
  ping_interval_seconds: (v) => { const n = Number(v); if (!(n >= 10 && n <= 600)) throw bad('ping_interval_seconds must be 10-600'); return n; },
  overdue_escalation_minutes: (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 5 || n > 1440) throw bad('overdue_escalation_minutes must be 5-1440'); return n; },
  min_trip_seconds: (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 3600) throw bad('min_trip_seconds must be 0-3600'); return n; },
  reason_types: (v) => {
    if (!Array.isArray(v) || !v.length || v.some((x) => typeof x !== 'string' || !x.trim())) throw bad('reason_types must be a non-empty list of text');
    return v.map((x) => x.trim().slice(0, 60));
  },
};
settings.get('/', auth(), wrap((req, res) => res.json({ settings: getSettings() })));
settings.put('/', auth('admin'), wrap((req, res) => {
  for (const [k, v] of Object.entries(req.body || {})) {
    if (!EDITABLE[k]) throw bad(`Unknown setting: ${k}`);
    setSetting(k, EDITABLE[k](v));
  }
  audit(req.user.id, 'settings.update', 'settings', null, req.body);
  res.json({ settings: getSettings() });
}));

/* ================================= meta ================================= */
const meta = express.Router();
/** GET /api/meta - public: institution name, available layouts, server time (no auth needed so a layout can bootstrap) */
meta.get('/', wrap((req, res) => {
  const dir = path.join(cfg.root, 'public', 'layouts');
  let layouts = [];
  try { layouts = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('_')).map((d) => d.name); } catch (_) { /* none */ }
  const s = getSettings();
  res.json({
    name: 'Gate Pass Management with Geo-Fencing',
    version: require('../../package.json').version,
    institution: cfg.institution,
    layout: cfg.layout,
    layouts,
    now: new Date().toISOString(),
    roles: ['student', 'staff', 'security', 'admin'],
    reason_types: s.reason_types,
    ping_interval_seconds: s.ping_interval_seconds,
    require_on_campus_to_request: s.require_on_campus_to_request,
    require_gate_geofence: s.require_gate_geofence,
  });
}));

module.exports = { notifications, movements, stats, settings, meta };
