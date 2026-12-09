'use strict';
/**
 * Background jobs (run every minute while the server is up):
 *  - expire pending/approved passes whose time window has passed
 *  - raise OVERDUE alerts for students still "out" after return time + grace
 *      level 1: student, approver, security, staff
 *      level 2 (after `overdue_escalation_minutes` more): + admin
 *  - prune old location pings
 */
const { db, getSettings } = require('../db');
const { notify, notifyRoles } = require('./notifications');

const MIN = 60000;

function expireStale(now = new Date()) {
  const rows = db.all(`SELECT id, student_id, pass_no, status FROM passes WHERE status IN ('pending','approved') AND to_time < ?`, now.toISOString());
  for (const p of rows) {
    db.run(`UPDATE passes SET status = 'expired', updated_at = ? WHERE id = ? AND status IN ('pending','approved')`, now.toISOString(), p.id);
    notify(p.student_id, {
      type: 'pass_expired',
      title: 'Gate pass expired',
      body: `${p.pass_no} expired ${p.status === 'pending' ? 'before it was approved' : 'unused'}.`,
      passId: p.id,
    });
  }
  return rows.length;
}

function raiseOverdue(now = new Date()) {
  const s = getSettings();
  let count = 0;
  const outPasses = db.all(
    `SELECT p.*, u.name AS student_name, u.reg_no FROM passes p JOIN users u ON u.id = p.student_id WHERE p.status = 'out'`
  );
  for (const p of outPasses) {
    const minsLate = Math.floor((now.getTime() - new Date(p.to_time).getTime()) / MIN);
    if (minsLate <= s.grace_minutes) continue;
    const who = `${p.student_name}${p.reg_no ? ` (${p.reg_no})` : ''}`;
    if (p.overdue_level < 1) {
      db.run('UPDATE passes SET overdue_level = 1 WHERE id = ?', p.id);
      notify(p.student_id, { type: 'overdue', title: 'You are overdue', body: `Your pass ${p.pass_no} return time has passed. Please return to campus now.`, passId: p.id });
      if (p.approver_id) notify(p.approver_id, { type: 'overdue', title: 'Student overdue', body: `${who} has not returned (${minsLate} min late).`, passId: p.id });
      notifyRoles(['security', 'staff'], { type: 'overdue', title: 'Student overdue', body: `${who} has not returned (${minsLate} min late) - ${p.pass_no}.`, passId: p.id }, p.approver_id);
      count++;
    } else if (p.overdue_level < 2 && minsLate >= s.grace_minutes + s.overdue_escalation_minutes) {
      db.run('UPDATE passes SET overdue_level = 2 WHERE id = ?', p.id);
      notifyRoles(['admin', 'security'], { type: 'overdue_escalation', title: 'ESCALATION: student still outside', body: `${who} is ${minsLate} min overdue (${p.pass_no}). Guardian phone: ${p.guardian_phone || 'n/a'}.`, passId: p.id });
      count++;
    }
  }
  return count;
}

function pruneOldPings(days = 30) {
  const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
  return db.run('DELETE FROM location_pings WHERE at < ?', cutoff).changes;
}

function runOnce() {
  try {
    return { expired: expireStale(), overdue: raiseOverdue(), pruned: pruneOldPings() };
  } catch (e) {
    console.error('[jobs] failed:', e);
    return null;
  }
}

let timer = null;
function start(intervalMs = 60 * 1000) {
  if (timer) return;
  runOnce();
  timer = setInterval(runOnce, intervalMs);
  timer.unref();
}
function stop() { if (timer) clearInterval(timer); timer = null; }

module.exports = { start, stop, runOnce, expireStale, raiseOverdue, pruneOldPings };
