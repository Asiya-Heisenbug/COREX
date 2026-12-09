'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const bcrypt = require('bcryptjs');
const {
  randomQrToken,
  hashQrToken,
  encryptQrToken,
  decryptQrToken,
} = require('../src/security');
const { evaluate, lateClassification } = require('../src/services/passes');
const { containsPoint } = require('../src/geo');
const { toApiSettings } = require('../src/services/settings');
const { defaultSettings } = require('../src/mongo');
const {
  apiRole,
  canonicalRoleName,
  isActiveUser,
  passwordHashFor,
  hydrateUser,
  readJsonUserFile,
} = require('../src/services/mongo-users');

const settings = {
  early_exit_minutes: 15,
  grace_minutes: 0,
  min_trip_seconds: 0,
  late_return_thresholds: [
    { maxMinutes: 0, classification: 'ON_TIME' },
    { maxMinutes: 10, classification: 'MINOR_DELAY' },
    { maxMinutes: 20, classification: 'MODERATE_DELAY' },
    { maxMinutes: 30, classification: 'MAJOR_DELAY' },
  ],
};

test('Campus Operations snake_case user fields map to GatePass auth fields', () => {
  assert.equal(isActiveUser({ is_active: true }), true);
  assert.equal(isActiveUser({ is_active: false }), false);
  assert.equal(isActiveUser({ status: 'active' }), true);
  assert.equal(canonicalRoleName('super_admin'), 'SUPER_ADMIN');
  assert.equal(apiRole('faculty_staff'), 'faculty');
  assert.equal(apiRole('student'), 'student');
  assert.equal(passwordHashFor({ password_hash: 'stored-hash' }), 'stored-hash');
  assert.equal(passwordHashFor({}), null);
});

test('JSON demo user file contains bcrypt-backed active demo accounts', async () => {
  const users = readJsonUserFile(path.resolve(__dirname, '..', 'fixtures', 'demo-users.json'));
  const student = users.find((user) => user.email === 'student@demo.test');
  assert.ok(student);
  assert.equal(isActiveUser(student), true);
  assert.equal(apiRole(student.role), 'student');
  assert.equal(await bcrypt.compare('DemoPass!2026', passwordHashFor(student)), true);
});

test('hydrated Campus Operations user exposes canonical GatePass identity fields', async () => {
  const departmentId = { toString: () => 'department-id' };
  const user = await hydrateUser({
    _id: { toString: () => 'user-id' },
    name: 'Campus Admin',
    email: 'admin@campus.edu',
    role: 'super_admin',
    is_active: true,
    department_id: departmentId,
  }, {
    collection: () => ({ findOne: async () => null }),
  });
  assert.equal(user.id, 'user-id');
  assert.equal(user.roleName, 'SUPER_ADMIN');
  assert.equal(user.role, 'admin');
  assert.equal(user.active, true);
  assert.equal(user.department_id, 'department-id');
});

test('QR tokens are high-entropy, hashed and authenticated when encrypted', () => {
  const token = randomQrToken();
  assert.match(token, /^GP2\.[A-Za-z0-9_-]{43}$/);
  assert.notEqual(token, randomQrToken());
  assert.equal(hashQrToken(token), hashQrToken(token));
  assert.notEqual(hashQrToken(token), token);
  const encrypted = encryptQrToken(token);
  assert.equal(decryptQrToken(encrypted), token);
  const parts = encrypted.split('.');
  parts[2] = `${parts[2][0] === 'A' ? 'B' : 'A'}${parts[2].slice(1)}`;
  assert.throws(() => decryptQrToken(parts.join('.')));
});

test('gate evaluation allows a valid exit and only permits return while outside', () => {
  const now = Date.now();
  const pass = {
    status: 'APPROVED',
    from_time: new Date(now - 60_000).toISOString(),
    to_time: new Date(now + 60_000).toISOString(),
  };
  assert.deepEqual(evaluate(pass, settings, now).action, 'exit');
  assert.equal(evaluate(pass, settings, now, 'return').code, 'return_not_active');
  assert.equal(evaluate({ ...pass, status: 'OUT', exit_at: new Date(now - 120_000).toISOString() }, settings, now, 'exit').code, 'exit_qr_used');
  assert.equal(evaluate({ ...pass, status: 'OUT', exit_at: new Date(now - 120_000).toISOString() }, settings, now, 'return').action, 'return');
});

test('late-return classification uses inclusive configured minute thresholds', () => {
  assert.equal(lateClassification(0, settings.late_return_thresholds), 'ON_TIME');
  assert.equal(lateClassification(10, settings.late_return_thresholds), 'MINOR_DELAY');
  assert.equal(lateClassification(11, settings.late_return_thresholds), 'MODERATE_DELAY');
  assert.equal(lateClassification(31, settings.late_return_thresholds), 'SEVERE_DELAY');
});

test('geofence containment handles circle and polygon boundaries', () => {
  const circle = { shape: 'circle', center_lat: 12, center_lng: 80, radius_m: 300 };
  assert.equal(containsPoint(circle, 12, 80).inside, true);
  assert.equal(containsPoint(circle, 12.01, 80).inside, false);
  const polygon = { shape: 'polygon', polygon: [[1, 1], [1, 2], [2, 2], [2, 1]] };
  assert.equal(containsPoint(polygon, 1.5, 1.5).inside, true);
  assert.equal(containsPoint(polygon, 3, 3).inside, false);
});

test('Mongo settings are exposed using the GatePass API field names', () => {
  const api = toApiSettings({ ...defaultSettings, maxPassHours: 48 });
  assert.equal(api.max_pass_hours, 48);
  assert.deepEqual(api.approval_workflow, ['MENTOR', 'HOD']);
  assert.equal(api.reason_types.includes('Other'), true);
});
