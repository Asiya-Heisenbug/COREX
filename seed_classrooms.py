from datetime import datetime, timezone
from database import classrooms

FACILITIES = [
    "Projector",
    "Smart Board",
    "Wi-Fi",
    "Air Conditioning",
    "Computers",
    "Whiteboard",
    "Sound System",
    "Wheelchair Access",
    "Power Backup",
    "Lab Equipment",
]

BLOCKS = [
    {"name": "IT Block", "code": "IT", "floors": 6},
    {"name": "Aided Block", "code": "AB", "floors": 5},
    {"name": "Autonomous Science Block", "code": "ASB", "floors": 6},
    {"name": "Golden Jubilee Block", "code": "GJB", "floors": 5},
    {"name": "Garden Block", "code": "GB", "floors": 5},
]

ROOMS_PER_FLOOR = 8


def _room_type_and_capacity(block_code, floor, index):
    if block_code == "GJB" and floor == 1 and index == 1:
        return "hall", 200
    if block_code in ("IT", "ASB") and index >= 7:
        return "laboratory", 40
    return "classroom", 60


def _facilities_for(room_type, floor):
    if room_type == "laboratory":
        facilities = ["Computers", "Projector", "Wi-Fi", "Air Conditioning", "Lab Equipment", "Power Backup"]
    elif room_type == "hall":
        facilities = ["Projector", "Sound System", "Wi-Fi", "Air Conditioning", "Wheelchair Access", "Power Backup"]
    else:
        facilities = ["Whiteboard", "Wi-Fi", "Air Conditioning", "Projector"]
        if floor >= 3:
            facilities.append("Smart Board")
    if floor == 1 and "Wheelchair Access" not in facilities:
        facilities.append("Wheelchair Access")
    return facilities


def build_rooms():
    now = datetime.now(timezone.utc)
    rooms = []
    for block in BLOCKS:
        for floor in range(1, block["floors"] + 1):
            for index in range(1, ROOMS_PER_FLOOR + 1):
                number = floor * 100 + index
                room_type, capacity = _room_type_and_capacity(block["code"], floor, index)
                label = "Lab" if room_type == "laboratory" else "Hall" if room_type == "hall" else "Room"
                rooms.append({
                    "room_code": f"{block['code']}-{number}",
                    "room_name": f"{block['name']} {label} {number}",
                    "room_type": room_type,
                    "building": block["name"],
                    "floor": floor,
                    "capacity": capacity,
                    "department_id": None,
                    "facilities": _facilities_for(room_type, floor),
                    "is_bookable": True,
                    "notes": "",
                    "updated_at": now,
                    "created_at": now,
                    "created_by": None,
                    "availability_status": "available",
                })
    return rooms


def seed_classrooms():
    inserted = 0
    updated = 0
    for room in build_rooms():
        set_fields = {k: v for k, v in room.items() if k not in ("availability_status", "created_at", "created_by")}
        set_on_insert = {
            "availability_status": room["availability_status"],
            "created_at": room["created_at"],
            "created_by": None,
        }
        result = classrooms.update_one(
            {"room_code": room["room_code"]},
            {"$set": set_fields, "$setOnInsert": set_on_insert},
            upsert=True,
        )
        if result.upserted_id:
            inserted += 1
        else:
            updated += 1
    print(f"Classrooms seeded: {inserted} added, {updated} refreshed.")


if __name__ == "__main__":
    seed_classrooms()