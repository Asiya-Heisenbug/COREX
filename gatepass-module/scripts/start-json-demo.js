'use strict';

const fs = require('fs');
const path = require('path');
const { MongoClient, ObjectId } = require('mongodb');

process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017';
process.env.MONGODB_DB = 'gatepass_json_demo';
process.env.PORT = process.env.GATEPASS_DEMO_PORT || '3001';
process.env.HOST = '127.0.0.1';
process.env.GATEPASS_USERS_FILE = path.resolve(__dirname, '..', 'fixtures', 'demo-users.json');

const fixture = JSON.parse(fs.readFileSync(process.env.GATEPASS_USERS_FILE, 'utf8'));
const roleNames = {
  student: 'STUDENT',
  faculty_staff: 'FACULTY',
  hod: 'HOD',
  security: 'SECURITY',
  super_admin: 'SUPER_ADMIN',
};

function asObjectId(value) {
  return value ? new ObjectId(String(value)) : null;
}

async function prepareWorkflowData() {
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const database = client.db(process.env.MONGODB_DB);
    for (const department of fixture.departments || []) {
      await database.collection('departments').updateOne(
        { _id: asObjectId(department._id) },
        { $set: { ...department, _id: asObjectId(department._id), hodUserId: asObjectId(department.hodUserId) } },
        { upsert: true }
      );
    }
    for (const user of fixture.users || []) {
      const departmentId = asObjectId(user.department_id);
      const studentProfile = user.studentProfile
        ? { ...user.studentProfile, mentorId: asObjectId(user.studentProfile.mentorId) }
        : undefined;
      const mirror = {
        ...user,
        _id: asObjectId(user._id),
        passwordHash: user.password_hash,
        roleName: roleNames[user.role],
        status: user.is_active ? 'ACTIVE' : 'DISABLED',
      };
      if (departmentId) {
        mirror.departmentId = departmentId;
        mirror.department_id = departmentId;
      }
      if (studentProfile) mirror.studentProfile = studentProfile;
      await database.collection('users').updateOne(
        { _id: mirror._id },
        { $set: mirror },
        { upsert: true }
      );
    }
  } finally {
    await client.close();
  }
}

prepareWorkflowData()
  .then(() => require('../server'))
  .catch((error) => {
    console.error('[demo] Failed to prepare isolated JSON demo data:', error);
    process.exitCode = 1;
  });
