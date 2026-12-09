'use strict';

const { MongoClient, ObjectId } = require('mongodb');
const cfg = require('./config');

const defaultSettings = {
  approvalWorkflow: ['MENTOR', 'HOD'],
  lateReturnThresholds: [
    { maxMinutes: 0, classification: 'ON_TIME' },
    { maxMinutes: 10, classification: 'MINOR_DELAY' },
    { maxMinutes: 20, classification: 'MODERATE_DELAY' },
    { maxMinutes: 30, classification: 'MAJOR_DELAY' },
    { maxMinutes: Number.MAX_SAFE_INTEGER, classification: 'SEVERE_DELAY' },
  ],
  maxGpsAccuracyMeters: 100,
  returnQrValidityDays: 30,
  maxPassHours: 72,
  earlyExitMinutes: 15,
  graceMinutes: 0,
  requireGateGeofence: false,
  minTripSeconds: 60,
  reasonTypes: ['Medical', 'Home visit', 'Personal / Shopping', 'Internship / Interview', 'Event / Competition', 'Other'],
};

let client;
let db;
let connection;

async function connect() {
  if (db) return db;
  if (!connection) {
    if (!cfg.mongoUri) throw new Error('MONGODB_URI is not configured. Set it in campus-db/.env or gatepass-module/.env.');
    client = new MongoClient(cfg.mongoUri, { serverSelectionTimeoutMS: 10000 });
    const connectingClient = client;
    connection = connectingClient.connect()
      .then(() => {
        db = connectingClient.db(cfg.mongoDbName);
        return db;
      })
      .catch(async (error) => {
        try {
          await connectingClient.close();
        } catch (closeError) {
          console.error('[mongodb] failed to close after connection error:', closeError);
        }
        connection = null;
        client = null;
        throw error;
      });
  }
  return connection;
}

function getDb() {
  if (!db) throw new Error('MongoDB is not connected; call connect() before using the database.');
  return db;
}

async function initialize() {
  const database = await connect();
  await Promise.all([
    database.collection('gate_passes').createIndex({ passNo: 1 }, { unique: true, sparse: true }),
    database.collection('gate_passes').createIndex({ activeKey: 1 }, { unique: true, sparse: true }),
    database.collection('gate_passes').createIndex({ exitQrTokenHash: 1 }, { unique: true, sparse: true }),
    database.collection('gate_passes').createIndex({ returnQrTokenHash: 1 }, { unique: true, sparse: true }),
    database.collection('gate_passes').createIndex({ status: 1, departmentId: 1, expectedReturn: 1 }),
    database.collection('gate_passes').createIndex({ status: 1, expectedReturn: 1 }),
    database.collection('notifications').createIndex({ userId: 1, isRead: 1, createdAt: -1 }),
    database.collection('audit_logs').createIndex({ entity: 1, entityId: 1, at: -1 }),
    database.collection('geofences').createIndex({ kind: 1, active: 1 }),
  ]);
  await database.collection('gate_pass_settings').updateOne(
    { _id: 'gatepass' },
    { $setOnInsert: { ...defaultSettings, updatedAt: new Date() } },
    { upsert: true }
  );
  await database.collection('geofences').updateMany(
    { kind: { $exists: false } },
    { $set: { kind: 'CAMPUS' } }
  );
  return database;
}

async function close() {
  if (client) await client.close();
  client = null;
  db = null;
  connection = null;
}

function objectId(value) {
  if (value instanceof ObjectId) return value;
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) return null;
  return new ObjectId(value);
}

module.exports = { connect, initialize, getDb, close, objectId, ObjectId, defaultSettings };
