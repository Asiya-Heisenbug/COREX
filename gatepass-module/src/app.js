'use strict';
const express = require('express');
const path = require('path');
const cfg = require('./config');
const { db } = require('./db');
const { cors, errorHandler, HttpError } = require('./http');
const { hashPassword } = require('./security');
const jobs = require('./services/jobs');
const routes = require('./routes/misc');

const PUBLIC_DIR = path.join(cfg.root, 'public');

/** The REST API as an Express router - mount it anywhere: app.use('/api', createApiRouter()) */
function createApiRouter() {
  const api = express.Router();
  api.use(express.json({ limit: '100kb' }));
  api.get('/health', (req, res) => res.json({ ok: true, time: new Date().toISOString(), db: db.driver }));
  api.use('/meta', routes.meta);
  api.use('/auth', require('./routes/auth'));
  api.use('/users', require('./routes/users'));
  api.use('/passes', require('./routes/passes'));
  api.use('/gate', require('./routes/gate'));
  api.use('/geo', require('./routes/geo'));
  api.use('/notifications', routes.notifications);
  api.use('/movements', routes.movements);
  api.use('/stats', routes.stats);
  api.use('/settings', routes.settings);
  api.use((req, res, next) => next(new HttpError(404, `No such API endpoint: ${req.method} ${req.originalUrl}`)));
  api.use(errorHandler); // JSON errors even when mounted inside someone else's Express app
  return api;
}

/** First-run bootstrap: create an admin + a placeholder campus boundary so the UI is usable immediately. */
function bootstrap() {
  if (db.get('SELECT COUNT(*) AS c FROM users').c === 0) {
    const email = process.env.ADMIN_EMAIL || 'admin@college.edu';
    const password = process.env.ADMIN_PASSWORD || 'Admin@12345';
    db.run(`INSERT INTO users(role,name,email,password_hash) VALUES('admin','Administrator',?,?)`, email, hashPassword(password));
    console.log(`\n  First run: created admin account  ${email}  /  ${password}   <- change this password!\n`);
  }
  if (db.get('SELECT COUNT(*) AS c FROM geofences').c === 0) {
    // Placeholder centre; the admin must set the real campus location (Geofence tab -> "Use my location").
    db.run(`INSERT INTO geofences(name,kind,shape,center_lat,center_lng,radius_m) VALUES('Main Campus','campus','circle',12.9716,77.5946,500)`);
  }
}

function createApp({ startJobs = true } = {}) {
  bootstrap();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(self)');
    next();
  });
  app.use('/api', cors, createApiRouter());

  // Which layout is the home page?  LAYOUT=classic|sidebar|<your-folder>  (public/layouts/<name>/index.html)
  app.get('/', (req, res) => res.redirect(`/layouts/${encodeURIComponent(req.query.layout || cfg.layout)}/index.html`));
  app.get('/layouts', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'layout-picker.html')));
  app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

  app.use(errorHandler);
  if (startJobs) jobs.start();
  return app;
}

/**
 * Add the module to an EXISTING Express app:
 *     require('./gatepass-module/src/app').mount(app, { staticPath: '/gatepass' });
 * -> API at /api/*, front-end kit + layouts at /gatepass/ (e.g. /gatepass/layouts/classic/index.html)
 */
function mount(app, { staticPath = '/gatepass', startJobs = true } = {}) {
  bootstrap();
  app.use('/api', cors, createApiRouter());
  app.use(staticPath, express.static(PUBLIC_DIR, { extensions: ['html'] }));
  if (startJobs) jobs.start();
  return app;
}

module.exports = { createApp, createApiRouter, bootstrap, mount, PUBLIC_DIR };
