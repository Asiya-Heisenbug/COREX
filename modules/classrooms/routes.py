import re
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from flask import Blueprint, abort, flash, g, jsonify, redirect, render_template, request, url_for
from pymongo.errors import DuplicateKeyError
from database import classrooms, hall_bookings, serialize, to_oid
from services.audit import log_action
from services.buildings import BUILDINGS, is_valid_building
from services.facilities import FACILITIES
from services.permissions import (
    CAMPUS_ADMIN, EVENT_COORDINATOR, FACULTY_STAFF, HOD, MAINTENANCE, SECURITY, SUPER_ADMIN,
    login_required, roles_required,
)

classrooms_bp = Blueprint("classrooms", __name__, url_prefix="/classrooms")
IST = ZoneInfo("Asia/Kolkata")
MANAGERS = (SUPER_ADMIN, CAMPUS_ADMIN)
STAFF_ROLES = (SUPER_ADMIN, CAMPUS_ADMIN, HOD, FACULTY_STAFF, EVENT_COORDINATOR, SECURITY, MAINTENANCE)
ROOM_TYPES = ("classroom", "laboratory", "hall")
AVAILABILITY = ("available", "occupied", "maintenance")
TIME_SLOTS = [(f"{h:02d}:00", datetime(2000, 1, 1, h).strftime("%I:%M %p")) for h in range(8, 19)]
TIME_VALUES = {value for value, _ in TIME_SLOTS}
SORT_ORDER = [("building", 1), ("floor", 1), ("room_code", 1)]
BOOKABLE_FIELDS = {
    "room_code": 1,
    "room_name": 1,
    "room_type": 1,
    "building": 1,
    "floor": 1,
    "capacity": 1,
    "facilities": 1,
    "availability_status": 1,
    "is_bookable": 1,
}


class ValidationError(ValueError):
    pass


def _utcnow():
    return datetime.now(timezone.utc)


def _back():
    return redirect(url_for("classrooms.list_classrooms"))


def _is_ajax():
    return request.headers.get("X-Requested-With") == "fetch"


def _reply(message, ok=True, **extra):
    if _is_ajax():
        payload = {"ok": ok, "message": message}
        payload.update(extra)
        return jsonify(payload), (200 if ok else 400)
    flash(message)
    return _back()


def _int(value, default=None):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _room_oid(value):
    try:
        return to_oid(value)
    except ValueError:
        abort(404)


def _facilities_from(values):
    chosen = []
    for value in values:
        if value in FACILITIES and value not in chosen:
            chosen.append(value)
    return chosen


def _fmt(dt):
    if dt is None:
        return "-"
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(IST).strftime("%d/%m/%Y %I:%M %p")


def _slot_from_form(values):
    date_str = values.get("date", "").strip()
    start_str = values.get("start_time", "").strip()
    end_str = values.get("end_time", "").strip()

    if not (date_str and start_str and end_str):
        raise ValidationError("Please pick a date, start time and end time.")
    if start_str not in TIME_VALUES or end_str not in TIME_VALUES:
        raise ValidationError("Please pick the times from the list.")

    try:
        start_local = datetime.strptime(f"{date_str} {start_str}", "%d/%m/%Y %H:%M").replace(tzinfo=IST)
        end_local = datetime.strptime(f"{date_str} {end_str}", "%d/%m/%Y %H:%M").replace(tzinfo=IST)
    except ValueError:
        raise ValidationError("Date must be in DD/MM/YYYY format.")

    if end_local <= start_local:
        raise ValidationError("End time must be after start time.")

    return start_local.astimezone(timezone.utc), end_local.astimezone(timezone.utc)


def _busy_room_ids(start, end):
    busy = hall_bookings.find(
        {
            "module": "classrooms",
            "status": {"$ne": "cancelled"},
            "start_at": {"$lt": end},
            "end_at": {"$gt": start},
        },
        {"venue_id": 1},
    )
    return [b["venue_id"] for b in busy if b.get("venue_id")]


def _classroom_from_form(form):
    room_code = form.get("room_code", "").strip().upper()
    room_type = form.get("room_type", "")
    building = form.get("building", "").strip()
    availability = form.get("availability_status", "available")
    capacity = _int(form.get("capacity"))
    floor = _int(form.get("floor"), 0)
    department = form.get("department_id", "").strip()

    if not room_code:
        raise ValidationError("Room code is required.")
    if room_type not in ROOM_TYPES:
        raise ValidationError("Invalid room type.")
    if not is_valid_building(building):
        raise ValidationError("Please select a valid building.")
    if availability not in AVAILABILITY:
        raise ValidationError("Invalid availability status.")
    if capacity is None or capacity < 1:
        raise ValidationError("Capacity must be at least 1.")

    try:
        department_id = to_oid(department) if department else None
    except ValueError:
        raise ValidationError("Invalid department.")

    return {
        "room_code": room_code,
        "room_name": form.get("room_name", "").strip(),
        "room_type": room_type,
        "building": building,
        "floor": floor,
        "capacity": capacity,
        "department_id": department_id,
        "facilities": _facilities_from(form.getlist("facilities")),
        "availability_status": availability,
        "is_bookable": form.get("is_bookable") == "on",
        "notes": form.get("notes", "").strip(),
        "updated_at": _utcnow(),
    }


def _filters(args, slot, can_edit):
    query = {}

    if args.get("room_type") in ROOM_TYPES:
        query["room_type"] = args["room_type"]

    if is_valid_building(args.get("building", "")):
        query["building"] = args["building"]

    facilities = _facilities_from(args.getlist("facility"))
    if facilities:
        query["facilities"] = {"$all": facilities}

    if not can_edit:
        query["availability_status"] = "available"

    if slot:
        busy = _busy_room_ids(*slot)
        if busy:
            query["_id"] = {"$nin": busy}

    return query


def _booking_row(b, user):
    return {
        "id": str(b["_id"]),
        "room_code": b.get("venue_code", "-"),
        "start": _fmt(b.get("start_at")),
        "end": _fmt(b.get("end_at")),
        "booked_by": b.get("booked_by_name", "-"),
        "purpose": b.get("purpose", ""),
        "start_iso": b["start_at"].isoformat() if b.get("start_at") else "",
        "can_cancel": b.get("booked_by") == user["_id"] or user["role"] in MANAGERS,
        "cancel_url": url_for("classrooms.cancel_booking", booking_id=str(b["_id"])),
    }


def _upcoming_bookings(user):
    rows = (
        hall_bookings.find({
            "module": "classrooms",
            "status": {"$ne": "cancelled"},
            "end_at": {"$gt": _utcnow()},
        })
        .sort("start_at", 1)
        .limit(50)
    )
    return [_booking_row(b, user) for b in rows]


def find_bookable_classrooms(room_type=None, min_capacity=None, building=None):
    query = {"is_bookable": True, "availability_status": "available"}

    if room_type in ROOM_TYPES:
        query["room_type"] = room_type

    capacity = _int(min_capacity)
    if capacity:
        query["capacity"] = {"$gte": capacity}

    if is_valid_building(building or ""):
        query["building"] = building

    return [serialize(r) for r in classrooms.find(query, BOOKABLE_FIELDS).sort(SORT_ORDER)]


@classrooms_bp.route("/", methods=["GET"])
@login_required
def list_classrooms():
    user = g.current_user
    can_edit = user["role"] in STAFF_ROLES

    slot = None
    if request.args.get("date") or request.args.get("start_time") or request.args.get("end_time"):
        try:
            slot = _slot_from_form(request.args)
        except ValidationError as exc:
            flash(str(exc))

    rooms = list(classrooms.find(_filters(request.args, slot, can_edit)).sort(SORT_ORDER))

    return render_template(
        "modules/classrooms.html",
        rooms=rooms,
        buildings=BUILDINGS,
        room_types=ROOM_TYPES,
        availability_options=AVAILABILITY,
        facilities=FACILITIES,
        time_slots=TIME_SLOTS,
        filters=request.args,
        can_edit=can_edit,
        bookings=_upcoming_bookings(user) if can_edit else [],
    )


@classrooms_bp.route("/", methods=["POST"])
@roles_required(*STAFF_ROLES)
def create_classroom():
    try:
        data = _classroom_from_form(request.form)
    except ValidationError as exc:
        return _reply(str(exc), False)

    data.update({"created_by": g.current_user["_id"], "created_at": _utcnow()})

    try:
        result = classrooms.insert_one(data)
    except DuplicateKeyError:
        return _reply("A room with this code already exists.", False)

    log_action(g.current_user["_id"], "create_classroom", "classrooms", "classrooms", result.inserted_id)
    return _reply("Room added.")


@classrooms_bp.route("/<room_id>/update", methods=["POST"])
@roles_required(*STAFF_ROLES)
def update_classroom(room_id):
    oid = _room_oid(room_id)

    try:
        data = _classroom_from_form(request.form)
    except ValidationError as exc:
        return _reply(str(exc), False)

    # The edit form has no department or notes fields, so keep the saved values.
    if "department_id" not in request.form:
        data.pop("department_id", None)
    if "notes" not in request.form:
        data.pop("notes", None)

    try:
        result = classrooms.update_one({"_id": oid}, {"$set": data})
    except DuplicateKeyError:
        return _reply("A room with this code already exists.", False)

    if result.matched_count == 0:
        abort(404)

    log_action(g.current_user["_id"], "update_classroom", "classrooms", "classrooms", oid)
    room = serialize(classrooms.find_one({"_id": oid}, BOOKABLE_FIELDS))
    return _reply("Room updated.", room=room)


@classrooms_bp.route("/<room_id>/availability", methods=["POST"])
@roles_required(*STAFF_ROLES)
def update_availability(room_id):
    oid = _room_oid(room_id)

    status = request.form.get("availability_status", "")
    if status not in AVAILABILITY:
        return _reply("Invalid availability status.", False)

    result = classrooms.update_one(
        {"_id": oid},
        {"$set": {"availability_status": status, "updated_at": _utcnow()}},
    )

    if result.matched_count == 0:
        abort(404)

    log_action(g.current_user["_id"], "update_availability", "classrooms", "classrooms", oid, {"status": status})
    return _reply("Availability updated.", status=status)


@classrooms_bp.route("/<room_id>/book", methods=["POST"])
@roles_required(*STAFF_ROLES)
def book_classroom(room_id):
    oid = _room_oid(room_id)
    room = classrooms.find_one({"_id": oid})
    if room is None:
        abort(404)

    if not room.get("is_bookable") or room.get("availability_status") != "available":
        return _reply("This room is not available for booking.", False)

    try:
        start, end = _slot_from_form(request.form)
    except ValidationError as exc:
        return _reply(str(exc), False)

    if start < _utcnow():
        return _reply("You cannot book a time that has already passed.", False)

    purpose = request.form.get("purpose", "").strip()[:200]
    if not purpose:
        return _reply("Please enter the purpose of the booking.", False)

    clash = hall_bookings.find_one(
        {
            "venue_id": oid,
            "status": {"$ne": "cancelled"},
            "start_at": {"$lt": end},
            "end_at": {"$gt": start},
        },
        {"_id": 1},
    )
    if clash:
        return _reply("This room is already booked for that time.", False)

    user = g.current_user
    result = hall_bookings.insert_one({
        "module": "classrooms",
        "venue_id": oid,
        "venue_code": room["room_code"],
        "start_at": start,
        "end_at": end,
        "booked_by": user["_id"],
        "booked_by_name": user.get("name", ""),
        "purpose": purpose,
        "status": "confirmed",
        "created_at": _utcnow(),
    })

    # Re-check after inserting: if two people booked at the same moment, undo this one.
    overlaps = hall_bookings.count_documents({
        "venue_id": oid,
        "status": {"$ne": "cancelled"},
        "start_at": {"$lt": end},
        "end_at": {"$gt": start},
    })
    if overlaps > 1:
        hall_bookings.delete_one({"_id": result.inserted_id})
        return _reply("This room was just booked by someone else for that time.", False)

    log_action(user["_id"], "book_classroom", "classrooms", "hall_bookings", result.inserted_id, {"room": room["room_code"]})
    booking = hall_bookings.find_one({"_id": result.inserted_id})
    return _reply(f"{room['room_code']} booked.", booking=_booking_row(booking, user))


@classrooms_bp.route("/bookings/<booking_id>/cancel", methods=["POST"])
@roles_required(*STAFF_ROLES)
def cancel_booking(booking_id):
    oid = _room_oid(booking_id)
    booking = hall_bookings.find_one({"_id": oid, "module": "classrooms"})
    if booking is None:
        abort(404)

    user = g.current_user
    if booking.get("booked_by") != user["_id"] and user["role"] not in MANAGERS:
        abort(403)

    hall_bookings.update_one(
        {"_id": oid},
        {"$set": {"status": "cancelled", "cancelled_at": _utcnow(), "cancelled_by": user["_id"]}},
    )
    log_action(user["_id"], "cancel_booking", "classrooms", "hall_bookings", oid)
    return _reply("Booking cancelled.")


@classrooms_bp.route("/api/bookable", methods=["GET"])
@login_required
def bookable_api():
    return jsonify(find_bookable_classrooms(
        request.args.get("room_type"),
        request.args.get("min_capacity"),
        request.args.get("building"),
    ))