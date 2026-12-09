'use strict';
/**
 * GPS geo-fencing for students.
 *
 * The student's browser/app sends periodic location "pings". For each ping we:
 *   1. work out whether the student is inside the campus fence(s),
 *   2. store it, and compare with the previous state to detect a boundary CROSSING:
 *
 *      inside -> outside  and no pass currently "out"
 *            => "left campus without a gate scan"  (alert security + staff)
 *      outside -> inside  while a pass is "out"
 *            => "back on campus, return scan pending" (alert security, remind student)
 *
 * Alerts are rate-limited (30 min per student) and low-accuracy GPS fixes never
 * trigger alerts, to avoid false alarms from GPS jitter near the boundary.
 */
const { db, getSettings } = require('../db');
const { checkPosition } = require('../geo');
const { notify, notifyRoles } = require('./notifications');

const ALERT_COOLDOWN_MS = 30 * 60 * 1000;

function currentPass(studentId) {
  return (
    db.get(`SELECT * FROM passes WHERE student_id = ? AND status = 'out' ORDER BY id DESC LIMIT 1`, studentId) ||
    db.get(`SELECT * FROM passes WHERE student_id = ? AND status = 'approved' AND to_time > ? ORDER BY id DESC LIMIT 1`, studentId, new Date().toISOString()) ||
    null
  );
}

function processPing(student, { lat, lng, accuracy }) {
  const settings = getSettings();
  const now = new Date();
  const nowIso = now.toISOString();
  const pos = checkPosition(lat, lng, 'campus');
  const inside = pos.configured ? pos.inside : null;
  const pass = currentPass(student.id);
  const prev = db.get('SELECT * FROM student_location WHERE student_id = ?', student.id);
  const accurate = !Number.isFinite(accuracy) || accuracy <= settings.max_gps_accuracy_m;

  db.run(
    'INSERT INTO location_pings(student_id,pass_id,lat,lng,accuracy,inside,at) VALUES(?,?,?,?,?,?,?)',
    student.id, pass ? pass.id : null, lat, lng, Number.isFinite(accuracy) ? accuracy : null, inside === null ? -1 : inside ? 1 : 0, nowIso
  );

  const events = [];
  let alertAt = prev ? prev.last_alert_at : null;
  const cooledDown = !alertAt || now - new Date(alertAt) > ALERT_COOLDOWN_MS;

  if (pos.configured && accurate && prev && prev.inside !== null) {
    const wasInside = !!prev.inside;
    if (wasInside && !inside && (!pass || pass.status !== 'out')) {
      // Left campus without being scanned out at the gate
      events.push(pass ? 'left_without_scan' : 'left_without_pass');
      if (cooledDown) {
        const body = pass
          ? `${student.name} appears to have left campus without a gate scan (pass ${pass.pass_no} is approved).`
          : `${student.name}${student.reg_no ? ` (${student.reg_no})` : ''} appears to have left campus WITHOUT an approved gate pass.`;
        notifyRoles(['security', 'staff', 'admin'], { type: 'geofence_breach', title: 'Geo-fence alert: unauthorised exit', body, passId: pass ? pass.id : null });
        notify(student.id, { type: 'geofence_warning', title: 'You have left the campus boundary', body: pass ? 'Please get scanned out at the gate.' : 'You do not have an approved gate pass. Please return to campus or request a pass.', passId: pass ? pass.id : null });
        alertAt = nowIso;
      }
    } else if (!wasInside && inside && pass && pass.status === 'out') {
      events.push('returned_to_campus');
      if (cooledDown) {
        notifyRoles(['security'], { type: 'geofence_return', title: 'Student back on campus', body: `${student.name} is back inside the campus boundary - return scan pending (${pass.pass_no}).`, passId: pass.id });
        notify(student.id, { type: 'geofence_info', title: 'You are back on campus', body: 'Please show your QR code at the gate so your return is recorded.', passId: pass.id });
        alertAt = nowIso;
      }
    }
  }

  db.run(
    `INSERT INTO student_location(student_id,lat,lng,accuracy,inside,updated_at,last_alert_at) VALUES(?,?,?,?,?,?,?)
     ON CONFLICT(student_id) DO UPDATE SET lat=excluded.lat,lng=excluded.lng,accuracy=excluded.accuracy,inside=excluded.inside,updated_at=excluded.updated_at,last_alert_at=excluded.last_alert_at`,
    student.id, lat, lng, Number.isFinite(accuracy) ? accuracy : null, inside === null ? null : inside ? 1 : 0, nowIso, alertAt
  );

  return {
    configured: pos.configured,
    inside,
    distance_m: pos.distance_m,
    fence: pos.fence ? { id: pos.fence.id, name: pos.fence.name } : null,
    accurate,
    events,
    pass: pass ? { id: pass.id, pass_no: pass.pass_no, status: pass.status, to_time: pass.to_time } : null,
    message: !pos.configured
      ? 'No campus boundary has been configured yet.'
      : inside
        ? 'You are inside the campus boundary.'
        : `You are outside the campus boundary${pos.distance_m !== null ? ` (about ${pos.distance_m} m away)` : ''}.`,
    updated_at: nowIso,
  };
}

function lastStatus(studentId) {
  const loc = db.get('SELECT * FROM student_location WHERE student_id = ?', studentId);
  const pass = currentPass(studentId);
  return { location: loc ? { ...loc, inside: loc.inside === null ? null : !!loc.inside } : null, pass: pass ? { id: pass.id, pass_no: pass.pass_no, status: pass.status, to_time: pass.to_time } : null };
}

module.exports = { processPing, lastStatus, currentPass };
