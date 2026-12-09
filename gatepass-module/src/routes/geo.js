'use strict';
const express = require('express');
const { db, audit } = require('../db');
const { wrap, auth, bad, notFound, str, num, lat, lng } = require('../http');
const { checkPosition, parseFence } = require('../geo');
const { processPing, lastStatus } = require('../services/geofencing');

const r = express.Router();

/* ------------------------------ fences ------------------------------ */
/** GET /api/geo/fences - active fences (all signed-in users, the student UI draws them) ; admin can pass ?all=1 */
r.get('/fences', auth(), wrap((req, res) => {
  const all = req.user.role === 'admin' && req.query.all;
  const rows = db.all(`SELECT * FROM geofences ${all ? '' : 'WHERE active = 1'} ORDER BY kind, id`);
  res.json({ items: rows.map(parseFence) });
}));

function readFence(b) {
  const name = str(b.name, { required: true, name: 'Name', max: 80 });
  const kind = b.kind === 'gate' ? 'gate' : 'campus';
  const shape = b.shape === 'polygon' ? 'polygon' : 'circle';
  const out = { name, kind, shape, center_lat: null, center_lng: null, radius_m: null, polygon: null, active: b.active === false ? 0 : 1 };
  if (shape === 'circle') {
    out.center_lat = lat(b.center_lat);
    out.center_lng = lng(b.center_lng);
    out.radius_m = num(b.radius_m, 'radius');
    if (out.radius_m < 5 || out.radius_m > 50000) throw bad('Radius must be between 5 m and 50 km');
  } else {
    let poly = b.polygon;
    if (typeof poly === 'string') { try { poly = JSON.parse(poly); } catch (_) { throw bad('Polygon must be valid JSON: [[lat,lng],...]'); } }
    if (!Array.isArray(poly) || poly.length < 3) throw bad('A polygon needs at least 3 points');
    poly = poly.map((p) => { if (!Array.isArray(p) || p.length < 2) throw bad('Each polygon point must be [lat, lng]'); return [lat(p[0]), lng(p[1])]; });
    out.polygon = JSON.stringify(poly);
  }
  return out;
}

/** POST /api/geo/fences (admin)  circle: {name,kind,shape:"circle",center_lat,center_lng,radius_m}  polygon: {shape:"polygon",polygon:[[lat,lng],...]} */
r.post('/fences', auth('admin'), wrap((req, res) => {
  const f = readFence(req.body || {});
  const info = db.run(
    'INSERT INTO geofences(name,kind,shape,center_lat,center_lng,radius_m,polygon,active) VALUES(?,?,?,?,?,?,?,?)',
    f.name, f.kind, f.shape, f.center_lat, f.center_lng, f.radius_m, f.polygon, f.active
  );
  audit(req.user.id, 'fence.create', 'geofence', info.lastInsertRowid);
  res.status(201).json({ fence: parseFence(db.get('SELECT * FROM geofences WHERE id = ?', info.lastInsertRowid)) });
}));

r.put('/fences/:id', auth('admin'), wrap((req, res) => {
  const id = Number(req.params.id);
  if (!db.get('SELECT 1 FROM geofences WHERE id = ?', id)) throw notFound('Fence not found');
  const f = readFence(req.body || {});
  db.run(
    'UPDATE geofences SET name=?,kind=?,shape=?,center_lat=?,center_lng=?,radius_m=?,polygon=?,active=? WHERE id=?',
    f.name, f.kind, f.shape, f.center_lat, f.center_lng, f.radius_m, f.polygon, f.active, id
  );
  audit(req.user.id, 'fence.update', 'geofence', id);
  res.json({ fence: parseFence(db.get('SELECT * FROM geofences WHERE id = ?', id)) });
}));

r.delete('/fences/:id', auth('admin'), wrap((req, res) => {
  const id = Number(req.params.id);
  const info = db.run('DELETE FROM geofences WHERE id = ?', id);
  if (!info.changes) throw notFound('Fence not found');
  audit(req.user.id, 'fence.delete', 'geofence', id);
  res.json({ ok: true });
}));

/* ------------------------------ positions ------------------------------ */
/** POST /api/geo/check {lat,lng,kind?} - stateless "is this point inside?" (handy for testing a fence) */
r.post('/check', auth(), wrap((req, res) => {
  const pos = checkPosition(lat(req.body.lat), lng(req.body.lng), req.body.kind === 'gate' ? 'gate' : 'campus');
  res.json({ configured: pos.configured, inside: pos.inside, distance_m: pos.distance_m, fence: pos.fence ? { id: pos.fence.id, name: pos.fence.name } : null });
}));

/** POST /api/geo/ping (student) {lat,lng,accuracy} - called every ~30 s by <gp-geo-status> */
r.post('/ping', auth('student'), wrap((req, res) => {
  const accuracy = req.body.accuracy === undefined || req.body.accuracy === null ? NaN : Number(req.body.accuracy);
  res.json(processPing(req.user, { lat: lat(req.body.lat), lng: lng(req.body.lng), accuracy }));
}));

/** GET /api/geo/status (student) - last known state without sending a new ping */
r.get('/status', auth('student'), wrap((req, res) => res.json(lastStatus(req.user.id))));

/** GET /api/geo/trail/:studentId (staff/security/admin) - recent GPS trail for a student who is out */
r.get('/trail/:studentId', auth('staff', 'security', 'admin'), wrap((req, res) => {
  const rows = db.all(
    'SELECT lat,lng,accuracy,inside,at FROM location_pings WHERE student_id = ? ORDER BY id DESC LIMIT 100', Number(req.params.studentId)
  );
  res.json({ items: rows.map((p) => ({ ...p, inside: p.inside === -1 ? null : !!p.inside })).reverse() });
}));

module.exports = r;
