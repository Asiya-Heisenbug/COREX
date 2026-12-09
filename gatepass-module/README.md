# Gate Pass Management with Geo-Fencing

Digital gate passes for a college campus: **request → staff approval → QR code → gate scan (exit) → GPS geo-fence
monitoring → gate scan (return)**, with live notifications and full exit/return history.

Built so that **any front-end layout** your teammate designs can plug in: the backend and a widget kit are
separate from the layout (see `docs/LAYOUTS.md`).

## Features

| Requirement | What is implemented |
|---|---|
| Digital gate pass requests | Student form (reason, destination, leave/return time), validation, one active pass at a time, cancel |
| Student verification | Role-based accounts (register no., department, hostel, guardian phone); disabled accounts are locked out instantly; guard sees photo-less ID card data to compare with the physical ID |
| Staff approval | Approval queue with student details, approve / reject with note, student notified, expiry of stale requests |
| QR-based gate verification | HMAC-signed QR codes (forgery and re-issue detection); camera scanner (BarcodeDetector + jsQR fallback) or typed pass number; allow/deny verdict screen; double-scan protection; time-window checks |
| GPS campus geo-fencing | Circle or polygon campus boundaries and gate zones (admin UI); students share GPS; alerts when someone leaves without a scan or comes back without a return scan; GPS-accuracy filter and alert cooldown against false alarms; optional rules: guard must be at the gate, student must be on campus to request |
| Exit and return tracking | Every scan is logged (who, when, gate, method, guard); late returns flagged; live "who is outside" board with overdue timers and last GPS state; CSV export |
| Notifications | In-app bell + live toasts over Server-Sent Events: request, approval, exit, return, late, overdue, escalation (to admin after N minutes), geo-fence breach. Hook for SMS/e-mail in `src/services/notifications.js` |
| Admin | Users, boundaries, business rules (grace period, max length, GPS interval, ...) |

Roles: **student**, **staff** (warden / HOD / faculty), **security** (gate guard), **admin**.

## Run it

Requires Node.js 18+ (22.5+ recommended: it includes SQLite, so no native build is needed if `better-sqlite3` fails to install).

```bash
npm install
npm run seed        # optional demo data
npm start           # http://localhost:3000
npm test            # end-to-end test of all rules
```

Demo accounts (after `npm run seed`; admin exists from first start):

| Role | Email | Password |
|---|---|---|
| Admin | admin@college.edu | Admin@12345 |
| Staff | warden@college.edu | Password@123 |
| Security | guard@college.edu | Password@123 |
| Student | arun@college.edu / priya@ / karthik@ / meena@college.edu | Password@123 |

**First things to do as admin:** change the admin password; open *Geo-fence*, stand on campus and press
"Use my location" to centre the campus boundary (the default is a placeholder in Bengaluru); set the radius or draw a polygon;
optionally add a *gate zone*; review *Rules*.

### Phones need HTTPS
Browsers only allow **GPS and the camera** on `https://` or `http://localhost`. For real phone testing use a tunnel
(`ngrok http 3000`, `cloudflared tunnel`) or local certificates:
`mkcert -install && mkcert localhost 192.168.1.10`, then `SSL_KEY=... SSL_CERT=... npm start`.
Typing the pass number at the gate works without a camera.

## Project structure

```
server.js                  entry point
src/
  config.js  db.js  security.js  http.js  geo.js
  routes/                  auth, users, passes, gate, geo, misc (notifications, movements, stats, settings, meta)
  services/passes.js       workflow + gate rules      services/geofencing.js  GPS ping processing + alerts
  services/jobs.js         expiry + overdue escalation services/notifications.js  DB + live SSE push
public/
  js/gp-loader.js          one-line integration       js/gp-sdk.js  JS client (window.GP)
  js/gp-ui.js              directives + base widget    js/gp-widgets-*.js  the <gp-...> widgets
  css/gp-widgets.css       theme (CSS variables)       vendor/jsQR.js  QR decoder fallback
  layouts/classic|sidebar  two complete sample layouts
  layouts/_blank           start a new layout here     layouts/_custom-markup  templates + SDK example
scripts/seed.js            demo data                   tests/e2e.test.js  automated tests
docs/LAYOUTS.md            how to plug in any layout   docs/API.md  REST reference
```

## Using it with a different layout

```bash
cp -r public/layouts/_blank public/layouts/my-layout     # edit index.html / add your CSS
LAYOUT=my-layout npm start
```
Add `<script src="../../js/gp-loader.js"></script>`, drop in `<gp-...>` widgets, theme with `--gp-*` variables.
Everything is explained in **docs/LAYOUTS.md**. React/Vue/Angular teams can use the SDK or the REST API directly
(set `CORS_ORIGIN` for a separate dev server).

### Add to an existing Express project
```js
const express = require('express');
const app = express();
require('./gatepass-module/src/app').mount(app, { staticPath: '/gatepass' });
app.listen(3000);   // API: /api/*   layouts: /gatepass/layouts/classic/index.html
```

## How the key rules work

* **QR code** = `GP1.<payload>.<HMAC signature>`. The payload holds the pass id and a nonce that changes when the pass is decided, so
  an old or forged code is rejected. The server always re-checks the pass status in the database, so a screenshot of a QR
  cannot be used after the pass is used, cancelled or expired.
* **Exit / return are automatic**: scanning an `approved` pass inside its window (minus the early-exit allowance) records the exit;
  scanning an `out` pass records the return. A return after *return time + grace* is flagged late.
* **Overdue**: a background job runs every minute. Past the grace period it alerts the student, approver and security;
  after the escalation time it alerts admins with the guardian's phone number.
* **Geo-fence alerts** use *observed crossings* (inside → outside) rather than a single reading, ignore inaccurate fixes, and are
  rate-limited to one alert per student per 30 minutes. Location pings are deleted after 30 days.
* Passwords use scrypt; sessions are signed tokens; login is rate-limited; all SQL is parameterised; all UI output is HTML-escaped.

## Production notes

Run behind HTTPS; set `JWT_SECRET` and `QR_SECRET` (otherwise generated into `data/`); back up `data/gatepass.db`;
change the demo passwords. GPS from a browser can be spoofed by a determined student: treat geo-fence alerts as a
supervision aid and the guard's QR scan as the source of truth.
