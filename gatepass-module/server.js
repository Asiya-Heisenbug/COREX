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
const { db } = require('./src/db');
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

server.listen(cfg.port, () => {
  console.log('Gate Pass Management with Geo-Fencing');
  console.log(`  Database : ${cfg.dbPath} (${db.driver})`);
  console.log(`  Home     : ${scheme}://localhost:${cfg.port}/        (layout: ${cfg.layout})`);
  console.log(`  Layouts  : ${scheme}://localhost:${cfg.port}/layouts`);
  console.log(`  API      : ${scheme}://localhost:${cfg.port}/api/health`);
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1500).unref(); });
