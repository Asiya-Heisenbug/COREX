'use strict';

const { getDb, objectId } = require('../mongo');

async function audit(userId, action, entity, entityId = null, meta = null) {
  const actor = objectId(String(userId || ''));
  if (!actor) throw new Error('Cannot write an audit log without a valid user id');
  const document = { userId: actor, action, entity, at: new Date() };
  const target = entityId ? objectId(String(entityId)) : null;
  if (target) document.entityId = target;
  if (meta && typeof meta === 'object' && !Array.isArray(meta)) document.meta = meta;
  await getDb().collection('audit_logs').insertOne(document);
}

module.exports = { audit };
