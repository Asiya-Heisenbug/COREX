'use strict';
/**
 * Notification centre.
 *  - persists notifications in the DB (so they show up in the bell list / on next login)
 *  - pushes them live to connected browsers over Server-Sent Events (SSE)
 * To also send SMS / email / push, add a call inside `deliverExternal` below.
 */
const { db } = require('../db');

const clients = new Map(); // userId -> Set<res>

function deliverExternal(/* userId, notification */) {
  // Hook for SMS (Twilio/MSG91), email (nodemailer), FCM web-push, WhatsApp, ...
}

function push(userId, event, data) {
  const set = clients.get(userId);
  if (!set) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) {
    try { res.write(payload); } catch (_) { set.delete(res); }
  }
}

function notify(userId, { type, title, body = null, passId = null }) {
  if (!userId) return null;
  const r = db.run(
    'INSERT INTO notifications(user_id,type,title,body,pass_id) VALUES(?,?,?,?,?)',
    userId, type, title, body, passId
  );
  const n = db.get('SELECT * FROM notifications WHERE id = ?', r.lastInsertRowid);
  push(userId, 'notification', { ...n, read: !!n.read });
  deliverExternal(userId, n);
  return n;
}

function notifyRoles(roles, payload, exceptUserId = null) {
  const list = Array.isArray(roles) ? roles : [roles];
  const q = `SELECT id FROM users WHERE active = 1 AND role IN (${list.map(() => '?').join(',')})`;
  for (const u of db.all(q, ...list)) {
    if (u.id !== exceptUserId) notify(u.id, payload);
  }
}

function subscribe(userId, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`retry: 5000\n\n`);
  res.write(`event: hello\ndata: {"ok":true}\n\n`);
  if (!clients.has(userId)) clients.set(userId, new Set());
  clients.get(userId).add(res);
  const keepAlive = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) { /* closed */ } }, 25000);
  res.on('close', () => {
    clearInterval(keepAlive);
    const set = clients.get(userId);
    if (set) { set.delete(res); if (!set.size) clients.delete(userId); }
  });
}

module.exports = { notify, notifyRoles, subscribe, push };
