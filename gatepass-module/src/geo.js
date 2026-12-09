'use strict';
/** Geo maths: distance, circle / polygon containment and fence lookups. */
const { getDb, objectId } = require('./mongo');

const R = 6371000; // earth radius in metres
const rad = (d) => (d * Math.PI) / 180;

function haversine(lat1, lng1, lat2, lng2) {
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** Ray-casting point in polygon. polygon = [[lat,lng], ...] */
function pointInPolygon(lat, lng, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [yi, xi] = polygon[i];
    const [yj, xj] = polygon[j];
    const crosses = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

function parseFence(row) {
  if (!row) return null;
  return {
    id: row._id.toString(),
    name: row.name,
    kind: String(row.kind || 'CAMPUS').toLowerCase(),
    shape: String(row.shape || (row.polygon ? 'POLYGON' : 'CIRCLE')).toLowerCase(),
    center_lat: row.centerLat ?? null,
    center_lng: row.centerLng ?? null,
    radius_m: row.radiusMeters ?? null,
    polygon: Array.isArray(row.polygon) ? row.polygon : null,
    active: !!row.active,
  };
}

/** Is a point inside a single fence? Returns { inside, distance_m } (distance to centre for circles). */
function containsPoint(fence, lat, lng) {
  if (fence.shape === 'polygon' && Array.isArray(fence.polygon) && fence.polygon.length >= 3) {
    return { inside: pointInPolygon(lat, lng, fence.polygon), distance_m: null };
  }
  const d = haversine(lat, lng, fence.center_lat, fence.center_lng);
  return { inside: d <= fence.radius_m, distance_m: Math.round(d) };
}

async function activeFences(kind) {
  const query = { active: true };
  if (kind) query.kind = String(kind).toUpperCase();
  const rows = await getDb().collection('geofences').find(query).toArray();
  return rows.map(parseFence);
}

/**
 * Check a position against the active fences of a kind.
 * If no fence of that kind is configured, `configured` is false and `inside` is null
 * so callers can decide how to behave (we never block people because an admin hasn't set fences up yet).
 */
async function checkPosition(lat, lng, kind = 'campus') {
  const fences = await activeFences(kind);
  if (!fences.length) return { configured: false, inside: null, fence: null, distance_m: null };
  let nearest = null;
  for (const f of fences) {
    const r = containsPoint(f, lat, lng);
    if (r.inside) return { configured: true, inside: true, fence: f, distance_m: r.distance_m };
    if (r.distance_m !== null && (nearest === null || r.distance_m < nearest.distance_m)) nearest = { fence: f, distance_m: r.distance_m };
  }
  return {
    configured: true,
    inside: false,
    fence: nearest ? nearest.fence : fences[0],
    distance_m: nearest ? Math.max(0, nearest.distance_m - nearest.fence.radius_m) : null, // metres outside the boundary
  };
}

module.exports = { haversine, pointInPolygon, containsPoint, activeFences, checkPosition, parseFence };
