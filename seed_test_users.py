from datetime import datetime, timezone
from bcrypt import gensalt, hashpw
from database import departments, users
from init_db import seed_departments

PASSWORD = "Test@1234"

def _dept_id(code):
    dept = departments.find_one({"code": code})
    return dept["_id"] if dept else None

def _make_user(name, email, role, department_id=None):
    if users.find_one({"email": email}):
        print(f"exists: {email}")
        return
    now = datetime.now(timezone.utc)
    users.insert_one({
        "name": name,
        "email": email,
        "password_hash": hashpw(PASSWORD.encode(), gensalt()).decode(),
        "role": role,
        "department_id": department_id,
        "is_active": True,
        "created_at": now,
        "updated_at": now,
    })
    print(f"created: {email} ({role})")

if __name__ == "__main__":
    seed_departments()
    cse = _dept_id("CS")
    _make_user("Campus Admin", "campusadmin@corex.edu", "campus_admin")
    _make_user("HOD CSE", "hod.cse@corex.edu", "hod", cse)
    _make_user("Faculty One", "faculty@corex.edu", "faculty_staff", cse)
    _make_user("Security One", "security@corex.edu", "security")
    _make_user("Maintenance One", "maintenance@corex.edu", "maintenance")
    _make_user("Student One", "student@corex.edu", "student", cse)
    print(f"Password for all test accounts: {PASSWORD}")