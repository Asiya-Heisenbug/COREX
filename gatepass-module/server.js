'use strict';
/**
 * Entry point:  npm start     (or  npm run dev  for auto-restart)
 *
 * Browsers only allow GPS and camera access on HTTPS (or http://localhost).
 * To test on phones over your LAN, either put this behind a TLS reverse proxy /
 * tunnel (ngrok, cloudflared, nginx) or set SSL_KEY and SSL_CERT (e.g. from mkcert).
 */
const fs = require('fs');
const http = require('http');
const https = require('https');
const cfg = require('./src/config');
const { close } = require('./src/mongo');
const jobs = require('./src/services/jobs');
const { createApp } = require('./src/app');

const app = createApp();
let server;
let scheme = 'http';
if (process.env.SSL_KEY && process.env.SSL_CERT) {
  server = https.createServer({ key: fs.readFileSync(process.env.SSL_KEY), cert: fs.readFileSync(process.env.SSL_CERT) }, app);
  scheme = 'https';
} else {
  server = http.createServer(app);
}

app.locals.ready.then(() => {
  const onListening = () => {
    console.log('Gate Pass Management with Geo-Fencing');
    console.log(`  Database : MongoDB ${cfg.mongoDbName}`);
    console.log(`  Home     : ${scheme}://localhost:${cfg.port}/        (layout: ${cfg.layout})`);
    console.log(`  Layouts  : ${scheme}://localhost:${cfg.port}/layouts`);
    console.log(`  API      : ${scheme}://localhost:${cfg.port}/api/health`);
  };
  if (cfg.host) server.listen(cfg.port, cfg.host, onListening);
  else server.listen(cfg.port, onListening);
}).catch((error) => {
  console.error('[startup] MongoDB initialization failed:', error);
  process.exitCode = 1;
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => {
  jobs.stop();
  server.close(async () => {
    await close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
});
