'use strict';

const { getDb } = require('../mongo');
const { getSettings } = require('./settings');
const { notify, notifyRoles } = require('./notifications');

async function expireStale(now = new Date()) {
  const passes = await getDb().collection('gate_passes').find({
    status: { $in: ['PENDING', 'PENDING_MENTOR', 'PENDING_FACULTY', 'PENDING_HOD', 'PENDING_ADMIN', 'PENDING_CAMPUS_ADMIN', 'APPROVED'] },
    expectedReturn: { $lt: now },
  }, { projection: { _id: 1, passNo: 1, status: 1, studentId: 1 } }).toArray();
  let expired = 0;
  for (const pass of passes) {
    const result = await getDb().collection('gate_passes').updateOne(
      { _id: pass._id, status: pass.status, expectedReturn: { $lt: now } },
      { $set: { status: 'EXPIRED', updatedAt: now }, $unset: { activeKey: '', approvalStage: '' } }
    );
    if (!result.modifiedCount) continue;
    expired += 1;
    await notify(pass.studentId.toString(), {
      type: 'pass_expired',
      title: 'Gate pass expired',
      body: `${pass.passNo} expired before it could be used.`,
      passId: pass._id.toString(),
    });
  }
  return expired;
}

async function raiseOverdue(now = new Date()) {
  const settings = await getSettings();
  const deadline = new Date(now.getTime() - settings.grace_minutes * 60000);
  const passes = await getDb().collection('gate_passes').find({
    status: { $in: ['OUT', 'OVERDUE'] },
    expectedReturn: { $lt: deadline },
    isOverdue: { $ne: true },
  }).toArray();
  let notified = 0;
  for (const pass of passes) {
    const result = await getDb().collection('gate_passes').updateOne(
      { _id: pass._id, status: pass.status, isOverdue: { $ne: true } },
      { $set: { isOverdue: true, overdueNotifiedAt: now, updatedAt: now } }
    );
    if (!result.modifiedCount) continue;
    notified += 1;
    const minutes = Math.max(0, Math.floor((now.getTime() - pass.expectedReturn.getTime()) / 60000));
    const approverIds = [...new Set((pass.approvalStages || []).map((stage) => stage.approverId.toString()))];
    await Promise.all([
      notify(pass.studentId.toString(), {
        type: 'overdue',
        title: 'You are overdue',
        body: `Your pass ${pass.passNo} is ${minutes} minutes past its expected return time. Please return to campus now.`,
        passId: pass._id.toString(),
      }),
      ...approverIds.map((id) => notify(id, {
        type: 'overdue',
        title: 'Student overdue',
        body: `A student with pass ${pass.passNo} is ${minutes} minutes past the expected return time.`,
        passId: pass._id.toString(),
      })),
      notifyRoles(['security', 'admin'], {
        type: 'overdue',
        title: 'Student overdue',
        body: `Pass ${pass.passNo} is ${minutes} minutes past the expected return time.`,
        passId: pass._id.toString(),
      }),
    ]);
  }
  return notified;
}

async function runOnce(now = new Date()) {
  const [expired, overdue] = await Promise.all([
    expireStale(now),
    raiseOverdue(now),
  ]);
  return { expired, overdue };
}

let timer = null;
function start(intervalMs = 60 * 1000) {
  if (timer) return;
  runOnce().catch((error) => console.error('[jobs] failed:', error));
  timer = setInterval(() => {
    runOnce().catch((error) => console.error('[jobs] failed:', error));
  }, intervalMs);
  timer.unref();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { start, stop, runOnce, expireStale, raiseOverdue };
