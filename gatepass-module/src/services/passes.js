'use strict';
/**
 * Gate pass workflow
 *
 *   pending --approve--> approved --gate exit scan--> out --gate return scan--> returned
 *      |                    |                          |
 *      +--reject--> rejected +--cancel--> cancelled     +--(late)--> overdue alerts, returned with is_late=1
 *      +--(time passes)--> expired
 *
 * Everything that changes state lives here so routes stay thin and the rules
 * are testable / identical for the web UI, the QR scanner and the jobs.
 */
const { db, getSettings, audit } = require('../db');
const { signQr, verifyQr, randomNonce, randomPassNo } = require('../security');
const { bad, conflict, forbidden, notFound, HttpError } = require('../http');
const { checkPosition } = require('../geo');
const { notify, notifyRoles } = require('./notifications');

const ACTIVE = ['pending', 'approved', 'out'];
const MIN = 60000;

const PASS_SELECT = `
  SELECT p.*, s.name AS student_name, s.reg_no, s.department, s.year, s.hostel,
         s.phone AS student_phone, s.guardian_phone, a.name AS approver_name
  FROM passes p
  JOIN users s ON s.id = p.student_id
  LEFT JOIN users a ON a.id = p.approver_id`;

/** Decorate a DB row with computed fields the UI needs. */
function shape(row, settings = getSettings(), now = Date.now()) {
  if (!row) return null;
  const to = new Date(row.to_time).getTime();
  const overdueAt = to + settings.grace_minutes * MIN;
  const overdue = row.status === 'out' && now > overdueAt;
  return {
    ...row,
    is_late: !!row.is_late,
    overdue,
    minutes_overdue: overdue ? Math.floor((now - to) / MIN) : 0,
    minutes_remaining: row.status === 'out' && !overdue ? Math.max(0, Math.ceil((to - now) / MIN)) : null,
  };
}

function getPass(id) {
  return shape(db.get(`${PASS_SELECT} WHERE p.id = ?`, id));
}
function getPassByNo(passNo) {
  return shape(db.get(`${PASS_SELECT} WHERE p.pass_no = ?`, String(passNo || '').trim().toUpperCase()));
}

/* ------------------------------ listing ------------------------------ */
function listPasses(filters = {}, user) {
  const where = [];
  const args = [];
  if (user.role === 'student') { where.push('p.student_id = ?'); args.push(user.id); }
  else if (filters.student_id) { where.push('p.student_id = ?'); args.push(Number(filters.student_id)); }

  if (filters.status) {
    const list = String(filters.status).split(',').map((s) => s.trim()).filter(Boolean);
    if (list.length) { where.push(`p.status IN (${list.map(() => '?').join(',')})`); args.push(...list); }
  }
  if (filters.from) { where.push('p.from_time >= ?'); args.push(new Date(filters.from).toISOString()); }
  if (filters.to) { where.push('p.from_time <= ?'); args.push(new Date(filters.to).toISOString()); }
  if (filters.q) {
    const like = `%${String(filters.q).trim()}%`;
    where.push('(p.pass_no LIKE ? OR s.name LIKE ? OR s.reg_no LIKE ? OR p.destination LIKE ?)');
    args.push(like, like, like, like);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(parseInt(filters.limit, 10) || 50, 1), 200);
  const offset = Math.max(parseInt(filters.offset, 10) || 0, 0);
  const total = db.get(`SELECT COUNT(*) AS c FROM passes p JOIN users s ON s.id = p.student_id ${w}`, ...args).c;
  const settings = getSettings();
  const items = db
    .all(`${PASS_SELECT} ${w} ORDER BY p.id DESC LIMIT ? OFFSET ?`, ...args, limit, offset)
    .map((r) => shape(r, settings));
  return { items, total, limit, offset };
}

/* ------------------------------ create ------------------------------ */
function createPass(user, body) {
  const settings = getSettings();
  const from = new Date(body.from_time);
  const to = new Date(body.to_time);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw bad('Please choose valid leave and return times');
  if (to <= from) throw bad('Return time must be after the leave time');
  if (to.getTime() < Date.now()) throw bad('Return time is already in the past');
  if (from.getTime() < Date.now() - 10 * MIN) throw bad('Leave time cannot be in the past');
  const hours = (to - from) / 3600000;
  if (hours > settings.max_pass_hours) throw bad(`A pass can be at most ${settings.max_pass_hours} hours long`);

  const reason_type = String(body.reason_type || '').trim();
  if (!reason_type) throw bad('Please choose a reason');
  const reason = body.reason ? String(body.reason).trim().slice(0, 500) : null;
  const destination = body.destination ? String(body.destination).trim().slice(0, 200) : null;
  if (!destination) throw bad('Destination is required');
  if (reason_type === 'Other' && !reason) throw bad('Please describe the reason');

  if (settings.require_on_campus_to_request) {
    const lat = Number(body.lat);
    const lng = Number(body.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw bad('Location is required to request a pass. Please allow GPS access.');
    const pos = checkPosition(lat, lng, 'campus');
    if (pos.configured && !pos.inside) throw new HttpError(422, 'You must be on campus to request a gate pass');
  }

  const existing = db.get(
    `SELECT pass_no, status FROM passes WHERE student_id = ? AND status IN (${ACTIVE.map(() => '?').join(',')}) LIMIT 1`,
    user.id, ...ACTIVE
  );
  if (existing) throw conflict(`You already have an active pass (${existing.pass_no}, ${existing.status}). Finish or cancel it first.`);

  const id = db.tx(() => {
    let passNo = randomPassNo();
    while (db.get('SELECT 1 FROM passes WHERE pass_no = ?', passNo)) passNo = randomPassNo();
    const r = db.run(
      `INSERT INTO passes(pass_no,student_id,reason_type,reason,destination,from_time,to_time,qr_nonce,request_lat,request_lng)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      passNo, user.id, reason_type, reason, destination, from.toISOString(), to.toISOString(), randomNonce(),
      Number.isFinite(Number(body.lat)) ? Number(body.lat) : null,
      Number.isFinite(Number(body.lng)) ? Number(body.lng) : null
    );
    return r.lastInsertRowid;
  });
  const pass = getPass(id);
  audit(user.id, 'pass.create', 'pass', id);
  notifyRoles(['staff', 'admin'], {
    type: 'pass_requested',
    title: 'New gate pass request',
    body: `${user.name}${user.reg_no ? ` (${user.reg_no})` : ''} - ${reason_type}${destination ? ` to ${destination}` : ''}`,
    passId: id,
  });
  notify(user.id, { type: 'pass_submitted', title: 'Request submitted', body: `Pass ${pass.pass_no} is waiting for approval.`, passId: id });
  return pass;
}

/* ----------------------------- approve / reject ----------------------------- */
function decide(passId, approver, action, note) {
  const pass = getPass(passId);
  if (!pass) throw notFound('Pass not found');
  if (pass.status !== 'pending') throw conflict(`This request is already ${pass.status}`);
  if (action === 'reject' && !(note && String(note).trim())) throw bad('Please give a reason for rejecting');
  if (action === 'approve' && new Date(pass.to_time).getTime() < Date.now()) throw conflict('This request has already expired');

  const status = action === 'approve' ? 'approved' : 'rejected';
  db.run(
    `UPDATE passes SET status = ?, approver_id = ?, decision_note = ?, decided_at = ?, qr_nonce = ?, updated_at = ? WHERE id = ? AND status = 'pending'`,
    status, approver.id, note ? String(note).trim().slice(0, 300) : null, new Date().toISOString(), randomNonce(), new Date().toISOString(), passId
  );
  audit(approver.id, `pass.${status}`, 'pass', passId, { note });
  notify(pass.student_id, {
    type: `pass_${status}`,
    title: action === 'approve' ? 'Gate pass approved' : 'Gate pass rejected',
    body: action === 'approve'
      ? `Pass ${pass.pass_no} is approved by ${approver.name}. Show your QR code at the gate.`
      : `Pass ${pass.pass_no} was rejected: ${note}`,
    passId,
  });
  return getPass(passId);
}

function cancel(passId, user) {
  const pass = getPass(passId);
  if (!pass) throw notFound('Pass not found');
  if (pass.student_id !== user.id && user.role !== 'admin') throw forbidden('You can only cancel your own pass');
  if (!['pending', 'approved'].includes(pass.status)) throw conflict(`A pass that is ${pass.status} cannot be cancelled`);
  db.run(`UPDATE passes SET status = 'cancelled', updated_at = ? WHERE id = ?`, new Date().toISOString(), passId);
  audit(user.id, 'pass.cancel', 'pass', passId);
  if (pass.approver_id) {
    notify(pass.approver_id, { type: 'pass_cancelled', title: 'Pass cancelled', body: `${pass.student_name} cancelled ${pass.pass_no}.`, passId });
  }
  return getPass(passId);
}

/* ------------------------------- QR codes ------------------------------- */
function qrToken(pass) {
  return {
    token: signQr({
      passId: pass.id,
      nonce: pass.qr_nonce,
      expiresAt: new Date(new Date(pass.to_time).getTime() + 7 * 24 * 3600 * 1000),
    }),
    expires_at: new Date(new Date(pass.to_time).getTime() + 7 * 24 * 3600 * 1000).toISOString(),
  };
}

/** Resolve whatever a guard typed/scanned (QR token or pass number) into a pass. */
function resolvePass({ token, pass_no }) {
  if (token) {
    const v = verifyQr(token);
    if (!v.ok) throw new HttpError(422, v.reason, { code: 'invalid_qr' });
    const pass = getPass(v.passId);
    if (!pass || pass.qr_nonce !== v.nonce) throw new HttpError(422, 'This QR code is no longer valid (the pass was re-issued)', { code: 'stale_qr' });
    return { pass, method: 'qr' };
  }
  if (pass_no) {
    const pass = getPassByNo(pass_no);
    if (!pass) throw notFound('No pass found with that number');
    return { pass, method: 'manual' };
  }
  throw bad('Scan a QR code or enter a pass number');
}

/* ------------------------- gate decision logic ------------------------- */
/** What would happen if this pass were scanned right now? */
function evaluate(pass, settings = getSettings(), now = Date.now()) {
  const from = new Date(pass.from_time).getTime();
  const to = new Date(pass.to_time).getTime();
  const out = { action: null, ok: false, code: null, reasons: [], late: false, late_minutes: 0, valid_from: new Date(from - settings.early_exit_minutes * MIN).toISOString(), valid_until: pass.to_time };
  switch (pass.status) {
    case 'approved':
      if (now < from - settings.early_exit_minutes * MIN) { out.code = 'too_early'; out.reasons.push('Too early - this pass is not valid yet'); }
      else if (now > to) { out.code = 'ended'; out.reasons.push('This pass\'s time window has ended'); }
      else { out.action = 'exit'; out.ok = true; }
      break;
    case 'out': {
      out.action = 'return';
      out.ok = true;
      out.late_minutes = Math.max(0, Math.floor((now - to) / MIN));
      out.late = now > to + settings.grace_minutes * MIN;
      const sinceExit = pass.exit_at ? (now - new Date(pass.exit_at).getTime()) / 1000 : Infinity;
      if (sinceExit < settings.min_trip_seconds) {
        out.ok = false;
        out.code = 'duplicate_scan';
        out.reasons.push(`Exit was recorded ${Math.max(1, Math.round(sinceExit))} s ago - this looks like a double scan, so no return was recorded`);
      }
      break;
    }
    case 'pending': out.code = 'pending'; out.reasons.push('This pass is still waiting for staff approval'); break;
    case 'rejected': out.code = 'rejected'; out.reasons.push('This pass was rejected'); break;
    case 'cancelled': out.code = 'cancelled'; out.reasons.push('This pass was cancelled by the student'); break;
    case 'returned': out.code = 'used'; out.reasons.push('This pass has already been used - the student has returned'); break;
    case 'expired': out.code = 'expired'; out.reasons.push('This pass expired before it was used'); break;
    default: out.reasons.push('Unknown pass status');
  }
  return out;
}

/** Enforce the optional "guard must physically be at the gate" rule. */
function assertGuardAtGate(settings, lat, lng) {
  if (!settings.require_gate_geofence) return { checked: false };
  const la = Number(lat);
  const ln = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) throw new HttpError(422, 'Location is required to confirm entry/exit. Please allow GPS access on the scanner device.', { code: 'location_required' });
  let pos = checkPosition(la, ln, 'gate');
  if (!pos.configured) pos = checkPosition(la, ln, 'campus');
  if (pos.configured && !pos.inside) throw new HttpError(422, 'The scanner device is not at the gate zone. Move to the gate and try again.', { code: 'not_at_gate' });
  return { checked: pos.configured, inside: pos.inside };
}

/** Perform the exit / return. Throws if the pass is not scannable. */
function confirmMovement({ token, pass_no }, guard, { lat, lng, gate, note } = {}) {
  const settings = getSettings();
  const { pass: found, method } = resolvePass({ token, pass_no });
  assertGuardAtGate(settings, lat, lng);

  const result = db.tx(() => {
    const pass = getPass(found.id); // re-read inside the transaction (prevents double scans)
    const ev = evaluate(pass, settings);
    if (!ev.ok) throw new HttpError(409, ev.reasons[0] || 'This pass cannot be used', { code: ev.code, reasons: ev.reasons, pass });
    const nowIso = new Date().toISOString();
    const la = Number.isFinite(Number(lat)) && lat !== null && lat !== '' ? Number(lat) : null;
    const ln = Number.isFinite(Number(lng)) && lng !== null && lng !== '' ? Number(lng) : null;
    if (ev.action === 'exit') {
      db.run(`UPDATE passes SET status = 'out', exit_at = ?, updated_at = ? WHERE id = ? AND status = 'approved'`, nowIso, nowIso, pass.id);
    } else {
      db.run(
        `UPDATE passes SET status = 'returned', return_at = ?, is_late = ?, late_minutes = ?, updated_at = ? WHERE id = ? AND status = 'out'`,
        nowIso, ev.late ? 1 : 0, ev.late ? ev.late_minutes : 0, nowIso, pass.id
      );
    }
    db.run(
      `INSERT INTO movements(pass_id,student_id,type,at,guard_id,gate,method,lat,lng,note,is_late) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      pass.id, pass.student_id, ev.action, nowIso, guard.id, gate ? String(gate).slice(0, 60) : null, method, la, ln,
      note ? String(note).slice(0, 300) : null, ev.action === 'return' && ev.late ? 1 : 0
    );
    return { evaluation: ev };
  });

  const pass = getPass(found.id);
  const action = result.evaluation.action;
  audit(guard.id, `gate.${action}`, 'pass', pass.id, { method });
  if (action === 'exit') {
    notify(pass.student_id, { type: 'exit_recorded', title: 'You have left campus', body: `Exit recorded for ${pass.pass_no}. Please be back by ${new Date(pass.to_time).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}.`, passId: pass.id });
    if (pass.approver_id) notify(pass.approver_id, { type: 'exit_recorded', title: 'Student left campus', body: `${pass.student_name} exited via the gate (${pass.pass_no}).`, passId: pass.id });
  } else {
    const late = result.evaluation.late;
    notify(pass.student_id, { type: 'return_recorded', title: late ? 'Return recorded (late)' : 'Welcome back', body: late ? `You returned ${result.evaluation.late_minutes} min after your return time.` : `Return recorded for ${pass.pass_no}.`, passId: pass.id });
    if (pass.approver_id) notify(pass.approver_id, { type: late ? 'late_return' : 'return_recorded', title: late ? 'Late return' : 'Student returned', body: `${pass.student_name} returned${late ? ` ${result.evaluation.late_minutes} min late` : ' on time'} (${pass.pass_no}).`, passId: pass.id });
    if (late) notifyRoles(['admin'], { type: 'late_return', title: 'Late return', body: `${pass.student_name} returned ${result.evaluation.late_minutes} min late (${pass.pass_no}).`, passId: pass.id });
  }
  return { action, late: result.evaluation.late, late_minutes: result.evaluation.late_minutes, pass, method };
}

/* ------------------------------ live board ------------------------------ */
function liveBoard() {
  const settings = getSettings();
  const rows = db.all(
    `SELECT p.*, s.name AS student_name, s.reg_no, s.department, s.year, s.hostel,
            s.phone AS student_phone, s.guardian_phone, a.name AS approver_name,
            l.lat AS last_lat, l.lng AS last_lng, l.inside AS last_inside, l.updated_at AS last_seen
     FROM passes p
     JOIN users s ON s.id = p.student_id
     LEFT JOIN users a ON a.id = p.approver_id
     LEFT JOIN student_location l ON l.student_id = p.student_id
     WHERE p.status = 'out'
     ORDER BY p.to_time ASC`
  );
  return rows.map((r) => ({ ...shape(r, settings), last_inside: r.last_inside === null ? null : !!r.last_inside }));
}

module.exports = {
  ACTIVE, PASS_SELECT, shape, getPass, getPassByNo, listPasses, createPass, decide, cancel,
  qrToken, resolvePass, evaluate, confirmMovement, liveBoard, assertGuardAtGate,
};
