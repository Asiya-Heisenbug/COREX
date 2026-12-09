import sqlite3
from contextlib import contextmanager
from pathlib import Path

from flask import current_app, g

SCHEMA_FILE = Path(__file__).with_name("schema.sql")


def _connect(path):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    # isolation_level=None -> autocommit; we open explicit transactions ourselves
    conn = sqlite3.connect(path, timeout=15, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


def get_db():
    if "db" not in g:
        g.db = _connect(current_app.config["DB_PATH"])
    return g.db


def close_db(_exc=None):
    db = g.pop("db", None)
    if db is not None:
        db.close()


@contextmanager
def transaction(db):
    """BEGIN IMMEDIATE takes the write lock up-front, so the
    'check for conflicts then insert/approve' sequence can never race."""
    db.execute("BEGIN IMMEDIATE")
    try:
        yield db
        db.execute("COMMIT")
    except BaseException:
        db.execute("ROLLBACK")
        raise


def init_db(app):
    from .seed import seed_defaults

    conn = _connect(app.config["DB_PATH"])
    try:
        conn.executescript(SCHEMA_FILE.read_text(encoding="utf-8"))
        migrations = {
            "halls": [
                ("building", "TEXT"), ("floor", "TEXT"), ("photos", "TEXT NOT NULL DEFAULT '[]'"),
                ("status", "TEXT NOT NULL DEFAULT 'active'"), ("buffer_minutes", "INTEGER NOT NULL DEFAULT 0"),
            ],
            "bookings": [
                ("department", "TEXT"), ("facilities_requested", "TEXT NOT NULL DEFAULT '[]'"),
                ("expires_at", "TEXT"), ("version", "INTEGER NOT NULL DEFAULT 1"),
                ("series_id", "TEXT"), ("recurrence_rule", "TEXT"), ("completed_at", "TEXT"),
            ],
            "users": [
                ("force_password_change", "INTEGER NOT NULL DEFAULT 0"),
                ("failed_login_attempts", "INTEGER NOT NULL DEFAULT 0"),
                ("locked_until", "TEXT"),
                ("token_version", "INTEGER NOT NULL DEFAULT 0"),
                ("mentor_id", "INTEGER REFERENCES users(id)"),
            ],
            "notifications": [("link", "TEXT"), ("read_at", "TEXT")],
        }
        for table, columns in migrations.items():
            existing = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}
            for name, definition in columns:
                if name not in existing:
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {definition}")

        conn.executescript("""
        CREATE TABLE IF NOT EXISTS password_reset_tokens (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id),
            token_hash TEXT NOT NULL UNIQUE,
            expires_at TEXT NOT NULL,
            used_at TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS auth_throttles (
            throttle_key TEXT PRIMARY KEY,
            attempts INTEGER NOT NULL DEFAULT 0,
            locked_until TEXT,
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS notification_preferences (
            user_id INTEGER PRIMARY KEY REFERENCES users(id),
            in_app INTEGER NOT NULL DEFAULT 1,
            email INTEGER NOT NULL DEFAULT 1,
            push INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS email_outbox (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            recipient TEXT NOT NULL,
            subject TEXT NOT NULL,
            body TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            claimed_at TEXT,
            available_at TEXT NOT NULL DEFAULT (datetime('now')),
            sent_at TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_email_outbox_ready ON email_outbox (sent_at, available_at);
        CREATE TABLE IF NOT EXISTS notification_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id),
            booking_id INTEGER REFERENCES bookings(id),
            kind TEXT NOT NULL,
            scheduled_at TEXT NOT NULL,
            sent_at TEXT,
            UNIQUE(user_id, booking_id, kind)
        );
        CREATE TABLE IF NOT EXISTS blocked_slots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            hall_id INTEGER NOT NULL REFERENCES halls(id),
            start_at TEXT NOT NULL,
            end_at TEXT NOT NULL,
            reason TEXT,
            created_by INTEGER REFERENCES users(id),
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_blocked_slots_hall ON blocked_slots (hall_id, start_at, end_at);
        CREATE TABLE IF NOT EXISTS audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            booking_id INTEGER REFERENCES bookings(id),
            actor_id INTEGER REFERENCES users(id),
            action TEXT NOT NULL,
            details TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS waitlist (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            hall_id INTEGER NOT NULL REFERENCES halls(id),
            user_id INTEGER NOT NULL REFERENCES users(id),
            booking_date TEXT NOT NULL,
            start_time TEXT NOT NULL,
            end_time TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'waiting',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_waitlist_slot ON waitlist (hall_id, booking_date, start_time, end_time);
        CREATE TABLE IF NOT EXISTS seat_reservations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            hall_id INTEGER NOT NULL REFERENCES halls(id),
            user_id INTEGER NOT NULL REFERENCES users(id),
            booking_date TEXT NOT NULL,
            session_key TEXT NOT NULL,
            start_time TEXT NOT NULL,
            end_time TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','cancelled')),
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(hall_id,user_id,booking_date,session_key,status)
        );
        CREATE INDEX IF NOT EXISTS idx_seat_reservations_session
            ON seat_reservations (hall_id,booking_date,session_key,status);
        CREATE TABLE IF NOT EXISTS seat_assignments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            reservation_id INTEGER NOT NULL REFERENCES seat_reservations(id),
            hall_id INTEGER NOT NULL REFERENCES halls(id),
            booking_date TEXT NOT NULL,
            session_key TEXT NOT NULL,
            seat_number INTEGER NOT NULL,
            UNIQUE(hall_id,booking_date,session_key,seat_number)
        );
        CREATE INDEX IF NOT EXISTS idx_seat_assignments_owner
            ON seat_assignments (reservation_id,seat_number);
        """)
        outbox_columns = {row["name"] for row in conn.execute("PRAGMA table_info(email_outbox)")}
        if "claimed_at" not in outbox_columns:
            conn.execute("ALTER TABLE email_outbox ADD COLUMN claimed_at TEXT")
        _migrate_role_and_booking_constraints(conn)
        seed_defaults(conn, app.config)
    finally:
        conn.close()


def _migrate_role_and_booking_constraints(conn):
    user_sql = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='users'"
    ).fetchone()["sql"]
    booking_sql = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='bookings'"
    ).fetchone()["sql"]
    rebuild_users = "'faculty'" not in user_sql
    rebuild_bookings = "'PENDING_HOD'" not in booking_sql or "completed_at" not in booking_sql
    if not rebuild_users and not rebuild_bookings:
        return

    conn.execute("PRAGMA foreign_keys=OFF")
    try:
        conn.execute("BEGIN IMMEDIATE")
        if rebuild_users:
            conn.execute("""
            CREATE TABLE users_migrated (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'user'
                    CHECK (role IN ('user','faculty','hod','campus_admin','event_coordinator',
                                    'super_admin','student','security','maintenance','admin')),
                department TEXT,
                phone TEXT,
                is_active INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                force_password_change INTEGER NOT NULL DEFAULT 0,
                failed_login_attempts INTEGER NOT NULL DEFAULT 0,
                locked_until TEXT,
                token_version INTEGER NOT NULL DEFAULT 0
            )
            """)
            conn.execute("""
            INSERT INTO users_migrated
            SELECT id,name,email,password_hash,role,department,phone,is_active,created_at,
                   force_password_change,failed_login_attempts,locked_until,token_version
            FROM users
            """)
            conn.execute("DROP TABLE users")
            conn.execute("ALTER TABLE users_migrated RENAME TO users")
        if rebuild_bookings:
            conn.execute("""
            CREATE TABLE bookings_migrated (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                hall_id INTEGER NOT NULL REFERENCES halls(id),
                user_id INTEGER NOT NULL REFERENCES users(id),
                title TEXT NOT NULL,
                purpose TEXT,
                attendees INTEGER,
                booking_date TEXT NOT NULL,
                start_time TEXT NOT NULL,
                end_time TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'PENDING_HOD'
                    CHECK (status IN ('PENDING_HOD','PENDING_ADMIN','APPROVED',
                                      'REJECTED_BY_HOD','REJECTED_BY_ADMIN','CANCELLED')),
                admin_remark TEXT,
                cancel_reason TEXT,
                completed_at TEXT,
                decided_by INTEGER REFERENCES users(id),
                decided_at TEXT,
                cancelled_by INTEGER REFERENCES users(id),
                cancelled_at TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                department TEXT,
                facilities_requested TEXT NOT NULL DEFAULT '[]',
                expires_at TEXT,
                version INTEGER NOT NULL DEFAULT 1,
                series_id TEXT,
                recurrence_rule TEXT,
                CHECK (end_time > start_time)
            )
            """)
            conn.execute("""
            INSERT INTO bookings_migrated (
                id,hall_id,user_id,title,purpose,attendees,booking_date,start_time,end_time,status,
                admin_remark,cancel_reason,completed_at,decided_by,decided_at,cancelled_by,cancelled_at,
                created_at,updated_at,department,facilities_requested,expires_at,version,series_id,recurrence_rule
            )
            SELECT b.id,b.hall_id,b.user_id,b.title,b.purpose,b.attendees,b.booking_date,b.start_time,b.end_time,
                   CASE b.status
                       WHEN 'pending' THEN 'PENDING_HOD'
                       WHEN 'pending_hod' THEN 'PENDING_HOD'
                       WHEN 'pending_admin' THEN 'PENDING_ADMIN'
                       WHEN 'approved' THEN 'APPROVED'
                       WHEN 'rejected' THEN CASE WHEN EXISTS (
                           SELECT 1 FROM audit_logs al JOIN users u ON u.id=al.actor_id
                           WHERE al.booking_id=b.id AND al.action='hod_reject' AND u.role='hod'
                       ) THEN 'REJECTED_BY_HOD' ELSE 'REJECTED_BY_ADMIN' END
                       WHEN 'cancelled' THEN 'CANCELLED'
                       WHEN 'completed' THEN 'APPROVED'
                       ELSE b.status
                   END,
                   b.admin_remark,b.cancel_reason,
                   CASE WHEN b.status='completed' THEN COALESCE(b.completed_at,b.updated_at)
                        ELSE b.completed_at END,
                   b.decided_by,b.decided_at,b.cancelled_by,b.cancelled_at,
                   b.created_at,b.updated_at,b.department,b.facilities_requested,b.expires_at,b.version,
                   b.series_id,b.recurrence_rule
            FROM bookings b
            """)
            conn.execute("DROP TABLE bookings")
            conn.execute("ALTER TABLE bookings_migrated RENAME TO bookings")
        conn.execute("COMMIT")
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    finally:
        conn.execute("PRAGMA foreign_keys=ON")
    conn.executescript("""
    CREATE INDEX IF NOT EXISTS idx_bookings_slot ON bookings (hall_id,booking_date,status);
    CREATE INDEX IF NOT EXISTS idx_bookings_overlap
        ON bookings (hall_id,booking_date,status,start_time,end_time);
    CREATE INDEX IF NOT EXISTS idx_bookings_owner_status
        ON bookings (user_id,status,booking_date);
    CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings (user_id,booking_date);
    CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings (status,booking_date);
    """)
