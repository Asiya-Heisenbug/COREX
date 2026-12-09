'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const cfg = require('../config');
const { getDb, objectId } = require('../mongo');
const { wrap, auth, bad, notFound } = require('../http');
const { getSettings, saveSettings, API_TO_DB } = require('../services/settings');
const { audit } = require('../services/audit');
const { subscribe, notificationView } = require('../services/notifications');

const notifications = express.Router();

notifications.get('/', auth(), wrap(async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 30, 100);
  const query = { userId: req.user._id };
  if (req.query.unread === '1' || req.query.unread === 'true') query.isRead = false;
  const collection = getDb().collection('notifications');
  const [documents, unread] = await Promise.all([
    collection.find(query).sort({ createdAt: -1 }).limit(limit).toArray(),
    collection.countDocuments({ userId: req.user._id, isRead: false }),
  ]);
  res.json({ items: documents.map(notificationView), unread });
}));

notifications.get('/stream', auth(), (req, res) => subscribe(req.user.id, res));

notifications.post('/read-all', auth(), wrap(async (req, res) => {
  await getDb().collection('notifications').updateMany(
    { userId: req.user._id, isRead: false },
    { $set: { isRead: true } }
  );
  res.json({ ok: true });
}));

notifications.post('/:id/read', auth(), wrap(async (req, res) => {
  const id = objectId(req.params.id);
  if (!id) throw notFound('Notification not found');
  const result = await getDb().collection('notifications').updateOne(
    { _id: id, userId: req.user._id },
    { $set: { isRead: true } }
  );
  if (!result.matchedCount) throw notFound('Notification not found');
  res.json({ ok: true });
}));

const movements = express.Router();

function movementMatch(req) {
  const match = {};
  if (req.user.role === 'student') match.studentId = req.user._id;
  else if (req.user.role === 'faculty' || req.user.role === 'hod') match['approvalStages.approverId'] = req.user._id;
  else if (req.query.student_id) {
    const studentId = objectId(String(req.query.student_id));
    if (!studentId) throw bad('student_id is invalid');
    match.studentId = studentId;
  }
  if (req.query.type === 'exit' || req.query.type === 'return') {
    match['movements.type'] = req.query.type.toUpperCase();
  } else if (req.query.type) throw bad('type must be exit or return');
  if (req.query.from || req.query.to) {
    match['movements.at'] = {};
    if (req.query.from) {
      const from = new Date(req.query.from);
      if (Number.isNaN(from.getTime())) throw bad('from is not a valid date/time');
      match['movements.at'].$gte = from;
    }
    if (req.query.to) {
      const to = new Date(req.query.to);
      if (Number.isNaN(to.getTime())) throw bad('to is not a valid date/time');
      match['movements.at'].$lte = to;
    }
  }
  if (req.query.late === '1') {
    match.lateReturn = true;
    match['movements.type'] = 'RETURN';
  }
  return match;
}

function movementPipeline(req) {
  const match = movementMatch(req);
  const pipeline = [
    { $unwind: '$movements' },
    { $match: match },
    { $lookup: { from: 'users', localField: 'studentId', foreignField: '_id', as: 'student' } },
    { $unwind: { path: '$student', preserveNullAndEmptyArrays: true } },
    { $lookup: { from: 'users', localField: 'movements.scannedBy', foreignField: '_id', as: 'guard' } },
    { $unwind: { path: '$guard', preserveNullAndEmptyArrays: true } },
    { $lookup: { from: 'departments', localField: 'departmentId', foreignField: '_id', as: 'department' } },
    { $unwind: { path: '$department', preserveNullAndEmptyArrays: true } },
  ];
  if (req.query.q) {
    const escaped = String(req.query.q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    pipeline.push({
      $match: {
        $or: [
          { passNo: { $regex: escaped, $options: 'i' } },
          { 'student.name': { $regex: escaped, $options: 'i' } },
          { 'student.studentProfile.rollNo': { $regex: escaped, $options: 'i' } },
        ],
      },
    });
  }
  pipeline.push({
    $project: {
      _id: 0,
      id: { $toString: '$_id' },
      pass_id: { $toString: '$_id' },
      pass_no: '$passNo',
      student_id: { $toString: '$studentId' },
      type: { $toLower: '$movements.type' },
      at: '$movements.at',
      student_name: '$student.name',
      reg_no: '$student.studentProfile.rollNo',
      department: '$department.name',
      department_id: { $toString: '$departmentId' },
      destination: '$destination',
      to_time: '$expectedReturn',
      gate: '$movements.gate',
      method: { $toLower: '$movements.method' },
      guard_name: '$guard.name',
      late_classification: '$lateClassification',
      is_late: { $and: [{ $eq: ['$movements.type', 'RETURN'] }, { $eq: ['$lateReturn', true] }] },
      inside_fence: '$movements.insideFence',
      lat: '$movements.lat',
      lng: '$movements.lng',
      accuracy: '$movements.accuracy',
      note: '$movements.note',
    },
  });
  return pipeline;
}

function movementView(row) {
  return {
    ...row,
    at: row.at.toISOString(),
    to_time: row.to_time ? row.to_time.toISOString() : null,
    method: row.method === 'qr' ? 'qr' : 'manual',
  };
}

movements.get('/', auth(), wrap(async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 500);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const facet = await getDb().collection('gate_passes').aggregate([
    ...movementPipeline(req),
    {
      $facet: {
        items: [{ $sort: { at: -1 } }, { $skip: offset }, { $limit: limit }],
        total: [{ $count: 'count' }],
      },
    },
  ]).toArray();
  const result = facet[0] || { items: [], total: [] };
  res.json({
    items: result.items.map(movementView),
    total: result.total.length ? result.total[0].count : 0,
    limit,
    offset,
  });
}));

movements.get('/export.csv', auth('faculty', 'hod', 'security', 'admin'), wrap(async (req, res) => {
  const rows = await getDb().collection('gate_passes').aggregate([
    ...movementPipeline(req),
    { $sort: { at: -1 } },
    { $limit: 20000 },
  ]).toArray();
  const esc = (value) => (value === null || value === undefined ? '' : `"${String(value).replace(/"/g, '""')}"`);
  const head = ['Time', 'Type', 'Pass No', 'Student', 'Reg No', 'Department', 'Destination', 'Gate', 'Method', 'Guard', 'Late', 'Classification', 'Note'];
  const lines = [head.join(',')].concat(rows.map((row) => [
    row.at.toISOString(), row.type, row.pass_no, row.student_name, row.reg_no,
    row.department, row.destination, row.gate, row.method, row.guard_name,
    row.is_late ? 'yes' : 'no', row.late_classification, row.note,
  ].map(esc).join(',')));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="gate-movements.csv"');
  res.send(lines.join('\n'));
}));

const stats = express.Router();

function roleScope(user) {
  if (user.role === 'student') return { studentId: user._id };
  if (user.role === 'faculty' || user.role === 'hod') return { 'approvalStages.approverId': user._id };
  return {};
}

async function countPasses(query) {
  return getDb().collection('gate_passes').countDocuments(query);
}

async function countMovements(type, since, scope) {
  const pipeline = [
    { $match: scope },
    { $unwind: '$movements' },
    { $match: { 'movements.type': type, 'movements.at': { $gte: since } } },
    { $count: 'count' },
  ];
  const result = await getDb().collection('gate_passes').aggregate(pipeline).toArray();
  return result.length ? result[0].count : 0;
}

stats.get('/', auth(), wrap(async (req, res) => {
  const base = roleScope(req.user);
  const collection = getDb().collection('gate_passes');
  if (req.user.role === 'student') {
    const [pending, approved, out, returned, rejected, lateReturns] = await Promise.all([
      countPasses({ ...base, status: { $regex: '^PENDING' } }),
      countPasses({ ...base, status: 'APPROVED' }),
      countPasses({ ...base, status: { $in: ['OUT', 'OVERDUE'] } }),
      countPasses({ ...base, status: { $in: ['CLOSED', 'RETURNED'] } }),
      countPasses({ ...base, status: 'REJECTED' }),
      countPasses({ ...base, lateReturn: true }),
    ]);
    return res.json({ pending, approved, out, returned, rejected, late_returns: lateReturns });
  }
  const settings = await getSettings();
  const now = new Date();
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const overdueQuery = {
    ...base,
    status: { $in: ['OUT', 'OVERDUE'] },
    expectedReturn: { $lt: new Date(now.getTime() - settings.grace_minutes * 60000) },
  };
  const pendingQuery = { ...base, status: { $regex: '^PENDING' } };
  const [pending, pendingMentor, pendingFaculty, pendingHod, pendingAdmin, approved, outNow, overdue, exits, returns, lateReturns, requests] = await Promise.all([
    countPasses(pendingQuery),
    countPasses({ ...base, status: 'PENDING_MENTOR' }),
    countPasses({ ...base, status: 'PENDING_FACULTY' }),
    countPasses({ ...base, status: 'PENDING_HOD' }),
    countPasses({ ...base, status: { $in: ['PENDING_ADMIN', 'PENDING_CAMPUS_ADMIN'] } }),
    countPasses({ ...base, status: 'APPROVED' }),
    countPasses({ ...base, status: { $in: ['OUT', 'OVERDUE'] } }),
    countPasses(overdueQuery),
    countMovements('EXIT', startOfDay, base),
    countMovements('RETURN', startOfDay, base),
    collection.countDocuments({ ...base, lateReturn: true, actualReturnAt: { $gte: startOfDay } }),
    collection.countDocuments({ ...base, createdAt: { $gte: startOfDay } }),
  ]);
  res.json({
    pending,
    pending_mentor: pendingMentor,
    pending_faculty: pendingFaculty,
    pending_hod: pendingHod,
    pending_admin: pendingAdmin,
    approved,
    out_now: outNow,
    overdue,
    exits_today: exits,
    returns_today: returns,
    late_returns_today: lateReturns,
    requests_today: requests,
  });
}));

const settings = express.Router();
const LEVELS = ['MENTOR', 'FACULTY', 'HOD', 'CAMPUS_ADMIN'];
const CLASSES = ['ON_TIME', 'MINOR_DELAY', 'MODERATE_DELAY', 'MAJOR_DELAY', 'SEVERE_DELAY'];

const EDITABLE = {
  approval_workflow(value) {
    if (!Array.isArray(value) || !value.length || value.some((level) => !LEVELS.includes(level)) || new Set(value).size !== value.length) {
      throw bad('approval_workflow must be a non-empty ordered list of unique approval levels');
    }
    return value;
  },
  late_return_thresholds(value) {
    if (!Array.isArray(value) || !value.length) throw bad('late_return_thresholds must be a non-empty list');
    let previous = -1;
    return value.map((item) => {
      if (!item || !Number.isInteger(item.maxMinutes) || item.maxMinutes < 0 || item.maxMinutes > 10080 ||
        !CLASSES.includes(item.classification) || item.maxMinutes <= previous) {
        throw bad('Each late return threshold needs an increasing maxMinutes and a valid classification');
      }
      previous = item.maxMinutes;
      return { maxMinutes: item.maxMinutes, classification: item.classification };
    });
  },
  max_gps_accuracy_m(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 10 || number > 5000) throw bad('max_gps_accuracy_m must be 10-5000');
    return number;
  },
  return_qr_validity_days(value) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > 365) throw bad('return_qr_validity_days must be 1-365');
    return number;
  },
  max_pass_hours(value) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > 720) throw bad('max_pass_hours must be 1-720');
    return number;
  },
  early_exit_minutes(value) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 0 || number > 240) throw bad('early_exit_minutes must be 0-240');
    return number;
  },
  grace_minutes(value) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 0 || number > 240) throw bad('grace_minutes must be 0-240');
    return number;
  },
  require_gate_geofence(value) {
    if (typeof value !== 'boolean') throw bad('require_gate_geofence must be a boolean');
    return value;
  },
  min_trip_seconds(value) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 0 || number > 3600) throw bad('min_trip_seconds must be 0-3600');
    return number;
  },
  reason_types(value) {
    if (!Array.isArray(value) || !value.length || value.some((item) => typeof item !== 'string' || !item.trim())) {
      throw bad('reason_types must be a non-empty list of text');
    }
    return value.map((item) => item.trim().slice(0, 60));
  },
};

settings.get('/', auth(), wrap(async (req, res) => res.json({ settings: await getSettings() })));
settings.put('/', auth('admin'), wrap(async (req, res) => {
  const values = {};
  for (const [key, value] of Object.entries(req.body || {})) {
    if (!EDITABLE[key] || !API_TO_DB[key]) throw bad(`Unknown setting: ${key}`);
    values[key] = EDITABLE[key](value);
  }
  const updated = await saveSettings(values, req.user.id);
  await audit(req.user.id, 'settings.update', 'settings', null, values);
  res.json({ settings: updated });
}));

const meta = express.Router();
meta.get('/', wrap(async (req, res) => {
  const dir = path.join(cfg.root, 'public', 'layouts');
  const layouts = fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
    .map((entry) => entry.name);
  const currentSettings = await getSettings();
  res.json({
    name: 'Gate Pass Management with Geo-Fencing',
    version: require('../../package.json').version,
    institution: cfg.institution,
    layout: cfg.layout,
    layouts,
    now: new Date().toISOString(),
    roles: ['student', 'faculty', 'hod', 'security', 'admin'],
    reason_types: currentSettings.reason_types,
    approval_workflow: currentSettings.approval_workflow,
    late_return_thresholds: currentSettings.late_return_thresholds,
    require_gate_geofence: currentSettings.require_gate_geofence,
  });
}));

module.exports = { notifications, movements, stats, settings, meta };
