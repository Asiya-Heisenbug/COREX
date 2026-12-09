import re
from datetime import datetime, timezone
from flask import Blueprint, abort, flash, g, jsonify, redirect, render_template, request, url_for
from pymongo.errors import DuplicateKeyError
from database import classrooms, serialize, to_oid
from services.audit import log_action
from services.permissions import CAMPUS_ADMIN, MAINTENANCE, SUPER_ADMIN, login_required, roles_required

classrooms_bp = Blueprint("classrooms", __name__, url_prefix="/classrooms")
MANAGERS = (SUPER_ADMIN, CAMPUS_ADMIN)
STATUS_EDITORS = (SUPER_ADMIN, CAMPUS_ADMIN, MAINTENANCE)
ROOM_TYPES = ("classroom", "laboratory", "hall")
AVAILABILITY = ("available", "occupied", "maintenance")
SORT_ORDER = [("building", 1), ("floor", 1), ("room_code", 1)]

def _utcnow():
    return datetime.now(timezone.utc)

def _classroom_from_form(form):
    room_type = form["room_type"]
    availability = form.get("availability_status", "available")
    if room_type not in ROOM_TYPES or availability not in AVAILABILITY:
        raise ValueError("Invalid room type or availability status")
    capacity = int(form["capacity"])
    if capacity < 1:
        raise ValueError("Capacity must be at least 1")
    department = form.get("department_id")
    return {
        "room_code": form["room_code"].strip().upper(),
        "room_name": form.get("room_name", "").strip(),
        "room_type": room_type,
        "building": form.get("building", "").strip(),
        "floor": int(form.get("floor", 0)),
        "capacity": capacity,
        "department_id": to_oid(department) if department else None,
        "facilities": [f.strip() for f in form.get("facilities", "").split(",") if f.strip()],
        "availability_status": availability,
        "is_bookable": form.get("is_bookable") == "on",
        "notes": form.get("notes", "").strip(),
        "updated_at": _utcnow(),
    }

def _filters(args):
    query = {}
    q = args.get("q", "").strip()
    if q:
        pattern = {"$regex": re.escape(q), "$options": "i"}
        query["$or"] = [{"room_code": pattern}, {"room_name": pattern}]
    if args.get("room_type"):
        query["room_type"] = args["room_type"]
    if args.get("building"):
        query["building"] = {"$regex": f"^{re.escape(args['building'])}$", "$options": "i"}
    if args.get("floor"):
        query["floor"] = int(args["floor"])
    if args.get("min_capacity"):
        query["capacity"] = {"$gte": int(args["min_capacity"])}
    if args.get("availability_status"):
        query["availability_status"] = args["availability_status"]
    if args.get("is_bookable"):
        query["is_bookable"] = args["is_bookable"] == "true"
    if args.get("facility"):
        query["facilities"] = {"$regex": f"^{re.escape(args['facility'])}$", "$options": "i"}
    return query

def find_bookable_classrooms(room_type=None, min_capacity=None, building=None):
    query = {"is_bookable": True, "availability_status": "available"}
    if room_type:
        query["room_type"] = room_type
    if min_capacity:
        query["capacity"] = {"$gte": int(min_capacity)}
    if building:
        query["building"] = building
    return [serialize(r) for r in classrooms.find(query).sort(SORT_ORDER)]

@classrooms_bp.route("/", methods=["GET"])
@login_required
def list_classrooms():
    rooms = list(classrooms.find(_filters(request.args)).sort(SORT_ORDER))
    return render_template(
        "modules/classrooms.html",
        rooms=rooms,
        room_types=ROOM_TYPES,
        availability_options=AVAILABILITY,
        filters=request.args,
        can_manage=g.current_user["role"] in MANAGERS,
    )

@classrooms_bp.route("/", methods=["POST"])
@roles_required(*MANAGERS)
def create_classroom():
    data = _classroom_from_form(request.form)
    data.update({"created_by": g.current_user["_id"], "created_at": _utcnow()})
    try:
        result = classrooms.insert_one(data)
    except DuplicateKeyError:
        flash("A room with this code already exists.")
        return redirect(url_for("classrooms.list_classrooms"))
    log_action(g.current_user["_id"], "create_classroom", "classrooms", "classrooms", result.inserted_id)
    flash("Room added.")
    return redirect(url_for("classrooms.list_classrooms"))

@classrooms_bp.route("/<room_id>/update", methods=["POST"])
@roles_required(*MANAGERS)
def update_classroom(room_id):
    data = _classroom_from_form(request.form)
    try:
        result = classrooms.update_one({"_id": to_oid(room_id)}, {"$set": data})
    except DuplicateKeyError:
        flash("A room with this code already exists.")
        return redirect(url_for("classrooms.list_classrooms"))
    if result.matched_count == 0:
        abort(404)
    log_action(g.current_user["_id"], "update_classroom", "classrooms", "classrooms", to_oid(room_id))
    flash("Room updated.")
    return redirect(url_for("classrooms.list_classrooms"))

@classrooms_bp.route("/<room_id>/availability", methods=["POST"])
@roles_required(*STATUS_EDITORS)
def update_availability(room_id):
    status = request.form["availability_status"]
    if status not in AVAILABILITY:
        raise ValueError("Invalid availability status")
    result = classrooms.update_one(
        {"_id": to_oid(room_id)},
        {"$set": {"availability_status": status, "updated_at": _utcnow()}},
    )
    if result.matched_count == 0:
        abort(404)
    log_action(g.current_user["_id"], "update_availability", "classrooms", "classrooms", to_oid(room_id), {"status": status})
    flash("Availability updated.")
    return redirect(url_for("classrooms.list_classrooms"))

@classrooms_bp.route("/api/bookable", methods=["GET"])
@login_required
def bookable_api():
    return jsonify(find_bookable_classrooms(
        request.args.get("room_type"),
        request.args.get("min_capacity"),
        request.args.get("building"),
    ))