'use strict';

const { getDb, defaultSettings, objectId } = require('../mongo');

const API_TO_DB = {
  approval_workflow: 'approvalWorkflow',
  late_return_thresholds: 'lateReturnThresholds',
  max_gps_accuracy_m: 'maxGpsAccuracyMeters',
  return_qr_validity_days: 'returnQrValidityDays',
  max_pass_hours: 'maxPassHours',
  early_exit_minutes: 'earlyExitMinutes',
  grace_minutes: 'graceMinutes',
  require_gate_geofence: 'requireGateGeofence',
  min_trip_seconds: 'minTripSeconds',
  reason_types: 'reasonTypes',
};

function toApiSettings(document) {
  const source = { ...defaultSettings, ...(document || {}) };
  return {
    approval_workflow: source.approvalWorkflow,
    late_return_thresholds: source.lateReturnThresholds,
    max_gps_accuracy_m: source.maxGpsAccuracyMeters,
    return_qr_validity_days: source.returnQrValidityDays,
    max_pass_hours: source.maxPassHours,
    early_exit_minutes: source.earlyExitMinutes,
    grace_minutes: source.graceMinutes,
    require_gate_geofence: source.requireGateGeofence,
    min_trip_seconds: source.minTripSeconds,
    reason_types: source.reasonTypes,
  };
}

async function getSettings() {
  const document = await getDb().collection('gate_pass_settings').findOne({ _id: 'gatepass' });
  return toApiSettings(document);
}

async function saveSettings(values, actorId) {
  const $set = { updatedAt: new Date() };
  const updatedBy = objectId(actorId);
  if (updatedBy) $set.updatedBy = updatedBy;
  for (const [key, value] of Object.entries(values)) {
    const dbKey = API_TO_DB[key];
    if (!dbKey) throw new Error(`Unsupported setting: ${key}`);
    $set[dbKey] = value;
  }
  const result = await getDb().collection('gate_pass_settings').updateOne(
    { _id: 'gatepass' },
    { $set }
  );
  if (!result.matchedCount) throw new Error('GatePass settings are not initialized');
  return getSettings();
}

module.exports = { API_TO_DB, toApiSettings, getSettings, saveSettings };
