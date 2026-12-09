import os
from datetime import datetime, timezone
from bcrypt import gensalt, hashpw
from database import (
    audit_logs, classrooms, complaints, departments, event_attendance,
    event_registrations, events, gate_passes, gate_scans, hall_bookings,
    latecomers, notifications, users,
)

DEPARTMENTS = [
    ("PE", "Department of Physical Education"),
    ("CS-COG", "B.Sc Computer Science with Cognitive Systems"),
    ("BCOM-CA", "B.Com Computer Applications"),
    ("CS-AI", "B.Sc Computer Science with Artificial Intelligence"),
    ("CS-DS", "B.Sc Computer Science with Data Science"),
    ("TAM", "Tamil"),
    ("ENG", "B.A. English (SFS)"),
    ("HIN", "Hindi"),
    ("FRE", "French"),
    ("SAN", "Sanskrit"),
    ("BBA", "Department of Business Administration"),
    ("BCA", "Department of B.C.A"),
    ("CS", "B.Sc Computer Science"),
    ("MATH", "B.Sc. Mathematics"),
    ("BCOM", "B.Com (General)"),
    ("BCOM-CS", "Department of B.Com. (Corporate Secretaryship)"),
    ("BCOM-AF", "B.Com (Accounting & Finance)"),
    ("BCOM-HON", "Department of B.Com (Honours)"),
    ("BCOM-ISM", "B.Com (Information Systems Management)"),
    ("BCOM-PA", "B.Com (Professional Accounting)"),
    ("BCOM-BIM", "B.Com (Banking & Insurance Management)"),
    ("PSY", "B.Sc Psychology"),
    ("VC", "B.Sc. Visual Communication"),
    ("CND", "B.Sc Clinical Nutrition & Dietetics"),
    ("NFSM", "B.Sc Nutrition Food Service Management & Dietetics"),
]

def create_indexes():
    users.create_index("email", unique=True)
    departments.create_index("code", unique=True)
    classrooms.create_index("room_code", unique=True)
    classrooms.create_index([("is_bookable", 1), ("availability_status", 1)])
    classrooms.create_index([("building", 1), ("floor", 1)])
    latecomers.create_index([("student_id", 1), ("arrival_at", -1)])
    latecomers.create_index([("department_id", 1), ("arrival_at", -1)])
    latecomers.create_index([("id_card.collected", 1), ("id_card.returned", 1)])
    hall_bookings.create_index("venue_id")
    events.create_index("venue_id")
    event_registrations.create_index("event_id")
    event_attendance.create_index("event_id")
    complaints.create_index([("department_id", 1), ("status", 1)])
    gate_passes.create_index([("student_id", 1), ("status", 1)])
    gate_scans.create_index([("gate_pass_id", 1), ("scanned_at", -1)])
    notifications.create_index([("recipient_id", 1), ("is_read", 1), ("created_at", -1)])
    audit_logs.create_index([("target_collection", 1), ("created_at", -1)])
    audit_logs.create_index([("actor_id", 1), ("created_at", -1)])

def seed_departments():
    now = datetime.now(timezone.utc)
    for code, name in DEPARTMENTS:
        if not departments.find_one({"code": code}):
            departments.insert_one({"code": code, "name": name, "created_at": now, "updated_at": now})

def seed_super_admin():
    email = os.getenv("ADMIN_EMAIL", "").lower()
    password = os.getenv("ADMIN_PASSWORD", "")
    if not email or not password or users.find_one({"email": email}):
        return
    now = datetime.now(timezone.utc)
    users.insert_one({
        "name": "Super Admin",
        "email": email,
        "password_hash": hashpw(password.encode(), gensalt()).decode(),
        "role": "super_admin",
        "department_id": None,
        "is_active": True,
        "created_at": now,
        "updated_at": now,
    })

if __name__ == "__main__":
    create_indexes()
    seed_departments()
    seed_super_admin()
    print("Indexes, departments and super admin ready.")