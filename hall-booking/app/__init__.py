import logging
from pathlib import Path

from flask import Flask, request, send_from_directory
from .auth import csrf_valid
from werkzeug.exceptions import HTTPException

from .config import Config
from .db import close_db, init_db
from .notifications import flush_emails
from .utils import ApiError, error_response, ok

ROOT = Path(__file__).resolve().parent.parent


def create_app(overrides=None):
    app = Flask(__name__)
    app.config.from_object(Config)
    if overrides:
        app.config.update(overrides)
    app.url_map.strict_slashes = False
    app.json.sort_keys = False
    logging.basicConfig(level=logging.INFO)

    init_db(app)
    app.teardown_appcontext(close_db)

    from .routes import auth_routes, booking_routes, hall_routes, notification_routes, seat_routes

    for module in (auth_routes, hall_routes, booking_routes, notification_routes, seat_routes):
        app.register_blueprint(module.bp)

    # ---------- CORS: lets ANY front end (React, Vue, plain HTML, mobile web...) call the API
    @app.after_request
    def add_cors_and_flush(resp):
        origins = [o.strip() for o in app.config["CORS_ORIGINS"].split(",") if o.strip()]
        origin = request.headers.get("Origin")
        if "*" in origins and origin:
            resp.headers["Access-Control-Allow-Origin"] = origin
            resp.headers["Vary"] = "Origin"
        elif "*" in origins:
            resp.headers["Access-Control-Allow-Origin"] = "*"
        elif origin and origin in origins:
            resp.headers["Access-Control-Allow-Origin"] = origin
            resp.headers["Vary"] = "Origin"
        if origin and origin != "null" and ("*" in origins or origin in origins):
            resp.headers["Access-Control-Allow-Credentials"] = "true"
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization, X-CSRF-Token"
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
        resp.headers["Access-Control-Max-Age"] = "86400"
        if resp.status_code < 400:
            flush_emails(app)
        return resp

    @app.before_request
    def preflight():
        if request.method == "OPTIONS" and request.path.startswith("/api"):
            return "", 204
        public_auth = request.path in {
            "/api/auth/login", "/api/auth/register", "/api/auth/forgot-password",
            "/api/auth/reset-password",
        }
        if (
            request.method in ("POST", "PUT", "PATCH", "DELETE")
            and request.cookies.get("hall_access")
            and not public_auth
        ):
            if not request.headers.get("Authorization", "").lower().startswith("bearer "):
                if not csrf_valid():
                    return error_response("CSRF token missing or invalid", 403, "csrf_failed")

    # ---------- uniform JSON errors
    @app.errorhandler(ApiError)
    def handle_api_error(e):
        return error_response(e.message, e.status, e.code, e.details)

    @app.errorhandler(HTTPException)
    def handle_http_error(e):
        return error_response(e.description, e.code, e.name.lower().replace(" ", "_"))

    @app.errorhandler(Exception)
    def handle_unexpected(e):
        app.logger.exception("Unhandled error")
        return error_response("Internal server error", 500, "server_error")

    # ---------- misc endpoints
    @app.get("/api")
    def api_root():
        return ok(
            {
                "service": "Hall Booking API",
                "version": "1.0",
                "docs": "See README.md - all endpoints live under /api",
                "open_time": app.config["OPEN_TIME"],
                "close_time": app.config["CLOSE_TIME"],
                "slot_minutes": app.config["SLOT_MINUTES"],
            }
        )

    @app.get("/api/health")
    def health():
        return ok({"status": "up"})

    if app.config["SERVE_DEMO"]:

        @app.get("/")
        def demo_index():
            return send_from_directory(ROOT / "frontend-demo", "index.html")

        @app.get("/client/<path:filename>")
        def client_files(filename):
            return send_from_directory(ROOT / "client", filename)

    return app
