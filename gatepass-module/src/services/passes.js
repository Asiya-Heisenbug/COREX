'use strict';

const { getDb, objectId } = require('../mongo');
const {
  randomPassNo, randomQrToken, hashQrToken, encryptQrToken, decryptQrToken,
} = require('../security');
const { bad, conflict, forbidden, notFound, HttpError } = require('../http');
const { checkPosition } = require('../geo');
const { getSettings } = require('./settings');
const { notify, notifyRoles } = require('./notifications');
const { audit } = require('./audit');

const ACTIVE_PUBLIC = ['PENDING', 'PENDING_MENTOR', 'PENDING_FACULTY', 'PENDING_HOD', 'PENDING_ADMIN', 'PENDING_CAMPUS_ADMIN', 'APPROVED', 'OUT', 'EXITED', 'OVERDUE'];
const MIN = 60000;
const statusForLevel = {
  MENTOR: 'PENDING_MENTOR',
  FACULTY: 'PENDING_FACULTY',
  HOD: 'PENDING_HOD',
  CAMPUS_ADMIN: 'PENDING_ADMIN',
};

function statusOf(document) {
  if (document.status === 'PENDING' && document.approvalStage) {
    return statusForLevel[String(document.approvalStage).toUpperCase()] || 'PENDING_MENTOR';
  }
  if (document.status === 'EXITED') return 'OUT';
  if (document.status === 'RETURNED') return 'CLOSED';
  return document.status;
}

function iso(value) {
  return value instanceof Date ? value.toISOString() : value || null;
}

async function shape(document, settings, now = Date.now()) {
  if (!document) return null;
  const database = getDb();
  const ids = [
    document.studentId,
    ...(document.approvalStages || []).map((stage) => stage.approverId),
    ...(document.approvals || []).map((approval) => approval.byUserId),
    ...(document.movements || []).map((movement) => movement.scannedBy),
  ].filter(Boolean);
  const distinctIds = [...new Map(ids.map((id) => [id.toString(), id])).values()];
  const [users, department] = await Promise.all([
    distinctIds.length
      ? database.collection('users').find({ _id: { $in: distinctIds } }).toArray()
      : [],
    document.departmentId
      ? database.collection('departments').findOne({ _id: document.departmentId }, { projection: { name: 1, code: 1 } })
      : null,
  ]);
  const byId = new Map(users.map((user) => [user._id.toString(), user]));
  const student = byId.get(document.studentId.toString());
  const profile = (student && student.studentProfile) || {};
  const stages = document.approvalStages || [];
  const mentorStage = stages.find((stage) => stage.level === 'MENTOR' || stage.level === 'FACULTY');
  const hodStage = stages.find((stage) => stage.level === 'HOD');
  const approvals = (document.approvals || []).map((approval) => ({
    level: approval.level,
    decision: approval.decision,
    note: approval.comment || null,
    at: iso(approval.at),
    by_user_id: approval.byUserId.toString(),
    by_name: (byId.get(approval.byUserId.toString()) || {}).name || null,
  }));
  const movements = (document.movements || []).map((movement) => ({
    type: movement.type.toLowerCase(),
    at: iso(movement.at),
    guard_id: movement.scannedBy.toString(),
    guard_name: (byId.get(movement.scannedBy.toString()) || {}).name || null,
    gate: movement.gate || null,
    method: movement.method === 'QR' ? 'qr' : 'manual',
    lat: movement.lat ?? null,
    lng: movement.lng ?? null,
    accuracy: movement.accuracy ?? null,
    inside_fence: movement.insideFence ?? null,
    note: movement.note || null,
    is_late: movement.type === 'RETURN' && !!document.lateReturn,
  }));
  const status = statusOf(document);
  const expectedReturn = document.expectedReturn.getTime();
  const overdue = status === 'OUT' && now > expectedReturn + settings.grace_minutes * MIN;
  const minutesOverdue = overdue ? Math.floor((now - expectedReturn) / MIN) : 0;
  const mentorApproval = [...approvals].reverse().find((approval) => approval.level === 'MENTOR' || approval.level === 'FACULTY');
  const finalApproval = approvals.length ? approvals[approvals.length - 1] : null;
  const movementDocuments = document.movements || [];
  const lastMovement = movementDocuments[movementDocuments.length - 1] || null;

  return {
    id: document._id.toString(),
    pass_no: document.passNo,
    student_id: document.studentId.toString(),
    student_name: student ? student.name : 'Unknown student',
    reg_no: profile.rollNo || null,
    department: department ? department.name : null,
    department_code: department ? department.code : null,
    department_id: document.departmentId.toString(),
    year: Number.isFinite(profile.year) ? profile.year : null,
    student_phone: student ? student.phone || null : null,
    mentor_id: mentorStage ? mentorStage.approverId.toString() : null,
    mentor_name: mentorStage ? ((byId.get(mentorStage.approverId.toString()) || {}).name || null) : null,
    hod_id: hodStage ? hodStage.approverId.toString() : null,
    hod_name: hodStage ? ((byId.get(hodStage.approverId.toString()) || {}).name || null) : null,
    mentor_approver_name: mentorApproval ? mentorApproval.by_name : null,
    approver_name: finalApproval ? finalApproval.by_name : null,
    mentor_decision_note: mentorApproval ? mentorApproval.note : null,
    decision_note: finalApproval ? finalApproval.note : null,
    status,
    legacy_status: status.toLowerCase(),
    approval_stage: document.approvalStage ? document.approvalStage.toLowerCase() : null,
    reason_type: document.reasonType || null,
    reason: document.description || document.reason,
    destination: document.destination || null,
    from_time: iso(document.outTime),
    to_time: iso(document.expectedReturn),
    created_at: iso(document.createdAt),
    updated_at: iso(document.updatedAt),
    exit_at: iso(document.actualExitAt),
    return_at: iso(document.actualReturnAt),
    is_late: !!document.lateReturn,
    late_minutes: document.delayMinutes || 0,
    late_classification: document.lateClassification || null,
    overdue,
    minutes_overdue: minutesOverdue,
    minutes_remaining: status === 'OUT' && !overdue ? Math.max(0, Math.ceil((expectedReturn - now) / MIN)) : null,
    approvals,
    movements,
    active: ACTIVE_PUBLIC.includes(status),
    last_inside: movements.length ? movements[movements.length - 1].inside_fence : null,
    last_lat: lastMovement && lastMovement.lat !== undefined ? lastMovement.lat : null,
    last_lng: lastMovement && lastMovement.lng !== undefined ? lastMovement.lng : null,
    last_seen: lastMovement ? iso(lastMovement.at) : null,
  };
}

async function getDocument(id) {
  const _id = objectId(String(id));
  if (!_id) return null;
  return getDb().collection('gate_passes').findOne({ _id });
}

async function getPass(id) {
  const document = await getDocument(id);
  return document ? shape(document, await getSettings()) : null;
}

async function getPassByNo(passNo) {
  const document = await getDb().collection('gate_passes').findOne({
    passNo: String(passNo || '').trim().toUpperCase(),
  });
  return document ? shape(document, await getSettings()) : null;
}

function statusFilter(value) {
  const statuses = String(value).split(',').map((status) => status.trim().toUpperCase()).filter(Boolean);
  if (!statuses.length) return null;
  const result = [];
  for (const status of statuses) {
    if (status === 'PENDING') result.push({ status: { $regex: '^PENDING' } });
    else if (status === 'CLOSED' || status === 'RETURNED') result.push({ status: { $in: ['CLOSED', 'RETURNED'] } });
    else if (status === 'OUT' || status === 'EXITED') result.push({ status: { $in: ['OUT', 'EXITED', 'OVERDUE'] } });
    else if (['PENDING_MENTOR', 'PENDING_FACULTY', 'PENDING_HOD', 'PENDING_ADMIN', 'PENDING_CAMPUS_ADMIN', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'OVERDUE'].includes(status)) {
      result.push({ status });
    } else throw bad(`Unsupported pass status: ${status}`);
  }
  return result.length === 1 ? result[0] : { $or: result };
}

async function listPasses(filters = {}, user) {
  const query = {};
  const clauses = [];
  if (user.role === 'student') query.studentId = user._id;
  else if (user.role === 'faculty') query['approvalStages.approverId'] = user._id;
  else if (user.role === 'hod') query['approvalStages.approverId'] = user._id;
  else if (filters.student_id) {
    const studentId = objectId(String(filters.student_id));
    if (!studentId) throw bad('student_id is invalid');
    query.studentId = studentId;
  }
  const state = filters.status ? statusFilter(filters.status) : null;
  if (state) clauses.push(state);
  if (filters.from || filters.to) {
    query.outTime = {};
    if (filters.from) {
      const from = new Date(filters.from);
      if (Number.isNaN(from.getTime())) throw bad('from is not a valid date/time');
      query.outTime.$gte = from;
    }
    if (filters.to) {
      const to = new Date(filters.to);
      if (Number.isNaN(to.getTime())) throw bad('to is not a valid date/time');
      query.outTime.$lte = to;
    }
  }
  if (filters.q) {
    const escaped = String(filters.q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matchingUsers = await getDb().collection('users').find({
      $or: [
        { name: { $regex: escaped, $options: 'i' } },
        { 'studentProfile.rollNo': { $regex: escaped, $options: 'i' } },
      ],
    }, { projection: { _id: 1 } }).limit(500).toArray();
    clauses.push({ $or: [
      { passNo: { $regex: escaped, $options: 'i' } },
      { destination: { $regex: escaped, $options: 'i' } },
      { studentId: { $in: matchingUsers.map((match) => match._id) } },
    ] });
  }
  if (clauses.length === 1) Object.assign(query, clauses[0]);
  else if (clauses.length > 1) query.$and = clauses;
  const limit = Math.min(Math.max(parseInt(filters.limit, 10) || 50, 1), 200);
  const offset = Math.max(parseInt(filters.offset, 10) || 0, 0);
  const collection = getDb().collection('gate_passes');
  const [total, documents] = await Promise.all([
    collection.countDocuments(query),
    collection.find(query).sort({ createdAt: -1 }).skip(offset).limit(limit).toArray(),
  ]);
  const settings = await getSettings();
  return {
    items: await Promise.all(documents.map((document) => shape(document, settings))),
    total,
    limit,
    offset,
  };
}

async function resolveApprovers(user, settings) {
  if (!user.departmentId) throw conflict('A department must be assigned to your campus account before requesting a pass.');
  const database = getDb();
  const stages = [];
  for (const level of settings.approval_workflow) {
    let approverId;
    if (level === 'MENTOR' || level === 'FACULTY') {
      const mentorId = user.mentor_id ? objectId(user.mentor_id) : null;
      const mentor = mentorId
        ? await database.collection('users').findOne({ _id: mentorId, status: 'ACTIVE', roleName: 'FACULTY' })
        : null;
      if (!mentor) throw conflict('An active faculty mentor must be assigned to your campus account before requesting a pass.');
      approverId = mentor._id;
    } else if (level === 'HOD') {
      const department = await database.collection('departments').findOne(
        { _id: user.departmentId },
        { projection: { hodUserId: 1, name: 1 } }
      );
      let hod = department && department.hodUserId
        ? await database.collection('users').findOne({ _id: department.hodUserId, status: 'ACTIVE', roleName: 'HOD' })
        : null;
      if (!hod) {
        hod = await database.collection('users').findOne(
          { status: 'ACTIVE', roleName: 'HOD', departmentId: user.departmentId },
          { sort: { _id: 1 }, projection: { _id: 1 } }
        );
      }
      if (!hod) throw conflict(`No active HOD is configured for ${department ? department.name : 'your department'}.`);
      approverId = hod._id;
    } else if (level === 'CAMPUS_ADMIN') {
      const admin = await database.collection('users').findOne(
        { status: 'ACTIVE', roleName: { $in: ['SUPER_ADMIN', 'CAMPUS_ADMIN'] } },
        { sort: { _id: 1 }, projection: { _id: 1 } }
      );
      if (!admin) throw conflict('No active campus administrator is configured for pass approval.');
      approverId = admin._id;
    }
    stages.push({ level, approverId });
  }
  return stages;
}

async function createPass(user, body) {
  const settings = await getSettings();
  const from = new Date(body.from_time);
  const to = new Date(body.to_time);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw bad('Please choose valid leave and return times');
  if (to <= from) throw bad('Return time must be after the leave time');
  if (to.getTime() < Date.now()) throw bad('Return time is already in the past');
  if (from.getTime() < Date.now() - 10 * MIN) throw bad('Leave time cannot be in the past');
  if ((to - from) / 3600000 > settings.max_pass_hours) throw bad(`A pass can be at most ${settings.max_pass_hours} hours long`);

  const reasonType = String(body.reason_type || '').trim();
  if (!settings.reason_types.includes(reasonType)) throw bad('Please choose a valid reason');
  const reason = String(body.reason || '').trim().slice(0, 500);
  const destination = String(body.destination || '').trim().slice(0, 200);
  if (!destination) throw bad('Destination is required');
  if (reasonType === 'Other' && !reason) throw bad('Please describe the reason');

  const existing = await getDb().collection('gate_passes').findOne({
    studentId: user._id,
    status: { $in: [...ACTIVE_PUBLIC] },
  }, { projection: { passNo: 1, status: 1 } });
  if (existing) throw conflict(`You already have an active pass (${existing.passNo}, ${existing.status}). Finish or cancel it first.`);

  const approvalStages = await resolveApprovers(user, settings);
  const now = new Date();
  const document = {
    studentId: user._id,
    departmentId: user.departmentId,
    reason: reason || reasonType,
    reasonType,
    description: reason,
    destination,
    outTime: from,
    expectedReturn: to,
    status: statusForLevel[approvalStages[0].level],
    approvalStage: approvalStages[0].level,
    approvalStages,
    approvals: [],
    movements: [],
    activeKey: user.id,
    isOverdue: false,
    lateReturn: false,
    delayMinutes: 0,
    createdAt: now,
    updatedAt: now,
  };
  let inserted;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    document.passNo = randomPassNo();
    try {
      inserted = await getDb().collection('gate_passes').insertOne(document);
      break;
    } catch (error) {
      if (error.code === 11000 && error.keyPattern && error.keyPattern.activeKey) {
        throw conflict('You already have an active pass. Finish or cancel it first.');
      }
      if (error.code !== 11000) throw error;
      if (attempt === 4) throw conflict('Could not allocate a unique pass number. Please try again.');
    }
  }
  const pass = await getPass(inserted.insertedId.toString());
  await audit(user.id, 'pass.create', 'gate_pass', pass.id);
  await Promise.all([
    notify(approvalStages[0].approverId.toString(), {
      type: 'pass_requested',
      title: 'New gate pass request',
      body: `${user.name}${user.reg_no ? ` (${user.reg_no})` : ''} - ${reasonType} to ${destination}`,
      passId: pass.id,
    }),
    notify(user.id, {
      type: 'pass_submitted',
      title: 'Request submitted',
      body: `Pass ${pass.pass_no} is waiting for ${approvalStages[0].level.toLowerCase()} approval.`,
      passId: pass.id,
    }),
  ]);
  return pass;
}

async function decide(passId, approver, action, note) {
  const document = await getDocument(passId);
  if (!document) throw notFound('Pass not found');
  const pass = await shape(document, await getSettings());
  const index = document.approvals.length;
  const stage = document.approvalStages[index];
  if (!stage || document.status !== statusForLevel[stage.level]) throw conflict(`This request is already ${pass.status}`);
  if (stage.approverId.toString() !== approver.id) throw forbidden('This request is not assigned to you');
  if (action === 'reject' && !(note && String(note).trim())) throw bad('Please give a reason for rejecting');
  if (action === 'approve' && document.expectedReturn.getTime() < Date.now()) throw conflict('This request has already expired');

  const settings = await getSettings();
  const now = new Date();
  const comment = note ? String(note).trim().slice(0, 300) : null;
  const approvals = { byUserId: approver._id, level: stage.level, decision: action === 'approve' ? 'APPROVED' : 'REJECTED', at: now };
  if (comment) approvals.comment = comment;
  const nextStage = action === 'approve' ? document.approvalStages[index + 1] : null;
  const update = {
    $push: { approvals },
    $set: { updatedAt: now },
  };
  if (action === 'reject') {
    update.$set.status = 'REJECTED';
    update.$unset = { activeKey: '', approvalStage: '' };
  } else if (nextStage) {
    update.$set.status = statusForLevel[nextStage.level];
    update.$set.approvalStage = nextStage.level;
  } else {
    const exitToken = randomQrToken();
    const returnToken = randomQrToken();
    update.$set.status = 'APPROVED';
    update.$set.exitQrTokenHash = hashQrToken(exitToken);
    update.$set.exitQrTokenEncrypted = encryptQrToken(exitToken);
    update.$set.exitQrExpiresAt = document.expectedReturn;
    update.$set.returnQrTokenHash = hashQrToken(returnToken);
    update.$set.returnQrTokenEncrypted = encryptQrToken(returnToken);
    update.$set.returnQrExpiresAt = new Date(document.expectedReturn.getTime() + settings.return_qr_validity_days * 86400000);
    update.$unset = { approvalStage: '' };
  }
  const result = await getDb().collection('gate_passes').updateOne(
    { _id: document._id, status: document.status, approvals: { $size: index } },
    update
  );
  if (result.matchedCount !== 1) throw conflict('This request has already changed');
  await audit(approver.id, `pass.${action}`, 'gate_pass', passId, { level: stage.level, note: comment });

  if (action === 'reject') {
    await Promise.all([
      notify(document.studentId.toString(), {
        type: 'pass_rejected',
        title: 'Gate pass rejected',
        body: `Pass ${document.passNo} was rejected: ${comment}`,
        passId,
      }),
      notifyRoles(['admin'], {
        type: 'pass_rejected',
        title: 'Gate pass rejected',
        body: `${pass.student_name}'s request ${document.passNo} was rejected.`,
        passId,
      }),
    ]);
  } else if (nextStage) {
    const nextUser = await getDb().collection('users').findOne(
      { _id: nextStage.approverId },
      { projection: { name: 1 } }
    );
    await notify(nextStage.approverId.toString(), {
      type: 'pass_pending_approval',
      title: 'Gate pass needs approval',
      body: `${pass.student_name}'s request ${document.passNo} is waiting for ${nextStage.level.toLowerCase()} approval.`,
      passId,
    });
    await notify(document.studentId.toString(), {
      type: 'pass_stage_approved',
      title: 'Approval step completed',
      body: `${nextUser ? nextUser.name : 'An approver'} approved pass ${document.passNo}.`,
      passId,
    });
  } else {
    await Promise.all([
      notify(document.studentId.toString(), {
        type: 'pass_approved',
        title: 'Gate pass approved',
        body: `Pass ${document.passNo} is approved. Show your exit QR code at the gate.`,
        passId,
      }),
      notifyRoles(['admin'], {
        type: 'pass_approved',
        title: 'Gate pass approved',
        body: `${pass.student_name}'s request ${document.passNo} was approved.`,
        passId,
      }),
    ]);
  }
  return getPass(passId);
}

async function cancel(passId, user) {
  const document = await getDocument(passId);
  if (!document) throw notFound('Pass not found');
  if (document.studentId.toString() !== user.id && user.role !== 'admin') throw forbidden('You can only cancel your own pass');
  if (!['PENDING', 'PENDING_MENTOR', 'PENDING_FACULTY', 'PENDING_HOD', 'PENDING_ADMIN', 'PENDING_CAMPUS_ADMIN', 'APPROVED'].includes(document.status)) {
    throw conflict(`A pass that is ${statusOf(document)} cannot be cancelled`);
  }
  const result = await getDb().collection('gate_passes').updateOne(
    { _id: document._id, status: document.status },
    { $set: { status: 'CANCELLED', updatedAt: new Date() }, $unset: { activeKey: '', approvalStage: '' } }
  );
  if (result.matchedCount !== 1) throw conflict('This request has already changed');
  await audit(user.id, 'pass.cancel', 'gate_pass', passId);
  const approverIds = document.approvalStages.map((stage) => stage.approverId.toString());
  await Promise.all([...new Set(approverIds)].map((id) => notify(id, {
    type: 'pass_cancelled',
    title: 'Pass cancelled',
    body: `${user.name} cancelled ${document.passNo}.`,
    passId,
  })));
  return getPass(passId);
}

async function qrToken(pass) {
  const document = await getDocument(pass.id);
  if (!document || !document.exitQrTokenEncrypted || !document.returnQrTokenEncrypted) {
    throw conflict('QR codes are not available for this pass');
  }
  const exitToken = decryptQrToken(document.exitQrTokenEncrypted);
  const returnToken = decryptQrToken(document.returnQrTokenEncrypted);
  const activeToken = statusOf(document) === 'OUT' ? returnToken : exitToken;
  const expiresAt = statusOf(document) === 'OUT' ? document.returnQrExpiresAt : document.exitQrExpiresAt;
  return {
    token: activeToken,
    exit_token: exitToken,
    return_token: returnToken,
    exit_expires_at: iso(document.exitQrExpiresAt),
    return_expires_at: iso(document.returnQrExpiresAt),
    expires_at: iso(expiresAt),
  };
}

async function resolvePass({ token, pass_no }) {
  if (token) {
    const tokenHash = hashQrToken(String(token).trim());
    const document = await getDb().collection('gate_passes').findOne({
      $or: [{ exitQrTokenHash: tokenHash }, { returnQrTokenHash: tokenHash }],
    });
    if (!document) throw new HttpError(422, 'This QR code is invalid or has been replaced', { code: 'invalid_qr' });
    const tokenType = document.exitQrTokenHash === tokenHash ? 'exit' : 'return';
    const expiry = tokenType === 'exit' ? document.exitQrExpiresAt : document.returnQrExpiresAt;
    if (!expiry || expiry.getTime() < Date.now()) throw new HttpError(422, 'This QR code has expired', { code: 'expired_qr' });
    return { pass: await shape(document, await getSettings()), document, method: 'qr', tokenType };
  }
  if (pass_no) {
    const document = await getDb().collection('gate_passes').findOne({
      passNo: String(pass_no).trim().toUpperCase(),
    });
    if (!document) throw notFound('No pass found with that number');
    return { pass: await shape(document, await getSettings()), document, method: 'manual', tokenType: null };
  }
  throw bad('Scan a QR code or enter a pass number');
}

function evaluate(pass, settings, now = Date.now(), tokenType = null) {
  const from = new Date(pass.from_time).getTime();
  const to = new Date(pass.to_time).getTime();
  const evaluation = {
    action: null,
    ok: false,
    code: null,
    reasons: [],
    late: false,
    late_minutes: 0,
    valid_from: new Date(from - settings.early_exit_minutes * MIN).toISOString(),
    valid_until: pass.to_time,
  };
  if (pass.status === 'APPROVED') {
    if (tokenType === 'return') {
      evaluation.code = 'return_not_active';
      evaluation.reasons.push('The return QR code is not active until an exit is recorded');
    } else if (now < from - settings.early_exit_minutes * MIN) {
      evaluation.code = 'too_early';
      evaluation.reasons.push('Too early - this pass is not valid yet');
    } else if (now > to) {
      evaluation.code = 'ended';
      evaluation.reasons.push('This pass time window has ended');
    } else {
      evaluation.action = 'exit';
      evaluation.ok = true;
    }
  } else if (pass.status === 'OUT' || pass.status === 'OVERDUE') {
    if (tokenType === 'exit') {
      evaluation.code = 'exit_qr_used';
      evaluation.reasons.push('The exit QR code has already been used; scan the return QR code');
    } else {
      evaluation.action = 'return';
      evaluation.ok = true;
      evaluation.late_minutes = Math.max(0, Math.floor((now - to) / MIN));
      evaluation.late = evaluation.late_minutes > 0;
      const sinceExit = pass.exit_at ? (now - new Date(pass.exit_at).getTime()) / 1000 : Infinity;
      if (sinceExit < settings.min_trip_seconds) {
        evaluation.ok = false;
        evaluation.code = 'duplicate_scan';
        evaluation.reasons.push(`Exit was recorded ${Math.max(1, Math.round(sinceExit))} s ago - this looks like a double scan`);
      }
    }
  } else {
    const failures = {
      PENDING_MENTOR: ['pending_mentor', 'This pass is waiting for the assigned faculty mentor'],
      PENDING_FACULTY: ['pending_faculty', 'This pass is waiting for faculty approval'],
      PENDING_HOD: ['pending_hod', 'This pass is waiting for HOD approval'],
      PENDING_ADMIN: ['pending_admin', 'This pass is waiting for campus administrator approval'],
      PENDING_CAMPUS_ADMIN: ['pending_admin', 'This pass is waiting for campus administrator approval'],
      REJECTED: ['rejected', 'This pass was rejected'],
      CANCELLED: ['cancelled', 'This pass was cancelled'],
      CLOSED: ['used', 'This pass has already been used - the student has returned'],
      EXPIRED: ['expired', 'This pass has expired'],
    };
    const failure = failures[pass.status] || ['invalid_status', 'This pass cannot be used'];
    evaluation.code = failure[0];
    evaluation.reasons.push(failure[1]);
  }
  return evaluation;
}

async function assertGuardAtGate(settings, position, override) {
  const la = Number(position.lat);
  const ln = Number(position.lng);
  const accuracy = Number(position.accuracy);
  if (!Number.isFinite(la) || la < -90 || la > 90 || !Number.isFinite(ln) || ln < -180 || ln > 180) {
    throw new HttpError(422, 'A valid security-device GPS position is required for every gate scan.', { code: 'location_required' });
  }
  if (!Number.isFinite(accuracy) || accuracy < 0) {
    throw new HttpError(422, 'GPS accuracy is required for a gate scan. Please retry the location check.', { code: 'accuracy_required' });
  }
  if (accuracy > settings.max_gps_accuracy_m) {
    throw new HttpError(422, 'GPS accuracy is too low to verify this gate scan. Try again outdoors.', { code: 'inaccurate_location' });
  }
  const [gate, campus] = await Promise.all([
    checkPosition(la, ln, 'gate'),
    checkPosition(la, ln, 'campus'),
  ]);
  const boundary = gate.configured ? gate : campus;
  if (settings.require_gate_geofence && (!boundary.configured || !boundary.inside) && !override) {
    const code = boundary.configured ? 'not_at_gate' : 'geofence_not_configured';
    const message = boundary.configured
      ? 'The security device is outside the configured gate boundary.'
      : 'No gate or campus geofence is configured. An authorized operator must configure one or record an audited override.';
    throw new HttpError(422, message, { code });
  }
  if (override && !String(override.note || '').trim()) {
    throw bad('A reason is required when overriding the geofence check');
  }
  return { lat: la, lng: ln, accuracy: Number.isFinite(accuracy) ? accuracy : null, campus, boundary };
}

function lateClassification(minutes, thresholds) {
  for (const threshold of thresholds) {
    if (minutes <= threshold.maxMinutes) return threshold.classification;
  }
  return 'SEVERE_DELAY';
}

async function confirmMovement({ token, pass_no }, guard, options = {}) {
  const settings = await getSettings();
  const resolved = await resolvePass({ token, pass_no });
  const { pass, document, method, tokenType } = resolved;
  const position = await assertGuardAtGate(settings, options, options.override);
  const evaluation = evaluate(pass, settings, Date.now(), tokenType);
  if (!evaluation.ok) {
    throw new HttpError(409, evaluation.reasons[0] || 'This pass cannot be used', {
      code: evaluation.code,
      reasons: evaluation.reasons,
      pass,
    });
  }

  const now = new Date();
  const movement = {
    type: evaluation.action === 'exit' ? 'EXIT' : 'RETURN',
    scannedBy: guard._id,
    at: now,
    lat: position.lat,
    lng: position.lng,
    method: method === 'qr' ? 'QR' : 'MANUAL',
  };
  if (position.campus.configured) movement.insideFence = position.campus.inside;
  if (position.accuracy !== null) movement.accuracy = position.accuracy;
  if (options.gate) movement.gate = String(options.gate).slice(0, 60);
  if (options.note) movement.note = String(options.note).slice(0, 300);
  const filter = { _id: document._id, status: document.status };
  const update = { $push: { movements: movement }, $set: { updatedAt: now } };
  if (evaluation.action === 'exit') {
    if (tokenType === 'exit') {
      filter.exitQrTokenHash = hashQrToken(String(token).trim());
      filter.exitQrUsedAt = { $exists: false };
    }
    update.$set.status = 'OUT';
    update.$set.actualExitAt = now;
    update.$set.exitQrUsedAt = now;
    update.$set.returnQrActivatedAt = now;
    update.$set.isOverdue = false;
  } else {
    const classification = lateClassification(evaluation.late_minutes, settings.late_return_thresholds);
    if (tokenType === 'return') {
      filter.returnQrTokenHash = hashQrToken(String(token).trim());
      filter.returnQrActivatedAt = { $lte: now };
      filter.returnQrUsedAt = { $exists: false };
    }
    update.$set.status = 'CLOSED';
    update.$set.actualReturnAt = now;
    update.$set.returnQrUsedAt = now;
    update.$set.lateReturn = evaluation.late;
    update.$set.delayMinutes = evaluation.late_minutes;
    update.$set.lateClassification = classification;
    update.$set.isOverdue = false;
    update.$unset = { activeKey: '' };
  }
  if (options.override) {
    movement.note = `${movement.note ? `${movement.note} | ` : ''}GEOFENCE OVERRIDE: ${String(options.override.note).trim().slice(0, 250)}`;
  }
  const result = await getDb().collection('gate_passes').updateOne(filter, update);
  if (result.matchedCount !== 1) throw conflict('This QR code was already used or this pass has changed');

  const updatedPass = await getPass(pass.id);
  await audit(guard.id, `gate.${evaluation.action}`, 'gate_pass', pass.id, {
    method,
    gate: options.gate || null,
    geofenceOverride: !!options.override,
  });
  if (options.override) {
    await audit(guard.id, 'gate.geofence_override', 'gate_pass', pass.id, {
      note: String(options.override.note).trim(),
      latitude: position.lat,
      longitude: position.lng,
    });
  }
  if (evaluation.action === 'exit') {
    await Promise.all([
      notify(pass.student_id, {
        type: 'exit_recorded',
        title: 'You have left campus',
        body: `Exit recorded for ${pass.pass_no}. Please return by ${new Date(pass.to_time).toLocaleString()}.`,
        passId: pass.id,
      }),
      ...[...new Set((document.approvalStages || []).map((stage) => stage.approverId.toString()))].map((id) => notify(id, {
        type: 'exit_recorded',
        title: 'Student left campus',
        body: `${pass.student_name} exited via ${options.gate || 'the gate'} (${pass.pass_no}).`,
        passId: pass.id,
      })),
      notifyRoles(['security', 'admin'], {
        type: 'exit_recorded',
        title: 'Student left campus',
        body: `${pass.student_name} exited via ${options.gate || 'the gate'} (${pass.pass_no}).`,
        passId: pass.id,
      }),
    ]);
  } else {
    const late = evaluation.late;
    await Promise.all([
      notify(pass.student_id, {
        type: late ? 'late_return' : 'return_recorded',
        title: late ? 'Return recorded (late)' : 'Welcome back',
        body: late
          ? `You returned ${evaluation.late_minutes} minutes after your return time (${updatedPass.late_classification}).`
          : `Return recorded for ${pass.pass_no}.`,
        passId: pass.id,
      }),
      ...[...new Set((document.approvalStages || []).map((stage) => stage.approverId.toString()))].map((id) => notify(id, {
        type: late ? 'late_return' : 'return_recorded',
        title: late ? 'Late return' : 'Student returned',
        body: `${pass.student_name} returned${late ? ` ${evaluation.late_minutes} minutes late (${updatedPass.late_classification})` : ' on time'} (${pass.pass_no}).`,
        passId: pass.id,
      })),
      notifyRoles(['security', 'admin'], {
        type: late ? 'late_return' : 'return_recorded',
        title: late ? 'Late return' : 'Student returned',
        body: `${pass.student_name} returned${late ? ` ${evaluation.late_minutes} minutes late (${updatedPass.late_classification})` : ' on time'} (${pass.pass_no}).`,
        passId: pass.id,
      }),
    ]);
  }
  return {
    action: evaluation.action,
    late: evaluation.late,
    late_minutes: evaluation.late_minutes,
    late_classification: evaluation.action === 'return' ? updatedPass.late_classification : null,
    pass: updatedPass,
    method,
    inside_fence: position.campus.configured ? position.campus.inside : null,
  };
}

async function liveBoard() {
  const settings = await getSettings();
  const docs = await getDb().collection('gate_passes').find({
    status: { $in: ['OUT', 'OVERDUE', 'EXITED'] },
  }).sort({ expectedReturn: 1 }).toArray();
  return Promise.all(docs.map((document) => shape(document, settings)));
}

module.exports = {
  ACTIVE_PUBLIC,
  shape,
  getPass,
  getPassByNo,
  listPasses,
  createPass,
  decide,
  cancel,
  qrToken,
  resolvePass,
  evaluate,
  confirmMovement,
  liveBoard,
  assertGuardAtGate,
  lateClassification,
};
