'use strict';

const express = require('express');
const { getDb } = require('../mongo');
const { getSettings } = require('../services/settings');
const { wrap, auth, str, bad } = require('../http');
const svc = require('../services/passes');

const r = express.Router();

r.post('/verify', auth('security', 'admin'), wrap(async (req, res) => {
  const { pass, method, tokenType } = await svc.resolvePass({
    token: req.body && req.body.token,
    pass_no: req.body && req.body.pass_no,
  });
  const evaluation = svc.evaluate(pass, await getSettings(), Date.now(), tokenType);
  res.json({ pass, method, token_type: tokenType, evaluation });
}));

const confirm = wrap(async (req, res) => {
  const body = req.body || {};
  const overrideRequested = body.override_geofence === true;
  if (overrideRequested && !String(body.note || '').trim()) {
    throw bad('A reason is required when overriding the geofence check');
  }
  const out = await svc.confirmMovement({
    token: body.token,
    pass_no: body.pass_no,
  }, req.user, {
    lat: body.lat,
    lng: body.lng,
    accuracy: body.accuracy,
    gate: str(body.gate, { max: 60 }),
    note: str(body.note, { max: 300 }),
    override: overrideRequested ? { note: String(body.note).trim() } : null,
  });
  res.json(out);
});

r.post('/confirm', auth('security', 'admin'), confirm);
r.post('/scan', auth('security', 'admin'), confirm);

r.get('/board', auth('security', 'admin'), wrap(async (req, res) => {
  const items = await svc.liveBoard();
  res.json({ items, overdue: items.filter((item) => item.overdue).length, now: new Date().toISOString() });
}));

r.get('/recent', auth('security', 'admin'), wrap(async (req, res) => {
  const rows = await getDb().collection('gate_passes').aggregate([
    { $unwind: '$movements' },
    { $match: { 'movements.scannedBy': req.user._id } },
    { $sort: { 'movements.at': -1 } },
    { $limit: 20 },
    { $lookup: { from: 'users', localField: 'studentId', foreignField: '_id', as: 'student' } },
    { $unwind: { path: '$student', preserveNullAndEmptyArrays: true } },
    {
      $project: {
        _id: 0,
        id: '$passNo',
        pass_id: { $toString: '$_id' },
        pass_no: '$passNo',
        type: { $toLower: '$movements.type' },
        at: '$movements.at',
        method: { $toLower: '$movements.method' },
        gate: '$movements.gate',
        note: '$movements.note',
        inside_fence: '$movements.insideFence',
        is_late: '$lateReturn',
        student_name: '$student.name',
        reg_no: '$student.studentProfile.rollNo',
      },
    },
  ]).toArray();
  res.json({
    items: rows.map((row) => ({
      ...row,
      at: row.at.toISOString(),
      is_late: row.type === 'return' && !!row.is_late,
      method: row.method === 'qr' ? 'qr' : 'manual',
    })),
  });
}));

module.exports = r;
