from bcrypt import checkpw
from flask import Blueprint, flash, redirect, render_template, request, session, url_for
from database import users
from services.audit import log_action
from services.permissions import get_current_user

auth_bp = Blueprint("auth", __name__, url_prefix="/auth")

@auth_bp.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        email = request.form.get("email", "").strip().lower()
        password = request.form.get("password", "")
        user = users.find_one({"email": email, "is_active": True})
        if user and checkpw(password.encode(), user["password_hash"].encode()):
            session.clear()
            session["user_id"] = str(user["_id"])
            session.permanent = True
            log_action(user["_id"], "login", "auth", "users", user["_id"])
            next_url = request.args.get("next", "")
            if not next_url.startswith("/") or next_url.startswith("//"):
                next_url = url_for("latecomers.list_latecomers")
            return redirect(next_url)
        flash("Invalid email or password")
    return render_template("login.html")

@auth_bp.route("/logout", methods=["POST"])
def logout():
    user = get_current_user()
    if user:
        log_action(user["_id"], "logout", "auth", "users", user["_id"])
    session.clear()
    return redirect(url_for("auth.login"))