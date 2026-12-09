'use strict';
/**
 * Demo data:  npm run seed
 * Creates sample users for every role, a campus + gate fence and a few passes in different states.
 * Safe to run more than once (skips users that already exist).
 *
 *   admin     admin@college.edu     Admin@12345   (created on first server start)
 *   staff     warden@college.edu    Password@123
 *   security  guard@college.edu     Password@123
 *   student   arun@college.edu      Password@123   (reg 21CS001)  + priya / karthik / meena
 */
const { db } = require('../src/db');
const { hashPassword, randomNonce, randomPassNo } = require('../src/security');
const { bootstrap } = require('../src/app');

bootstrap();
const PASSWORD = 'Password@123';
const mk = (role, name, email, extra = {}) => {
  const ex = db.get('SELECT id FROM users WHERE email = ?', email);
  if (ex) return ex.id;
  return db.run(
    `INSERT INTO users(role,name,email,password_hash,reg_no,department,year,hostel,phone,guardian_phone) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    role, name, email, hashPassword(PASSWORD), extra.reg_no || null, extra.department || null, extra.year || null, extra.hostel || null, extra.phone || null, extra.guardian_phone || null
  ).lastInsertRowid;
};

const warden = mk('staff', 'Dr. Lakshmi Narayanan', 'warden@college.edu', { department: 'Hostel Administration', phone: '9000000001' });
mk('staff', 'Prof. Ravi Kumar', 'hod.cse@college.edu', { department: 'CSE', phone: '9000000002' });
const guard = mk('security', 'Murugan (Main Gate)', 'guard@college.edu', { phone: '9000000003' });
const arun = mk('student', 'Arun Kumar', 'arun@college.edu', { reg_no: '21CS001', department: 'CSE', year: 'III', hostel: 'Block A', phone: '9876500001', guardian_phone: '9876500101' });
const priya = mk('student', 'Priya Sharma', 'priya@college.edu', { reg_no: '21EC014', department: 'ECE', year: 'III', hostel: 'Block C', phone: '9876500002', guardian_phone: '9876500102' });
const karthik = mk('student', 'Karthik R', 'karthik@college.edu', { reg_no: '22ME027', department: 'MECH', year: 'II', hostel: 'Block B', phone: '9876500003', guardian_phone: '9876500103' });
const meena = mk('student', 'Meena Iyer', 'meena@college.edu', { reg_no: '22IT009', department: 'IT', year: 'II', hostel: 'Block C', phone: '9876500004', guardian_phone: '9876500104' });

if (!db.get(`SELECT 1 FROM geofences WHERE kind = 'gate'`)) {
  db.run(`INSERT INTO geofences(name,kind,shape,center_lat,center_lng,radius_m) VALUES('Main Gate','gate','circle',12.9716,77.5946,60)`);
}

const H = 3600 * 1000;
const iso = (offsetHours) => new Date(Date.now() + offsetHours * H).toISOString();
function pass(student, status, fromH, toH, reason_type, destination, extra = {}) {
  if (db.get('SELECT 1 FROM passes WHERE student_id = ? AND status IN (?,?,?)', student, 'pending', 'approved', 'out') && ['pending', 'approved', 'out'].includes(status)) return;
  const id = db.run(
    `INSERT INTO passes(pass_no,student_id,reason_type,reason,destination,from_time,to_time,status,approver_id,decided_at,qr_nonce,exit_at,return_at,is_late,late_minutes)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    randomPassNo(), student, reason_type, extra.reason || null, destination, iso(fromH), iso(toH), status,
    status === 'pending' ? null : warden, status === 'pending' ? null : iso(fromH - 2), randomNonce(),
    extra.exit_at || null, extra.return_at || null, extra.is_late ? 1 : 0, extra.late_minutes || 0
  ).lastInsertRowid;
  if (extra.exit_at) db.run(`INSERT INTO movements(pass_id,student_id,type,at,guard_id,gate,method) VALUES(?,?,?,?,?,?,?)`, id, student, 'exit', extra.exit_at, guard, 'Main Gate', 'qr');
  if (extra.return_at) db.run(`INSERT INTO movements(pass_id,student_id,type,at,guard_id,gate,method,is_late) VALUES(?,?,?,?,?,?,?,?)`, id, student, 'return', extra.return_at, guard, 'Main Gate', 'qr', extra.is_late ? 1 : 0);
}

pass(priya, 'pending', 1, 6, 'Medical', 'City Hospital', { reason: 'Dental appointment' });
pass(karthik, 'approved', 0.5, 5, 'Home visit', 'Home - Salem', { reason: 'Family function' });
pass(meena, 'returned', -30, -26, 'Personal / Shopping', 'Mall', { exit_at: iso(-29.5), return_at: iso(-26.2), is_late: false });
pass(arun, 'returned', -50, -46, 'Internship / Interview', 'Tech Park', { exit_at: iso(-49.8), return_at: iso(-45.5), is_late: true, late_minutes: 30 });

console.log('Seed complete. All demo users use password: ' + PASSWORD);
console.log('  admin@college.edu (Admin@12345) | warden@college.edu | guard@college.edu | arun@college.edu | priya@college.edu | karthik@college.edu | meena@college.edu');
