'use strict';
/**
 * End-to-end test of the whole module (API + business rules + geo-fencing + jobs)
 * against a throw-away database.      Run:  npm test
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gatepass-test-'));
process.env.DATA_DIR = tmp;
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.ADMIN_EMAIL = 'admin@test.edu';
process.env.ADMIN_PASSWORD = 'Admin@12345';

const http = require('http');
const { createApp } = require('../src/app');
const { db } = require('../src/db');
const jobs = require('../src/services/jobs');
const { signQr } = require('../src/security');

let server;
let base;
const tokens = {};

async function api(method, url, { token, body, raw } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) return res;
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch (_) { data = { text }; }
  return { status: res.status, data };
}
const login = async (email, password = 'Password@123') => (await api('POST', '/api/auth/login', { body: { email, password } })).data.token;
const hoursFromNow = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();
const newPass = (token, overrides = {}) =>
  api('POST', '/api/passes', { token, body: { reason_type: 'Medical', reason: 'Checkup', destination: 'City Hospital', from_time: hoursFromNow(0.01), to_time: hoursFromNow(2), ...overrides } });

test.before(async () => {
  const app = createApp({ startJobs: false });
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('health + meta are public', async () => {
  assert.equal((await api('GET', '/api/health')).data.ok, true);
  const m = await api('GET', '/api/meta');
  assert.ok(m.data.layouts.includes('classic') && m.data.layouts.includes('sidebar'));
  assert.ok(!m.data.layouts.some((l) => l.startsWith('_')));
});

test('admin login, wrong password rejected, users created per role', async () => {
  assert.equal((await api('POST', '/api/auth/login', { body: { email: 'admin@test.edu', password: 'nope' } })).status, 401);
  tokens.admin = await login('admin@test.edu', 'Admin@12345');
  assert.ok(tokens.admin);
  const mk = (role, name, email, extra = {}) => api('POST', '/api/users', { token: tokens.admin, body: { role, name, email, password: 'Password@123', ...extra } });
  assert.equal((await mk('staff', 'Warden', 'warden@test.edu')).status, 201);
  assert.equal((await mk('security', 'Guard', 'guard@test.edu')).status, 201);
  assert.equal((await mk('student', 'Asha', 'asha@test.edu', { reg_no: 'R1' })).status, 201);
  assert.equal((await mk('student', 'Bala', 'bala@test.edu', { reg_no: 'R2' })).status, 201);
  assert.equal((await mk('student', 'Chitra', 'chitra@test.edu', { reg_no: 'R3' })).status, 201);
  assert.equal((await mk('student', 'Dev', 'dev@test.edu')).status, 400, 'student needs a reg_no');
  assert.equal((await mk('staff', 'Dup', 'warden@test.edu')).status, 409, 'duplicate email');
  for (const k of ['warden', 'guard', 'asha', 'bala', 'chitra']) tokens[k] = await login(`${k}@test.edu`);
});

test('role protection', async () => {
  assert.equal((await api('GET', '/api/passes')).status, 401);
  assert.equal((await api('POST', '/api/users', { token: tokens.asha, body: {} })).status, 403);
  assert.equal((await api('POST', '/api/gate/verify', { token: tokens.asha, body: { pass_no: 'x' } })).status, 403);
  assert.equal((await api('GET', '/api/passes/queue', { token: tokens.asha })).status, 403);
  assert.equal((await api('POST', '/api/passes', { token: tokens.warden, body: {} })).status, 403, 'staff cannot request passes');
});

test('pass request validation + one active pass at a time', async () => {
  assert.equal((await newPass(tokens.asha, { to_time: hoursFromNow(-1) })).status, 400);
  assert.equal((await newPass(tokens.asha, { to_time: hoursFromNow(500) })).status, 400, 'longer than max_pass_hours');
  assert.equal((await newPass(tokens.asha, { destination: '' })).status, 400);
  const ok = await newPass(tokens.asha);
  assert.equal(ok.status, 201);
  assert.equal(ok.data.pass.status, 'pending');
  assert.match(ok.data.pass.pass_no, /^GP-\d{8}-[0-9A-F]{4}$/);
  assert.equal((await newPass(tokens.asha)).status, 409, 'second active pass blocked');
  tokens.ashaPass = ok.data.pass.id;
});

test('staff sees queue, approval rules, student notified', async () => {
  const q = await api('GET', '/api/passes/queue', { token: tokens.warden });
  assert.equal(q.data.items.length, 1);
  assert.equal((await api('POST', `/api/passes/${tokens.ashaPass}/approve`, { token: tokens.asha })).status, 403, 'students cannot approve');
  assert.equal((await api('POST', `/api/passes/${tokens.ashaPass}/reject`, { token: tokens.warden, body: {} })).status, 400, 'reject needs a reason');
  const staffNotes = await api('GET', '/api/notifications', { token: tokens.warden });
  assert.ok(staffNotes.data.items.some((n) => n.type === 'pass_requested'));
  assert.equal((await api('GET', `/api/passes/${tokens.ashaPass}/qr`, { token: tokens.asha })).status, 409, 'no QR before approval');
  const ap = await api('POST', `/api/passes/${tokens.ashaPass}/approve`, { token: tokens.warden, body: { note: 'ok' } });
  assert.equal(ap.data.pass.status, 'approved');
  assert.equal(ap.data.pass.approver_name, 'Warden');
  assert.equal((await api('POST', `/api/passes/${tokens.ashaPass}/approve`, { token: tokens.warden })).status, 409, 'cannot decide twice');
  const n = await api('GET', '/api/notifications', { token: tokens.asha });
  assert.ok(n.data.items.some((x) => x.type === 'pass_approved') && n.data.unread >= 2);
});

test('students cannot see other students\' passes', async () => {
  assert.equal((await api('GET', `/api/passes/${tokens.ashaPass}`, { token: tokens.bala })).status, 403);
  assert.equal((await api('GET', '/api/passes', { token: tokens.bala })).data.items.length, 0);
  assert.equal((await api('GET', `/api/passes/${tokens.ashaPass}/qr`, { token: tokens.bala })).status, 403);
});

test('QR: generated, forgery + stale detection, gate preview', async () => {
  const qr = await api('GET', `/api/passes/${tokens.ashaPass}/qr`, { token: tokens.asha });
  assert.equal(qr.status, 200);
  assert.ok(qr.data.svg.startsWith('<svg') && qr.data.data_url.startsWith('data:image/png'));
  tokens.qr = qr.data.token;

  const forged = tokens.qr.slice(0, -3) + (tokens.qr.endsWith('AAA') ? 'BBB' : 'AAA');
  const f = await api('POST', '/api/gate/verify', { token: tokens.guard, body: { token: forged } });
  assert.equal(f.status, 422);
  assert.equal(f.data.code, 'invalid_qr');
  assert.equal((await api('POST', '/api/gate/verify', { token: tokens.guard, body: { token: 'hello' } })).status, 422);

  // correctly signed but with the wrong nonce (pass re-issued) -> stale
  const stale = signQr({ passId: tokens.ashaPass, nonce: 'deadbeef', expiresAt: hoursFromNow(5) });
  assert.equal((await api('POST', '/api/gate/verify', { token: tokens.guard, body: { token: stale } })).data.code, 'stale_qr');

  const v = await api('POST', '/api/gate/verify', { token: tokens.guard, body: { token: tokens.qr } });
  assert.equal(v.status, 200);
  assert.equal(v.data.evaluation.action, 'exit');
  assert.equal(v.data.pass.student_name, 'Asha');
  assert.equal(v.data.method, 'qr');
});

test('exit scan, duplicate-scan protection, return scan (on time)', async () => {
  await api('PUT', '/api/settings', { token: tokens.admin, body: { min_trip_seconds: 5 } });
  const ex = await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { token: tokens.qr, gate: 'Main Gate' } });
  assert.equal(ex.status, 200);
  assert.equal(ex.data.action, 'exit');
  assert.equal(ex.data.pass.status, 'out');
  // immediate second scan must NOT count as a return
  const dup = await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { token: tokens.qr } });
  assert.equal(dup.status, 409);
  assert.equal(dup.data.code, 'duplicate_scan');
  assert.equal((await api('GET', `/api/passes/${tokens.ashaPass}`, { token: tokens.asha })).data.pass.status, 'out');

  const board = await api('GET', '/api/gate/board', { token: tokens.guard });
  assert.equal(board.data.items.length, 1);
  assert.equal(board.data.items[0].overdue, false);

  await api('PUT', '/api/settings', { token: tokens.admin, body: { min_trip_seconds: 0 } });
  const rt = await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { pass_no: ex.data.pass.pass_no } });
  assert.equal(rt.data.action, 'return');
  assert.equal(rt.data.method, 'manual');
  assert.equal(rt.data.late, false);
  assert.equal(rt.data.pass.status, 'returned');
  // pass cannot be reused
  const again = await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { token: tokens.qr } });
  assert.equal(again.status, 409);
  assert.equal(again.data.code, 'used');

  const mv = await api('GET', '/api/movements', { token: tokens.warden });
  assert.equal(mv.data.total, 2);
  assert.deepEqual(mv.data.items.map((m) => m.type).sort(), ['exit', 'return']);
  const csv = await api('GET', '/api/movements/export.csv', { token: tokens.warden, raw: true });
  assert.match(await csv.text(), /Asha/);
  assert.equal((await api('GET', '/api/movements', { token: tokens.bala })).data.total, 0, 'students only see their own');
});

test('late return is flagged and escalated', async () => {
  const p = (await newPass(tokens.bala)).data.pass;
  await api('POST', `/api/passes/${p.id}/approve`, { token: tokens.warden });
  await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { pass_no: p.pass_no } }); // exit
  db.run('UPDATE passes SET to_time = ? WHERE id = ?', hoursFromNow(-1), p.id); // pretend it was due an hour ago

  const board = (await api('GET', '/api/gate/board', { token: tokens.guard })).data;
  assert.equal(board.overdue, 1);
  assert.ok(board.items[0].minutes_overdue >= 59);

  const r1 = jobs.runOnce();
  assert.equal(r1.overdue, 1, 'level-1 overdue alert raised');
  assert.equal(jobs.runOnce().overdue, 0, 'not raised twice');
  const guardNotes = (await api('GET', '/api/notifications', { token: tokens.guard })).data.items;
  assert.ok(guardNotes.some((n) => n.type === 'overdue'));
  assert.ok((await api('GET', '/api/notifications', { token: tokens.bala })).data.items.some((n) => n.type === 'overdue'));

  db.run('UPDATE passes SET to_time = ? WHERE id = ?', hoursFromNow(-3), p.id); // now > grace + 60 min escalation
  assert.equal(jobs.runOnce().overdue, 1, 'level-2 escalation');
  assert.ok((await api('GET', '/api/notifications', { token: tokens.admin })).data.items.some((n) => n.type === 'overdue_escalation'));

  const rt = await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { pass_no: p.pass_no } });
  assert.equal(rt.data.late, true);
  assert.ok(rt.data.late_minutes >= 179);
  assert.equal(rt.data.pass.is_late, true);
  const stats = (await api('GET', '/api/stats', { token: tokens.warden })).data;
  assert.equal(stats.late_returns_today, 1);
  assert.equal((await api('GET', '/api/movements?late=1', { token: tokens.warden })).data.total, 1);
});

test('too-early / ended windows, cancel, reject, expiry job', async () => {
  // too early: valid only from 1 day later
  const early = (await newPass(tokens.chitra, { from_time: hoursFromNow(24), to_time: hoursFromNow(30) })).data.pass;
  await api('POST', `/api/passes/${early.id}/approve`, { token: tokens.warden });
  const v = await api('POST', '/api/gate/verify', { token: tokens.guard, body: { pass_no: early.pass_no } });
  assert.equal(v.data.evaluation.ok, false);
  assert.equal(v.data.evaluation.code, 'too_early');
  assert.equal((await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { pass_no: early.pass_no } })).status, 409);
  // cancel works for owner, not for others
  assert.equal((await api('POST', `/api/passes/${early.id}/cancel`, { token: tokens.bala })).status, 403);
  assert.equal((await api('POST', `/api/passes/${early.id}/cancel`, { token: tokens.chitra })).data.pass.status, 'cancelled');
  assert.equal((await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { pass_no: early.pass_no } })).data.code, 'cancelled');

  // rejected
  const rej = (await newPass(tokens.chitra)).data.pass;
  const rr = await api('POST', `/api/passes/${rej.id}/reject`, { token: tokens.warden, body: { note: 'Exams tomorrow' } });
  assert.equal(rr.data.pass.status, 'rejected');
  assert.ok((await api('GET', '/api/notifications', { token: tokens.chitra })).data.items.some((n) => n.type === 'pass_rejected' && /Exams tomorrow/.test(n.body)));
  assert.equal((await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { pass_no: rej.pass_no } })).data.code, 'rejected');

  // expiry
  const exp = (await newPass(tokens.chitra)).data.pass;
  await api('POST', `/api/passes/${exp.id}/approve`, { token: tokens.warden });
  db.run('UPDATE passes SET to_time = ? WHERE id = ?', hoursFromNow(-1), exp.id);
  assert.equal(jobs.runOnce().expired, 1);
  assert.equal((await api('GET', `/api/passes/${exp.id}`, { token: tokens.chitra })).data.pass.status, 'expired');
});

test('geo-fence: admin config, circle + polygon maths, check endpoint', async () => {
  const fences = (await api('GET', '/api/geo/fences', { token: tokens.asha })).data.items;
  assert.ok(fences.length >= 1);
  for (const f of fences) await api('DELETE', `/api/geo/fences/${f.id}`, { token: tokens.admin });
  assert.equal((await api('POST', '/api/geo/fences', { token: tokens.asha, body: {} })).status, 403);
  assert.equal((await api('POST', '/api/geo/fences', { token: tokens.admin, body: { name: 'x', center_lat: 99, center_lng: 0, radius_m: 100 } })).status, 400);
  const c = await api('POST', '/api/geo/fences', { token: tokens.admin, body: { name: 'Campus', kind: 'campus', shape: 'circle', center_lat: 13.0, center_lng: 80.0, radius_m: 300 } });
  assert.equal(c.status, 201);
  tokens.campusFence = c.data.fence.id;

  const chk = (lat, lng, kind) => api('POST', '/api/geo/check', { token: tokens.asha, body: { lat, lng, kind } });
  assert.equal((await chk(13.0, 80.0)).data.inside, true);
  assert.equal((await chk(13.002, 80.0)).data.inside, true); // ~222 m
  const out = (await chk(13.01, 80.0)).data; // ~1.1 km
  assert.equal(out.inside, false);
  assert.ok(out.distance_m > 700 && out.distance_m < 900, `distance outside boundary was ${out.distance_m}`);
  assert.equal((await chk(13, 80, 'gate')).data.configured, false);

  // polygon fence (a square around 20,70)
  const poly = await api('POST', '/api/geo/fences', { token: tokens.admin, body: { name: 'Poly Gate', kind: 'gate', shape: 'polygon', polygon: [[20.001, 69.999], [20.001, 70.001], [19.999, 70.001], [19.999, 69.999]] } });
  assert.equal(poly.status, 201);
  assert.equal((await chk(20.0, 70.0, 'gate')).data.inside, true);
  assert.equal((await chk(20.01, 70.0, 'gate')).data.inside, false);
  await api('DELETE', `/api/geo/fences/${poly.data.fence.id}`, { token: tokens.admin });
});

test('geo-fence: breach detection, return-to-campus alert, no false alarms', async () => {
  const ping = (token, lat, lng, accuracy = 10) => api('POST', '/api/geo/ping', { token, body: { lat, lng, accuracy } });
  const guardNotes = async (type) => (await api('GET', '/api/notifications?limit=100', { token: tokens.guard })).data.items.filter((n) => n.type === type);

  // first ping outside => no alert (we only alert on observed crossings)
  assert.equal((await ping(tokens.bala, 13.05, 80.0)).data.inside, false);
  assert.equal((await guardNotes('geofence_breach')).length, 0);
  // bala comes in, then leaves with NO pass => breach
  assert.equal((await ping(tokens.bala, 13.0, 80.0)).data.inside, true);
  const leave = await ping(tokens.bala, 13.05, 80.0);
  assert.deepEqual(leave.data.events, ['left_without_pass']);
  assert.equal((await guardNotes('geofence_breach')).length, 1);
  assert.ok((await api('GET', '/api/notifications', { token: tokens.bala })).data.items.some((n) => n.type === 'geofence_warning'));
  // cool-down: leaving again immediately does not spam
  await ping(tokens.bala, 13.0, 80.0);
  await ping(tokens.bala, 13.05, 80.0);
  assert.equal((await guardNotes('geofence_breach')).length, 1);

  // inaccurate GPS never raises an alert
  await ping(tokens.chitra, 13.0, 80.0);
  const jitter = await ping(tokens.chitra, 13.05, 80.0, 900);
  assert.deepEqual(jitter.data.events, []);
  assert.equal(jitter.data.accurate, false);

  // approved student that walks out without a scan => left_without_scan
  const p = (await newPass(tokens.chitra)).data.pass;
  await api('POST', `/api/passes/${p.id}/approve`, { token: tokens.warden });
  await ping(tokens.chitra, 13.0, 80.0, 10);
  db.run('UPDATE student_location SET last_alert_at = NULL WHERE student_id = (SELECT id FROM users WHERE email = ?)', 'chitra@test.edu');
  assert.deepEqual((await ping(tokens.chitra, 13.05, 80.0, 10)).data.events, ['left_without_scan']);

  // now scan her out properly, she wanders back on campus => security told "return scan pending"
  await api('PUT', '/api/settings', { token: tokens.admin, body: { min_trip_seconds: 0 } });
  await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { pass_no: p.pass_no } });
  db.run('UPDATE student_location SET last_alert_at = NULL WHERE student_id = (SELECT id FROM users WHERE email = ?)', 'chitra@test.edu');
  const back = await ping(tokens.chitra, 13.0, 80.0, 10);
  assert.deepEqual(back.data.events, ['returned_to_campus']);
  assert.equal((await guardNotes('geofence_return')).length, 1);
  assert.equal(back.data.pass.status, 'out');
  const st = await api('GET', '/api/geo/status', { token: tokens.chitra });
  assert.equal(st.data.location.inside, true);
  assert.equal(st.data.pass.status, 'out');
  const trail = await api('GET', `/api/geo/trail/${p.student_id}`, { token: tokens.guard });
  assert.ok(trail.data.items.length >= 3);
  assert.equal((await ping(tokens.guard, 13, 80)).status, 403, 'only students ping');
  await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { pass_no: p.pass_no } }); // close it
});

test('gate geo-fence enforcement (guard device must be at the gate)', async () => {
  const gate = await api('POST', '/api/geo/fences', { token: tokens.admin, body: { name: 'Main Gate', kind: 'gate', shape: 'circle', center_lat: 13.0, center_lng: 80.0, radius_m: 50 } });
  await api('PUT', '/api/settings', { token: tokens.admin, body: { require_gate_geofence: true } });
  const p = (await newPass(tokens.asha)).data.pass;
  await api('POST', `/api/passes/${p.id}/approve`, { token: tokens.warden });

  const noLoc = await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { pass_no: p.pass_no } });
  assert.equal(noLoc.status, 422);
  assert.equal(noLoc.data.code, 'location_required');
  const far = await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { pass_no: p.pass_no, lat: 13.01, lng: 80.0 } });
  assert.equal(far.data.code, 'not_at_gate');
  const ok = await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { pass_no: p.pass_no, lat: 13.0001, lng: 80.0001, gate: 'Main Gate' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.action, 'exit');
  await api('PUT', '/api/settings', { token: tokens.admin, body: { require_gate_geofence: false } });
  await api('POST', '/api/gate/confirm', { token: tokens.guard, body: { pass_no: p.pass_no } });
  await api('DELETE', `/api/geo/fences/${gate.data.fence.id}`, { token: tokens.admin });
});

test('require_on_campus_to_request setting', async () => {
  await api('PUT', '/api/settings', { token: tokens.admin, body: { require_on_campus_to_request: true } });
  assert.equal((await newPass(tokens.bala)).status, 400, 'needs location');
  const off = await newPass(tokens.bala, { lat: 13.05, lng: 80.0 });
  assert.equal(off.status, 422);
  const on = await newPass(tokens.bala, { lat: 13.0, lng: 80.0 });
  assert.equal(on.status, 201);
  await api('POST', `/api/passes/${on.data.pass.id}/cancel`, { token: tokens.bala });
  await api('PUT', '/api/settings', { token: tokens.admin, body: { require_on_campus_to_request: false } });
});

test('notifications: read / read-all, SSE stream pushes live events', async () => {
  const list = (await api('GET', '/api/notifications', { token: tokens.asha })).data;
  assert.ok(list.unread > 0);
  await api('POST', `/api/notifications/${list.items[0].id}/read`, { token: tokens.asha });
  assert.equal((await api('GET', '/api/notifications', { token: tokens.asha })).data.unread, list.unread - 1);
  await api('POST', '/api/notifications/read-all', { token: tokens.asha });
  assert.equal((await api('GET', '/api/notifications', { token: tokens.asha })).data.unread, 0);

  // SSE
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/notifications/stream?token=${tokens.chitra}`, { signal: ctrl.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const reader = res.body.getReader();
  let buf = '';
  const readUntil = async (re) => {
    const dl = Date.now() + 4000;
    while (!re.test(buf) && Date.now() < dl) { const { value } = await reader.read(); buf += Buffer.from(value).toString(); }
    return re.test(buf);
  };
  assert.ok(await readUntil(/event: hello/));
  const p = (await newPass(tokens.chitra)).data.pass; // triggers 'pass_submitted' for chitra
  assert.ok(await readUntil(/event: notification[\s\S]*pass_submitted/), 'live notification arrived over SSE');
  ctrl.abort();
  await api('POST', `/api/passes/${p.id}/cancel`, { token: tokens.chitra });
});

test('settings + user management', async () => {
  assert.equal((await api('PUT', '/api/settings', { token: tokens.warden, body: { grace_minutes: 1 } })).status, 403);
  assert.equal((await api('PUT', '/api/settings', { token: tokens.admin, body: { grace_minutes: -4 } })).status, 400);
  assert.equal((await api('PUT', '/api/settings', { token: tokens.admin, body: { nonsense: 1 } })).status, 400);
  assert.equal((await api('PUT', '/api/settings', { token: tokens.admin, body: { grace_minutes: 15 } })).data.settings.grace_minutes, 15);

  const users = (await api('GET', '/api/users?role=student', { token: tokens.admin })).data.items;
  assert.ok(users.length >= 3 && !users.some((u) => 'password_hash' in u));
  const asha = users.find((u) => u.email === 'asha@test.edu');
  assert.equal((await api('PATCH', `/api/users/${asha.id}`, { token: tokens.admin, body: { active: false } })).data.user.active, 0);
  assert.equal((await api('POST', '/api/auth/login', { body: { email: 'asha@test.edu', password: 'Password@123' } })).status, 403);
  assert.equal((await api('GET', '/api/passes', { token: tokens.asha })).status, 401, 'existing sessions of a disabled user stop working');
  await api('PATCH', `/api/users/${asha.id}`, { token: tokens.admin, body: { active: true } });
  const me = (await api('GET', '/api/auth/me', { token: tokens.admin })).data.user;
  assert.equal((await api('PATCH', `/api/users/${me.id}`, { token: tokens.admin, body: { active: false } })).status, 400);
});

test('stats per role', async () => {
  const s = (await api('GET', '/api/stats', { token: tokens.guard })).data;
  for (const k of ['pending', 'out_now', 'overdue', 'exits_today', 'returns_today']) assert.ok(k in s, k);
  const mine = (await api('GET', '/api/stats', { token: tokens.bala })).data;
  assert.ok('returned' in mine && 'late_returns' in mine);
});
