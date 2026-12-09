# GatePass API

All endpoints are under `/api`. Authenticated requests use `Authorization: Bearer <token>`. Login returns a
short-lived session token; the user is reloaded from MongoDB on each request so disabled accounts lose access.
GatePass authenticates against Campus Operations `users` and does not change account records or password hashes.

## Authentication and directory

| Method | Path | Access | Purpose |
|---|---|---|---|
| POST | `/auth/login` | Public | `{email,password}` -> `{token,user}` |
| GET | `/auth/me` | Signed in | Current account |
| POST | `/auth/change-password` | Signed in | Returns 403; change passwords in Campus Operations |
| GET | `/users?role=&q=&active=` | Admin, assigned faculty/HOD | Read-only account directory |

## Passes and approvals

| Method | Path | Access | Purpose |
|---|---|---|---|
| POST | `/passes` | Student | Create a pass with `reason_type`, `destination`, `from_time`, `to_time`, and optional `reason` |
| GET | `/passes` | Signed in | List passes; students and assigned faculty/HOD are scoped to their records |
| GET | `/passes/queue` | Faculty, HOD, admin | Pending approval queue |
| GET | `/passes/mine/active` | Student | Current active pass |
| GET | `/passes/:id` | Owner, assigned approver, admin | Pass and current scan evaluation |
| POST | `/passes/:id/approve` | Assigned approver | Approve the current stage |
| POST | `/passes/:id/reject` | Assigned approver | Reject with `{note}` |
| POST | `/passes/:id/cancel` | Owner, admin | Cancel a pending or approved pass |
| GET | `/passes/:id/qr` | Owner, admin | Separate `exit_token` and `return_token`, QR SVG/data URLs, and expiry values |

Approval stages are read in order from `gate_pass_settings.approvalWorkflow`; supported levels are `MENTOR`,
`FACULTY`, `HOD`, and `CAMPUS_ADMIN`. Stage decisions are saved in `gate_passes.approvals`.

The exit QR is valid only for an approved pass. The return QR becomes valid only after the exit scan. Both
tokens are random, one-use values; the database stores a SHA-256 hash for lookup and an authenticated encrypted
copy for QR display. Scans are atomically recorded in the pass's embedded `movements` array.

## Security gate and geofences

| Method | Path | Access | Purpose |
|---|---|---|---|
| POST | `/gate/verify` | Security, admin | Read-only preview using `{token}` or `{pass_no}` |
| POST | `/gate/confirm` | Security, admin | Confirm a scan with GPS `{lat,lng,accuracy}`, optional `gate` and `note` |
| POST | `/gate/scan` | Security, admin | Alias for `/gate/confirm` |
| GET | `/gate/board` | Security, admin | Students currently outside, overdue state, and last scan fence result |
| GET | `/gate/recent` | Security, admin | Current guard's recent scans |
| GET | `/geo/fences` | Signed in | Active fences; admins may pass `?all=1` |
| POST | `/geo/fences` | Admin | Create a circle or polygon fence |
| PUT | `/geo/fences/:id` | Admin | Update a fence |
| DELETE | `/geo/fences/:id` | Admin | Delete a fence |
| POST | `/geo/check` | Security, admin | Check a supplied coordinate against active fences |

Gate confirmation always requires a valid security-device position and accuracy. If
`requireGateGeofence` is enabled, an outside or unconfigured boundary blocks the scan unless
`override_geofence: true` and a non-empty `note` are supplied. Overrides are recorded in `audit_logs`.

Continuous student GPS endpoints (`/geo/ping`, `/geo/status`, `/geo/trail/:studentId`) return `410 Gone`.
No student position is collected during pass requests or background use.

## Notifications, reports, and settings

| Method | Path | Access | Purpose |
|---|---|---|---|
| GET | `/notifications?unread=1&limit=30` | Signed in | Notification inbox |
| GET | `/notifications/stream?token=...` | Signed in | Server-sent notification stream |
| POST | `/notifications/read-all` | Signed in | Mark notifications read |
| POST | `/notifications/:id/read` | Signed in | Mark one notification read |
| GET | `/movements` | Signed in | Paginated movement history; scoped for students/faculty/HOD |
| GET | `/movements/export.csv` | Faculty, HOD, security, admin | CSV report (up to 20,000 rows) |
| GET | `/stats` | Signed in | Dashboard counters |
| GET | `/settings` | Signed in | Current workflow, geofence, time, and late-return settings |
| PUT | `/settings` | Admin | Update validated settings |
| GET | `/meta` | Public | Layouts, roles, reasons, and public configuration |
| GET | `/health` | Public | Service health |

Settings use API names in snake_case. `approval_workflow` is an ordered list of approval levels.
`late_return_thresholds` is an ordered list of `{maxMinutes,classification}` entries. Supported classifications
are `ON_TIME`, `MINOR_DELAY`, `MODERATE_DELAY`, `MAJOR_DELAY`, and `SEVERE_DELAY`.
