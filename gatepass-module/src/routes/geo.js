'use strict';

const express = require('express');
const { getDb, objectId } = require('../mongo');
const { wrap, auth, bad, notFound, str, num, lat, lng, HttpError } = require('../http');
const { checkPosition, parseFence } = require('../geo');
const { audit } = require('../services/audit');

const r = express.Router();

r.get('/fences', auth(), wrap(async (req, res) => {
  const query = req.user.role === 'admin' && req.query.all ? {} : { active: true };
  const rows = await getDb().collection('geofences').find(query).sort({ kind: 1, name: 1 }).toArray();
  res.json({ items: rows.map(parseFence) });
}));

function readFence(body) {
  const name = str(body.name, { required: true, name: 'Name', max: 80 });
  const kind = body.kind === 'gate' ? 'GATE' : body.kind === 'campus' ? 'CAMPUS' : null;
  if (!kind) throw bad('kind must be campus or gate');
  const shape = body.shape === 'polygon' ? 'POLYGON' : body.shape === 'circle' ? 'CIRCLE' : null;
  if (!shape) throw bad('shape must be circle or polygon');
  const fence = {
    name,
    kind,
    shape,
    active: body.active !== false,
    updatedAt: new Date(),
  };
  if (shape === 'CIRCLE') {
    fence.centerLat = lat(body.center_lat);
    fence.centerLng = lng(body.center_lng);
    fence.radiusMeters = num(body.radius_m, 'radius');
    if (fence.radiusMeters < 5 || fence.radiusMeters > 50000) throw bad('Radius must be between 5 m and 50 km');
  } else {
    let polygon = body.polygon;
    if (typeof polygon === 'string') {
      try {
        polygon = JSON.parse(polygon);
      } catch (_) {
        throw bad('Polygon must be valid JSON: [[lat,lng],...]');
      }
    }
    if (!Array.isArray(polygon) || polygon.length < 3 || polygon.length > 200) {
      throw bad('A polygon needs between 3 and 200 points');
    }
    fence.polygon = polygon.map((point) => {
      if (!Array.isArray(point) || point.length < 2) throw bad('Each polygon point must be [lat, lng]');
      return [lat(point[0]), lng(point[1])];
    });
  }
  return fence;
}

r.post('/fences', auth('admin'), wrap(async (req, res) => {
  const fence = readFence(req.body || {});
  fence.createdAt = fence.updatedAt;
  const result = await getDb().collection('geofences').insertOne(fence);
  const stored = await getDb().collection('geofences').findOne({ _id: result.insertedId });
  await audit(req.user.id, 'fence.create', 'geofence', result.insertedId.toString());
  res.status(201).json({ fence: parseFence(stored) });
}));

r.put('/fences/:id', auth('admin'), wrap(async (req, res) => {
  const id = objectId(req.params.id);
  if (!id) throw bad('Fence id is invalid');
  const fence = readFence(req.body || {});
  const result = await getDb().collection('geofences').updateOne({ _id: id }, { $set: fence });
  if (!result.matchedCount) throw notFound('Fence not found');
  await audit(req.user.id, 'fence.update', 'geofence', id.toString());
  const stored = await getDb().collection('geofences').findOne({ _id: id });
  res.json({ fence: parseFence(stored) });
}));

r.delete('/fences/:id', auth('admin'), wrap(async (req, res) => {
  const id = objectId(req.params.id);
  if (!id) throw bad('Fence id is invalid');
  const result = await getDb().collection('geofences').deleteOne({ _id: id });
  if (!result.deletedCount) throw notFound('Fence not found');
  await audit(req.user.id, 'fence.delete', 'geofence', id.toString());
  res.json({ ok: true });
}));

r.post('/check', auth('admin', 'security'), wrap(async (req, res) => {
  const result = await checkPosition(lat(req.body.lat), lng(req.body.lng), req.body.kind === 'gate' ? 'gate' : 'campus');
  res.json({
    configured: result.configured,
    inside: result.inside,
    distance_m: result.distance_m,
    fence: result.fence ? { id: result.fence.id, name: result.fence.name } : null,
  });
}));

const trackingDisabled = wrap(() => {
  throw new HttpError(410, 'Continuous student location tracking is disabled. GPS is used only during a security gate scan.');
});
r.post('/ping', auth('student'), trackingDisabled);
r.get('/status', auth('student'), trackingDisabled);
r.get('/trail/:studentId', auth('security', 'admin'), trackingDisabled);

module.exports = r;
