import secrets
from datetime import datetime, timezone
from bcrypt import gensalt, hashpw
from flask import Blueprint, abort, flash, g, redirect, render_template, url_for
from pymongo.errors import DuplicateKeyError
from database import departments, users, to_oid
from services.audit import log_action
from services.permissions import SUPER_ADMIN, roles_required

users_bp = Blueprint("users", __name__, url_prefix="/users")

ROLE_CHOICES = (
    "super_admin",
    "campus_admin",
    "hod",
    "faculty_staff",
    "student",
    "security",
    "maintenance",
    "event_coordinator",
)

ROLE_LABELS = {
    "super_admin": "Super Admin",
    "campus_admin": "Campus Administrator",
    "hod": "HOD",
    "faculty_staff": "Faculty / Staff",
    "student": "Student",
    "security": "Security Personnel",
    "maintenance": "Maintenance Staff",
    "event_coordinator": "Event Coordinator",
}

def _utcnow():
    return datetime.now(timezone.utc)

def _hash(password):
    return hashpw(password.encode(), gensalt()).decode()

def _temp_password():
    return secrets.token_urlsafe(9)

def _parse_role(value):
    if value not in ROLE_CHOICES:
        raise ValueError("Invalid role.")
    return value

def _parse_department(value, role):
    if not value:
        if role == "hod":
            raise ValueError("An HOD must be assigned a department.")
        return None
    return to_oid(value)

def _department_list():
    return list(departments.find({}).sort("name", 1))

@users_bp.route("/", methods=["GET"])
@roles_required(SUPER_ADMIN)
def list_users():
    rows = list(users.find({}, {"password_hash": 0}).sort("name", 1))
    return render_template(
        "modules/users.html",
        users=rows,
        roles=ROLE_CHOICES,
        role_labels=ROLE_LABELS,
        departments=_department_list(),
        current_user_id=g.current_user["_id"],
    )

@users_bp.route("/", methods=["POST"])
@roles_required(SUPER_ADMIN)
def create_user():
    try:
        name = request.form.get("name", "").strip()
        email = request.form.get("email", "").strip().lower()
        role = _parse_role(request.form.get("role", ""))
        department_id = _parse_department(request.form.get("department_id", ""), role)
        if len(name) < 2 or not email:
            raise ValueError("Name and email are required.")
        password = request.form.get("password", "").strip() or _temp_password()
        if len(password) < 6:
            raise ValueError("Password must be at least 6 characters.")
    except ValueError as error:
        flash(str(error))
        return redirect(url_for("users.list_users"))

    now = _utcnow()
    try:
        result = users.insert_one({
            "name": name,
            "email": email,
            "password_hash": _hash(password),
            "role": role,
            "department_id": department_id,
            "is_active": True,
            "created_at": now,
            "updated_at": now,
        })
    except DuplicateKeyError:
        flash("A user with this email already exists.")
        return redirect(url_for("users.list_users"))

    log_action(
        g.current_user["_id"], "create_user", "users", "users",
        result.inserted_id, {"role": role},
    )
    flash(f"User created. Temporary password for {email}: {password} (copy it now, it will not be shown again).")
    return redirect(url_for("users.list_users"))

@users_bp.route("/<user_id>/update", methods=["POST"])
@roles_required(SUPER_ADMIN)
def update_user(user_id):
    oid = to_oid(user_id)
    target = users.find_one({"_id": oid})
    if not target:
        abort(404)
    is_self = oid == g.current_user["_id"]
    try:
        name = request.form.get("name", "").strip()
        role = _parse_role(request.form.get("role", ""))
        department_id = _parse_department(request.form.get("department_id", ""), role)
        is_active = request.form.get("is_active") == "on"
        if len(name) < 2:
            raise ValueError("Name must be at least 2 characters.")
        if is_self and (role != SUPER_ADMIN or not is_active):
            raise ValueError("You cannot remove your own admin role or deactivate yourself.")
    except ValueError as error:
        flash(str(error))
        return redirect(url_for("users.list_users"))

    changes = {
        "name": name,
        "role": role,
        "department_id": department_id,
        "is_active": is_active,
        "updated_at": _utcnow(),
    }
    users.update_one({"_id": oid}, {"$set": changes})
    log_action(
        g.current_user["_id"], "update_user", "users", "users", oid,
        {"role": role, "is_active": is_active},
    )
    flash("User updated.")
    return redirect(url_for("users.list_users"))

@users_bp.route("/<user_id>/reset-password", methods=["POST"])
@roles_required(SUPER_ADMIN)
def reset_password(user_id):
    oid = to_oid(user_id)
    target = users.find_one({"_id": oid}, {"email": 1})
    if not target:
        abort(404)
    password = _temp_password()
    users.update_one(
        {"_id": oid},
        {"$set": {"password_hash": _hash(password), "updated_at": _utcnow()}},
    )
    log_action(g.current_user["_id"], "reset_password", "users", "users", oid)
    flash(f"New temporary password for {target['email']}: {password} (copy it now, it will not be shown again).")
    return redirect(url_for("users.list_users"))