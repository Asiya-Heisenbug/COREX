'use strict';

const { getDb, objectId } = require('../mongo');
const { ROLE_NAMES } = require('./mongo-users');

const clients = new Map();

function notificationView(document) {
  return {
    id: document._id.toString(),
    type: document.type,
    title: document.title,
    body: document.message || null,
    message: document.message || null,
    read: !!document.isRead,
    created_at: document.createdAt.toISOString(),
    pass_id: document.entity && document.entity.type === 'gate_pass'
      ? document.entity.id.toString()
      : null,
  };
}

function push(userId, event, data) {
  const set = clients.get(String(userId));
  if (!set) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) {
    try {
      res.write(payload);
    } catch (error) {
      set.delete(res);
      if (set.size === 0) clients.delete(String(userId));
    }
  }
}

async function notify(userId, { type, title, body = null, passId = null }) {
  const recipient = objectId(String(userId || ''));
  if (!recipient) throw new Error('Cannot create a notification without a valid user id');
  const pass = passId ? objectId(String(passId)) : null;
  const document = {
    userId: recipient,
    title,
    message: body,
    type,
    isRead: false,
    createdAt: new Date(),
  };
  if (pass) document.entity = { type: 'gate_pass', id: pass };
  const result = await getDb().collection('notifications').insertOne(document);
  const stored = { ...document, _id: result.insertedId };
  const view = notificationView(stored);
  push(recipient.toString(), 'notification', view);
  return view;
}

async function notifyRoles(roles, payload, exceptUserId = null) {
  const names = new Set();
  for (const role of Array.isArray(roles) ? roles : [roles]) {
    if (role === 'admin') {
      names.add('SUPER_ADMIN');
      names.add('CAMPUS_ADMIN');
    } else {
      const name = Object.keys(ROLE_NAMES).find((key) => ROLE_NAMES[key] === role);
      if (name) names.add(name);
    }
  }
  if (!names.size) return [];
  const except = objectId(String(exceptUserId || ''));
  const users = await getDb().collection('users').find({
    status: 'ACTIVE',
    roleName: { $in: [...names] },
  }, { projection: { _id: 1 } }).toArray();
  const recipients = users.filter((user) => !except || !user._id.equals(except));
  return Promise.all(recipients.map((user) => notify(user._id.toString(), payload)));
}

function subscribe(userId, res) {
  const key = String(userId);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 5000\n\n');
  res.write('event: hello\ndata: {"ok":true}\n\n');
  if (!clients.has(key)) clients.set(key, new Set());
  clients.get(key).add(res);
  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch (_) {
      clearInterval(keepAlive);
      const set = clients.get(key);
      if (set) {
        set.delete(res);
        if (!set.size) clients.delete(key);
      }
    }
  }, 25000);
  res.on('close', () => {
    clearInterval(keepAlive);
    const set = clients.get(key);
    if (set) {
      set.delete(res);
      if (!set.size) clients.delete(key);
    }
  });
}

module.exports = { notify, notifyRoles, subscribe, push, notificationView };
