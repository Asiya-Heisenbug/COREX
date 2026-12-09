# GatePass

GatePass is a standalone module using the Campus Operations MongoDB database. It authenticates existing `users`
with bcrypt, follows configurable approval stages, issues separate one-use exit and return QR codes, records
security gate scans, and stores geofence results, notifications, and audit records in the existing collections.

## Run

Requires Node.js 18+ and access to the configured MongoDB database.

```powershell
npm install
npm start
npm test
```

The app loads Mongo configuration from `campus-db/.env` first, then `gatepass-module/.env`. Copy
[.env.example](./.env.example) to `.env` if you want to configure GatePass separately:

```dotenv
MONGODB_URI=mongodb://127.0.0.1:27017
MONGODB_DB=CODEX
PORT=3000
```

On startup, GatePass creates its indexes and default `gate_pass_settings` document. It does not create, seed,
or modify Campus Operations users or passwords. Set up the database schema through the Campus Operations
setup workflow before starting GatePass. Do not use demo credentials in production.

### Local JSON demo

Run `npm run demo:json` to serve the demo on `http://localhost:3001`. Authentication and the users directory
read the fake accounts from [fixtures/demo-users.json](./fixtures/demo-users.json). Other GatePass data uses
the isolated local MongoDB database `gatepass_json_demo`; this command overrides the Campus Operations
connection settings and does not connect to `COREX`. A local MongoDB service must be running.

Demo sign-in: `student@demo.test` / `DemoPass!2026` (the same demo password works for the other fixture users).
The JSON user fixture is read-only; account creation and password changes remain disabled in GatePass.

## Workflow

1. A student requests a pass with a reason, destination, exit time, and expected return time.
2. The ordered approval workflow in `gate_pass_settings` determines the approvers. The default is mentor, then HOD.
3. Final approval creates separate random exit and return QR tokens. Only token hashes are used to verify scans;
   encrypted copies are stored so the student can retrieve the QR images.
4. Security explicitly confirms each scan. GPS coordinates and reported accuracy are submitted only from the
   security device during confirmation. The server calculates campus/gate geofence membership.
5. Exit and return scans are atomically accepted once each and embedded in `gate_passes.movements`.
   A return after `expectedReturn` receives a configured delay classification.
6. Overdue passes generate notifications. Gate overrides require a reason and are written to `audit_logs`.

Continuous student location tracking is disabled. The `/api/geo/ping`, `/api/geo/status`, and
`/api/geo/trail/:studentId` endpoints return `410 Gone`; student GPS is not stored outside gate scans.

## Roles

GatePass maps Campus Operations roles as follows: `STUDENT` to student, `FACULTY` to faculty,
`HOD` to HOD, `SECURITY` to security, and `CAMPUS_ADMIN`/`SUPER_ADMIN` to admin. Account status and
password hashes remain owned by Campus Operations. GatePass's users directory is read-only.

## Geofences

Campus administrators configure active campus and gate circles or polygons in the GatePass admin screen.
When `require_gate_geofence` is enabled, scans outside the configured boundary are blocked unless an operator
submits an audited override with a reason. Configure real coordinates before enabling this enforcement.

## Tests

`npm test` runs isolated unit tests for QR protection, gate decision rules, late classifications, geofence
math, and settings mapping. It does not connect to or modify MongoDB.

## Layouts and API

The module serves the sample layouts in `public/layouts`. See [docs/LAYOUTS.md](./docs/LAYOUTS.md) for using
the widget kit and [docs/API.md](./docs/API.md) for endpoint details.

For phone camera/GPS access, serve the app over HTTPS; browsers allow these features on `http://localhost`
as well.
