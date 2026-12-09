CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'faculty', 'hod', 'campus_admin', 'event_coordinator', 'super_admin', 'student', 'security', 'maintenance', 'admin')),
    department    TEXT,
    phone         TEXT,
    mentor_id     INTEGER REFERENCES users(id),
    is_active     INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS blocks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE,
    description TEXT,
    is_active   INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS halls (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    block_id    INTEGER NOT NULL REFERENCES blocks(id),
    name        TEXT NOT NULL,
    type        TEXT NOT NULL DEFAULT 'hall',
    capacity    INTEGER NOT NULL CHECK (capacity > 0),
    facilities  TEXT NOT NULL DEFAULT '[]',   -- JSON array of strings
    description TEXT,
    is_active   INTEGER NOT NULL DEFAULT 1,
    UNIQUE (block_id, name)
);

CREATE TABLE IF NOT EXISTS bookings (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    hall_id      INTEGER NOT NULL REFERENCES halls(id),
    user_id      INTEGER NOT NULL REFERENCES users(id),
    title        TEXT NOT NULL,
    purpose      TEXT,
    attendees    INTEGER,
    booking_date TEXT NOT NULL,               -- YYYY-MM-DD
    start_time   TEXT NOT NULL,               -- HH:MM (24h)
    end_time     TEXT NOT NULL,               -- HH:MM (24h)
    status        TEXT NOT NULL DEFAULT 'PENDING_HOD'
                 CHECK (status IN ('PENDING_HOD', 'PENDING_ADMIN', 'APPROVED',
                                   'REJECTED_BY_HOD', 'REJECTED_BY_ADMIN', 'CANCELLED')),
    admin_remark TEXT,
    cancel_reason TEXT,
    completed_at TEXT,
    decided_by   INTEGER REFERENCES users(id),
    decided_at   TEXT,
    cancelled_by INTEGER REFERENCES users(id),
    cancelled_at TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (end_time > start_time)
);

CREATE INDEX IF NOT EXISTS idx_bookings_slot   ON bookings (hall_id, booking_date, status);
CREATE INDEX IF NOT EXISTS idx_bookings_overlap ON bookings (hall_id, booking_date, status, start_time, end_time);
CREATE INDEX IF NOT EXISTS idx_bookings_owner_status ON bookings (user_id, status, booking_date);
CREATE INDEX IF NOT EXISTS idx_bookings_user   ON bookings (user_id, booking_date);
CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings (status, booking_date);

CREATE TABLE IF NOT EXISTS notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id),
    booking_id INTEGER REFERENCES bookings(id),
    type       TEXT NOT NULL,
    title      TEXT NOT NULL,
    message    TEXT NOT NULL,
    link       TEXT,
    is_read    INTEGER NOT NULL DEFAULT 0,
    read_at    TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, is_read, id);
