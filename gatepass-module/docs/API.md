# REST API reference

Base: `/api`. JSON in/out. Authenticate with `Authorization: Bearer <token>` (from `/auth/login`).
Errors: `{ "error": "message", ...extra }` with HTTP 400 (invalid input), 401 (not signed in), 403 (wrong role),
404, 409 (conflict / invalid state), 422 (rule violation, e.g. bad QR or outside geo-fence), 429 (rate limit).
Gate errors include a machine-readable `code`: `invalid_qr`, `stale_qr`, `too_early`, `ended`, `pending`, `rejected`,
`cancelled`, `used`, `expired`, `duplicate_scan`, `location_required`, `not_at_gate`.

Roles: **S**tudent, **T**(staff: warden / HOD / faculty), **G**(security guard), **A**dmin.

## Auth
| | | Roles | |
|---|---|---|---|
| POST | `/auth/login` `{email,password}` | public | `{token,user}` (rate-limited) |
| GET | `/auth/me` | any | `{user}` |
| POST | `/auth/change-password` `{current,next}` | any | |

## Passes
| | | Roles | |
|---|---|---|---|
| POST | `/passes` `{reason_type,reason?,destination,from_time,to_time,lat?,lng?}` | S | creates `pending` pass; one active pass per student |
| GET | `/passes?status=a,b&q=&from=&to=&student_id=&limit=&offset=` | any | students see only their own; returns `{items,total}` |
| GET | `/passes/queue` | T,A | pending requests |
| GET | `/passes/mine/active` | S | `{pass}` or null |
| GET | `/passes/:id` | any (own) | `{pass, evaluation}` |
| POST | `/passes/:id/approve` `{note?}` / `/reject` `{note}` | T,A | |
| POST | `/passes/:id/cancel` | S (owner), A | pending/approved only |
| GET | `/passes/:id/qr` | S (owner), A | `{token, svg, data_url, expires_at, pass}` approved/out only |

Pass status: `pending → approved → out → returned`, or `rejected`, `cancelled`, `expired`.
Computed fields: `overdue`, `minutes_overdue`, `minutes_remaining`, `is_late`.

## Gate
| | | Roles | |
|---|---|---|---|
| POST | `/gate/verify` `{token}` or `{pass_no}` | G,A | read-only preview: `{pass, evaluation:{ok,action,late,reasons,code}}` |
| POST | `/gate/confirm` `{token|pass_no, gate?, lat?, lng?, note?}` | G,A | records exit (approved→out) or return (out→returned) automatically; flags late returns |
| GET | `/gate/board` | G,T,A | students currently out + overdue + last GPS state |
| GET | `/gate/recent` | G,A | your last 20 scans |

## Geo-fencing
| | | Roles | |
|---|---|---|---|
| GET | `/geo/fences` (`?all=1` admin) | any | |
| POST/PUT/DELETE | `/geo/fences[/:id]` | A | circle `{name,kind:'campus'|'gate',shape:'circle',center_lat,center_lng,radius_m}` or polygon `{shape:'polygon',polygon:[[lat,lng],...]}` |
| POST | `/geo/check` `{lat,lng,kind?}` | any | `{configured,inside,distance_m,fence}` |
| POST | `/geo/ping` `{lat,lng,accuracy}` | S | store position, detect boundary crossings, alert security/staff |
| GET | `/geo/status` | S | last known state |
| GET | `/geo/trail/:studentId` | T,G,A | last 100 pings |

## Notifications
`GET /notifications?unread=1&limit=` · `POST /notifications/:id/read` · `POST /notifications/read-all` ·
`GET /notifications/stream?token=<jwt>` (Server-Sent Events: `event: notification`, `data: {...}`).

## Other
`GET /movements?type=&from=&to=&student_id=&late=1&q=&limit=&offset=` (students: own only) · `GET /movements/export.csv` (T,G,A) ·
`GET /stats` · `GET|PUT /settings` (PUT: admin) · `GET /users`, `POST /users`, `PATCH /users/:id` (admin; staff can list students) ·
`GET /meta` and `GET /health` (public).

## Notification types
`pass_requested`, `pass_submitted`, `pass_approved`, `pass_rejected`, `pass_cancelled`, `pass_expired`, `exit_recorded`,
`return_recorded`, `late_return`, `overdue`, `overdue_escalation`, `geofence_breach`, `geofence_warning`, `geofence_return`, `geofence_info`.
