'use strict';

const fs = require('fs');
const { getDb, objectId } = require('../mongo');
const cfg = require('../config');

const ROLE_NAMES = {
  SUPER_ADMIN: 'admin',
  CAMPUS_ADMIN: 'admin',
  HOD: 'hod',
  FACULTY: 'faculty',
  STUDENT: 'student',
  SECURITY: 'security',
  MAINTENANCE: 'maintenance',
  EVENT_COORDINATOR: 'event_coordinator',
};

const ROLE_ALIASES = {
  FACULTY_STAFF: 'FACULTY',
};

function readJsonUserFile(filePath = cfg.usersFile) {
  if (!filePath) throw new Error('GATEPASS_USERS_FILE is not configured');
  const contents = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!contents || !Array.isArray(contents.users)) {
    throw new Error('The configured users file must contain a users array');
  }
  return contents.users;
}

function usesJsonUserFile() {
  return Boolean(cfg.usersFile);
}

function canonicalRoleName(roleName) {
  if (typeof roleName !== 'string') return null;
  const normalized = roleName.trim().replace(/[\s-]+/g, '_').toUpperCase();
  const canonical = ROLE_ALIASES[normalized] || normalized;
  return Object.prototype.hasOwnProperty.call(ROLE_NAMES, canonical) ? canonical : null;
}

function apiRole(roleName) {
  const canonical = canonicalRoleName(roleName);
  return canonical ? ROLE_NAMES[canonical] : null;
}

function isActiveUser(doc) {
  if (!doc) return false;
  if (typeof doc.status === 'string') return doc.status.toUpperCase() === 'ACTIVE';
  if (typeof doc.is_active === 'boolean') return doc.is_active;
  return typeof doc.isActive === 'boolean' && doc.isActive;
}

function passwordHashFor(doc) {
  if (!doc) return null;
  const hash = doc.passwordHash || doc.password_hash;
  return typeof hash === 'string' && hash.length ? hash : null;
}

async function hydrateUser(doc, database = getDb()) {
  if (!doc) return null;
  const profile = doc.studentProfile || {};
  const userId = objectId(String(doc._id || '')) || doc._id;
  const rawDepartmentId = doc.departmentId || doc.department_id || null;
  const departmentId = rawDepartmentId
    ? objectId(String(rawDepartmentId)) || rawDepartmentId
    : null;
  const rawMentorId = profile.mentorId || null;
  const mentorId = rawMentorId ? objectId(String(rawMentorId)) || rawMentorId : null;
  const roleName = canonicalRoleName(doc.roleName || doc.role);
  const [department, mentor] = await Promise.all([
    departmentId && database
      ? database.collection('departments').findOne(
        { _id: departmentId },
        { projection: { name: 1, code: 1 } }
      )
      : null,
    mentorId && database
      ? database.collection('users').findOne(
        { _id: mentorId },
        { projection: { name: 1 } }
      )
      : null,
  ]);
  return {
    _id: userId,
    id: userId.toString(),
    name: doc.name,
    email: doc.email,
    roleName,
    role: apiRole(roleName),
    active: isActiveUser(doc),
    departmentId,
    department_id: departmentId ? departmentId.toString() : null,
    department: department ? department.name : null,
    department_code: department ? department.code : null,
    phone: doc.phone || null,
    reg_no: profile.rollNo || null,
    year: Number.isFinite(profile.year) ? profile.year : null,
    mentor_id: mentorId ? mentorId.toString() : null,
    mentor_name: mentor ? mentor.name : null,
  };
}

function publicUser(user) {
  if (!user) return null;
  const { _id, departmentId, roleName, ...safe } = user;
  return safe;
}

async function findById(id) {
  const _id = objectId(id);
  if (cfg.usersFile) {
    const doc = readJsonUserFile().find((user) => String(user._id || user.id) === String(id));
    return hydrateUser(doc);
  }
  if (!_id) return null;
  const doc = await getDb().collection('users').findOne({ _id });
  return hydrateUser(doc);
}

async function findByEmail(email) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (cfg.usersFile) {
    return readJsonUserFile().find(
      (user) => String(user.email || '').trim().toLowerCase() === normalizedEmail
    ) || null;
  }
  const doc = await getDb().collection('users').findOne(
    { email: normalizedEmail }
  );
  return doc;
}

async function listJsonUsers({ requester, role, query, activeOnly = true }) {
  if (!cfg.usersFile) throw new Error('GATEPASS_USERS_FILE is not configured');
  let documents = readJsonUserFile();
  const search = String(query || '').trim().toLowerCase();
  documents = documents.filter((doc) => {
    const documentRole = apiRole(doc.roleName || doc.role);
    if (requester.role === 'faculty') {
      const mentorId = (doc.studentProfile || {}).mentorId || doc.mentorId || doc.mentor_id;
      if (documentRole !== 'student' || String(mentorId || '') !== requester.id) return false;
    } else if (requester.role === 'hod') {
      const departmentId = doc.departmentId || doc.department_id;
      if (documentRole !== 'student' || String(departmentId || '') !== String(requester.departmentId || '')) return false;
    } else if (role && documentRole !== role) {
      return false;
    }
    if (isActiveUser(doc) !== activeOnly) return false;
    if (!search) return true;
    const profile = doc.studentProfile || {};
    return [doc.name, doc.email, profile.rollNo]
      .some((value) => String(value || '').toLowerCase().includes(search));
  });
  documents.sort((left, right) => {
    const roleOrder = String(canonicalRoleName(left.roleName || left.role) || '')
      .localeCompare(String(canonicalRoleName(right.roleName || right.role) || ''));
    return roleOrder || String(left.name || '').localeCompare(String(right.name || ''));
  });
  return Promise.all(documents.slice(0, 500).map((document) => hydrateUser(document)));
}

module.exports = {
  ROLE_NAMES,
  readJsonUserFile,
  usesJsonUserFile,
  canonicalRoleName,
  apiRole,
  isActiveUser,
  passwordHashFor,
  hydrateUser,
  publicUser,
  findById,
  findByEmail,
  listJsonUsers,
};
