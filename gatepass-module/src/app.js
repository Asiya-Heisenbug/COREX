'use strict';
const express = require('express');
const path = require('path');
const cfg = require('./config');
const { initialize } = require('./mongo');
const { cors, errorHandler, HttpError } = require('./http');
const jobs = require('./services/jobs');
const routes = require('./routes/misc');

const PUBLIC_DIR = path.join(cfg.root, 'public');

/** The REST API as an Express router - mount it anywhere: app.use('/api', createApiRouter()) */
function createApiRouter() {
  const api = express.Router();
  api.use(express.json({ limit: '100kb' }));
  api.get('/health', (req, res) => res.json({ ok: true, time: new Date().toISOString(), db: cfg.mongoDbName }));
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

/** Connect to MongoDB and ensure module indexes and settings exist. */
function bootstrap() {
  return initialize();
}

function createApp({ startJobs = true } = {}) {
  const app = express();
  const ready = bootstrap().then(() => {
    if (startJobs) jobs.start();
  });
  app.locals.ready = ready;
  app.use((req, res, next) => ready.then(() => next()).catch(next));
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
  return app;
}

/**
 * Add the module to an EXISTING Express app:
 *     require('./gatepass-module/src/app').mount(app, { staticPath: '/gatepass' });
 * -> API at /api/*, front-end kit + layouts at /gatepass/ (e.g. /gatepass/layouts/classic/index.html)
 */
function mount(app, { staticPath = '/gatepass', startJobs = true } = {}) {
  const ready = bootstrap().then(() => {
    if (startJobs) jobs.start();
  });
  app.locals.ready = ready;
  app.use((req, res, next) => ready.then(() => next()).catch(next));
  app.use('/api', cors, createApiRouter());
  app.use(staticPath, express.static(PUBLIC_DIR, { extensions: ['html'] }));
  return app;
}

module.exports = { createApp, createApiRouter, bootstrap, mount, PUBLIC_DIR };
