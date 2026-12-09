# Hall Booking Module

Online hall booking: requests, availability checking, date/time selection, admin approval, cancellation and automated notifications.

It is a **headless REST/JSON API** (Python + Flask + SQLite). It has no opinion about layout, so it works with **any front end** your team leader provides - plain HTML, React, Vue, Angular, Flutter web, etc. A framework-free JavaScript client (`client/hallbooking-client.js`) and a small demo page are included.

## Venues (pre-loaded)

| Block | Halls |
|---|---|
| **Garden Block** | Auditorium 1 (500), Auditorium 2 (300), Seminar Hall 1 (120), Seminar Hall 2 (100), Seminar Hall 3 (80) |
| Lotus Block | Conference Hall (60), Board Room (20), Mini Theatre (150) |
| Cedar Block | Seminar Hall 4 (90), Workshop Hall (50) |
| Orchid Block | Mini Auditorium (200), Open Air Theatre (600) |

Edit `app/seed.py` to change names/capacities (runs only on an empty database) - or use the admin API (`POST /api/blocks`, `POST /api/halls`) at any time.

The ticket-booking screen has a dedicated **Evening Block** set seeded
idempotently, including on an existing database:

| Hall | Capacity | Location |
|---|---:|---|
| Seminar Hall 1 | 70 | Second Floor |
| Seminar Hall 2 | 70 | Second Floor |
| Auditorium 1 | 250 | Ground Floor |

The bundled seating planner is a read-only visualization: enter an expected
student count to get the smallest suitable hall, then preview its compact
theatre-style seating layout. Seats are not clickable. Faculty and Event
Coordinator accounts can submit a hall request from the planner; seat tickets
remain available through the separate seat-reservation API.

## Quick start

```bash
cd hall-booking
python -m venv venv && source venv/bin/activate      # Windows: venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env                                  # optional - change SECRET_KEY & admin password!
python run.py
```

Open http://localhost:5000 for the demo page. API root: http://localhost:5000/api

**Default admin:** `admin@college.edu` / `Admin@123` (change in `.env` *before first run*, or log in and use `POST /api/auth/change-password`).

## Demo role accounts

| Role | Email | Password |
|---|---|---|
| Super Admin | superadmin@college.edu | Super@123 |
| Campus Administrator | campus.admin@college.edu | Campus@123 |
| HOD | hod.cse@college.edu | HOD@123 |
| Faculty | faculty.cse@college.edu | Faculty@123 |
| Event Coordinator | events@college.edu | Events@123 |
| Student (view only) | student@college.edu | Student@123 |

Run the tests: `python -m pytest -q`

## GatePass users and faculty mentors

GatePass can use this module's SQLite `users` table as its shared source for
accounts, passwords, roles, and active status. Before a student can request a
GatePass, an administrator must assign an active faculty member as their mentor
in the same department (when both departments are set). Update a student with
the admin-only `PUT /api/users/<student_id>` endpoint:

```json
{"mentor_id": 42}
```

The `mentor_id` column is added by the normal additive database migration when
the Hall Booking app starts. GatePass reads this database without writing to it.

Production: `gunicorn -w 2 -b 0.0.0.0:5000 wsgi:app` (or `docker build -t hallbooking . && docker run -p 5000:5000 -v $(pwd)/data:/srv/hall-booking/data hallbooking`). Set `SECRET_KEY`, `SERVE_DEMO=false` and `CORS_ORIGINS=https://your-frontend`.

For browser auth in production, use HTTPS and set `AUTH_COOKIE_SECURE=true`,
`APP_BASE_URL` to the public application URL, and an unpredictable `SECRET_KEY`.
Access/refresh tokens are HttpOnly cookies; the demo client uses a CSRF header
and does not persist bearer tokens in browser storage. `LEGACY_BEARER_TOKENS`
is off by default; enable it only for existing API clients that still require a
token in the JSON login response.

Run the notification/expiry/reminder worker alongside the web server:

```bash
python manage.py run-worker
```

It expires unreviewed requests after `PENDING_REQUEST_TTL_HOURS`, schedules
24-hour and 1-hour booking reminders, and drains the email outbox. Configure
SMTP variables for email delivery. For a one-time run, use
`python manage.py process-notifications`.

## Folder structure

```
hall-booking/
├── run.py / wsgi.py / manage.py     start dev server / production entry / DB maintenance
├── requirements.txt  Dockerfile  .env.example
├── app/
│   ├── __init__.py                  app factory, CORS, JSON error handling
│   ├── config.py                    all settings (env driven)
│   ├── schema.sql  db.py  seed.py   database, transactions, default blocks/halls/admin
│   ├── auth.py                      signed bearer tokens, login/admin guards
│   ├── services.py                  booking rules, conflict detection, slot grid
│   ├── notifications.py             in-app + optional e-mail notifications
│   └── routes/                      auth_routes, hall_routes, booking_routes, notification_routes
├── client/hallbooking-client.js     drop-in JS client for any front end
├── frontend-demo/index.html         working example UI (replace with your team's layout)
└── tests/test_api.py                automated API, auth and seat-booking tests
```

## How booking works

1. Faculty or Event Coordinator submits a hall, date, session, event title and attendee count. The request starts as **PENDING_HOD**; the requester and that department's HOD are notified.
2. The HOD can recommend it to Campus Admin (**PENDING_ADMIN**) or reject it (**REJECTED_BY_HOD**, reason required). HODs can only review requests in their own department.
3. Campus Admin can approve (**APPROVED**) or reject (**REJECTED_BY_ADMIN**, reason required), and only after an HOD recommendation. The requester and department HOD are notified.
4. The requester or an administrator can cancel an open or approved request (**CANCELLED**); the people involved are notified.

Booking statuses are limited to **PENDING_HOD**, **PENDING_ADMIN**, **APPROVED**,
**REJECTED_BY_HOD**, **REJECTED_BY_ADMIN**, and **CANCELLED**. During migration,
legacy `pending` rows become `PENDING_HOD`; `completed` rows become `APPROVED`
with their completion timestamp preserved in `completed_at`.

Rules enforced by the server (so every front end gets them for free):

- **No double booking.** Approved and active pending requests hold the whole slot; this is re-checked inside a locked database transaction at request and Campus Admin approval time. Hall-specific buffer minutes are included in overlap checks.
- When one request is approved, other pending requests overlapping it are rejected and their owners and HODs notified.
- Hours 08:00-20:00, 30-minute boundaries, minimum 30 min, maximum 12 h, no past dates/times, at most 90 days ahead, attendees must not exceed hall capacity. All configurable in `.env`.
- Admins' own bookings are auto-approved (`AUTO_APPROVE_ADMIN`).
- Requesters see only their own bookings; HOD queues are department-scoped and Campus Admin actions are role-checked by the server.
- Pending requests can be edited by the owner; started events can't be cancelled by the owner.

## Response format

```json
{ "success": true,  "data": { ... }, "meta": { "page": 1, "per_page": 25, "total": 3 } }
{ "success": false, "error": { "code": "slot_unavailable", "message": "…", "details": { … } } }
```

Browser authentication uses short-lived access cookies (15 minutes by default),
rotating refresh cookies (30 days when “Remember me” is enabled), and CSRF
protection. Existing API consumers can continue using bearer tokens when
`LEGACY_BEARER_TOKENS=true` is explicitly enabled. Password-reset links expire
after `PASSWORD_RESET_MAX_AGE` and are single-use.
Dates are `YYYY-MM-DD`; times are 24-hour `HH:MM`. Booking JSON uses `date`, `start_time`, `end_time` (the request also accepts `booking_date`).

Common error codes: `validation_error`, `slot_unavailable` (409), `outside_hours`, `past_date`, `capacity_exceeded`, `invalid_state` (409), `forbidden` (403), `unauthorized`/`token_expired` (401), `not_found` (404).

## API reference

| Method & path | Auth | Purpose |
|---|---|---|
| `POST /api/auth/register` | - | `{name,email,password,department?,phone?}` -> `{token,user}` |
| `POST /api/auth/login` | - | `{email,password}` -> `{token,user}` |
| `GET /api/auth/me` | user | Current user |
| `POST /api/auth/change-password` | user | `{current_password,new_password}` |
| `GET /api/blocks` | - | Blocks with nested halls |
| `GET /api/halls` | - | Filters: `block_id,type,min_capacity,q` |
| `GET /api/halls/{id}` | - | One hall (capacity, facilities…) |
| `GET /api/halls/{id}/availability?date=` | - | `open_time, close_time, bookings[], free_ranges[], slots[]` (each slot: `free / pending / booked / past`) |
| `GET /api/halls/{id}/seat-layout?date=&session=` | user | Capacity-based map for `morning` (08:00–12:00), `afternoon` (12:00–16:00), or `evening` (16:00–20:00) |
| `POST /api/seat-reservations` | user | `{hall_id,date,session,seats:[...]}`; reserves selected seats atomically |
| `GET /api/seat-reservations` | user | Current user's confirmed seat tickets |
| `POST /api/seat-reservations/{id}/cancel` | owner/admin | Cancel ticket and release seats |
| `POST /api/availability/check` | - | `{hall_id,date,start_time,end_time}` -> `{available, reason, conflicts[]}` |
| `GET /api/availability/search` | - | Halls free for `date,start_time,end_time` (+ `min_capacity,block_id,type`) |
| `GET /api/bookings/calendar` | optional | Occupancy feed: `date_from,date_to,hall_id,block_id,include_pending` |
| `POST /api/bookings` | user | `{hall_id,title,date,start_time,end_time,purpose?,attendees?}` |
| `GET /api/bookings` | user | Own bookings (admin: all). Filters: `status` (comma list), `hall_id, block_id, date, date_from, date_to, q, mine, user_id, page, per_page, order` |
| `GET /api/bookings/hod/pending` | HOD | Pending requests in the HOD's department |
| `GET /api/bookings/admin/pending` | Campus Admin | Requests recommended by an HOD |
| `GET /api/bookings/{id}` | owner/admin | One booking |
| `PUT /api/bookings/{id}` | owner/admin | Edit while pending |
| `POST /api/bookings/{id}/cancel` | owner/admin | `{reason?}` (reason required when admin cancels another's) |
| `POST /api/bookings/{id}/hod-review` | HOD | `{action:"recommend"}` or `{action:"reject",remark}` |
| `POST /api/bookings/{id}/approve` | Campus Admin | `{remark?}`; only `PENDING_ADMIN` |
| `POST /api/bookings/{id}/reject` | Campus Admin | `{remark}` required; only `PENDING_ADMIN` |
| `GET /api/bookings/stats/summary` | admin | Counts by status, today/upcoming, most booked halls |
| `GET /api/notifications` | user | `?unread=1`; `meta.unread_count` for a bell badge |
| `GET /api/notifications/unread-count` | user | `{unread_count}` |
| `POST /api/notifications/{id}/read` · `/read-all` | user | Mark read |
| `GET/PUT /api/notifications/preferences` | user | In-app/email/push channel preferences |
| `POST /api/blocks` · `PUT /api/blocks/{id}` | admin | Manage blocks (`is_active` hides one) |
| `POST /api/halls` · `PUT /api/halls/{id}` | admin | Manage halls (`is_active:false` stops new bookings) |
| `GET /api/users` · `PUT /api/users/{id}` | admin | List users, change role / disable |

## Connecting your team leader's front end

Any layout only needs to call these endpoints. Two ways:

**1. Use the bundled client** (works with React/Vue/Angular too - `import` it, or load with `<script>`):

```js
const api = new HallBookingClient("http://localhost:5000");
await api.login(email, password);
const blocks = await api.getBlocks();                         // build your venue picker
const day = await api.getAvailability(hallId, "2026-12-20");  // day.slots -> render your time grid
try {
  await api.createBooking({ hall_id: hallId, title: "Tech Talk", date: "2026-12-20",
                            start_time: "10:00", end_time: "12:00", attendees: 200 });
} catch (e) { alert(e.message); }                              // e.code, e.status, e.details also available
```

**2. Plain `fetch`:**

```js
const res = await fetch("http://localhost:5000/api/bookings", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
  body: JSON.stringify({ hall_id: 1, title: "Tech Talk", date: "2026-12-20", start_time: "10:00", end_time: "12:00" })
});
const json = await res.json();           // json.success, json.data, json.error.message
```

If the front end is served from a different address, put it in `CORS_ORIGINS`. If you'd rather host everything together, copy the team's HTML/CSS/JS into `frontend-demo/` (served at `/`) - no backend change needed.

## Notifications

Stored in the database for every event (submitted, approval needed, approved, rejected, auto-declined, cancelled, edited) and shown via `/api/notifications`. E-mails are sent too once you set `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM` in `.env`; without SMTP they are only logged, and the system works either way.

Ticket seats are generated from each hall's database `capacity`. The map shows
available, selected, already-booked, and current-user seats distinctly. Seat
reservations are protected by a SQLite write transaction and a database unique
constraint on hall/date/session/seat, so concurrent users cannot claim the
same seat. The UI refreshes seat availability every 15 seconds and the server
always rechecks availability when confirming.

## Notes

- Data lives in `data/hall_booking.db` (SQLite). Back up that file. `python manage.py reset-db` wipes it.
- For many simultaneous campus-wide users you can swap SQLite for PostgreSQL/MySQL by changing `app/db.py` (SQL is standard).
- Add rate limiting (e.g. via your reverse proxy) before exposing the login endpoint to the internet.
