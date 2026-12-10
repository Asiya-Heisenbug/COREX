from datetime import timezone
from zoneinfo import ZoneInfo
from flask import Flask, redirect, render_template, url_for
from jinja2 import TemplateNotFound
from config import Config
from services.permissions import login_required
from modules.auth.routes import auth_bp
from modules.classrooms.routes import classrooms_bp
from modules.latecomers.routes import latecomers_bp
from modules.users.routes import users_bp


def _to_campus(value):
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(ZoneInfo(Config.CAMPUS_TIMEZONE))


def _coming_soon(title):
    @login_required
    def view():
        return render_template("coming_soon.html", title=title)
    return view


def create_app():
    app = Flask(__name__)
    app.config.from_object(Config)

    @app.template_filter("local_date")
    def local_date(value):
        return _to_campus(value).strftime("%d %b %Y") if value else ""

    @app.template_filter("local_time")
    def local_time(value):
        return _to_campus(value).strftime("%I:%M %p") if value else ""

    @app.errorhandler(ValueError)
    def handle_value_error(error):
        return str(error), 400

    @app.route("/")
    def index():
        return redirect(url_for("latecomers.list_latecomers"))

    @app.route("/dashboard/")
    @login_required
    def dashboard():
        try:
            return render_template("dashboard.html")
        except TemplateNotFound:
            return render_template("coming_soon.html", title="Dashboard")

    app.register_blueprint(auth_bp)
    app.register_blueprint(latecomers_bp)
    app.register_blueprint(classrooms_bp)
    app.register_blueprint(users_bp)

    # Endpoints used by the sidebar in base.html.
    # "latecomers" and "classrooms" redirect to the real module pages.
    @app.route("/go/latecomers")
    @login_required
    def latecomers():
        return redirect(url_for("latecomers.list_latecomers"))

    @app.route("/go/classrooms")
    @login_required
    def classrooms():
        return redirect(url_for("classrooms.list_classrooms"))

    app.add_url_rule("/hall-booking/", endpoint="hall_booking", view_func=_coming_soon("Hall Booking"))
    app.add_url_rule("/gate-pass/", endpoint="gate_pass", view_func=_coming_soon("Gate Pass"))
    app.add_url_rule("/events/", endpoint="events", view_func=_coming_soon("College Events"))
    app.add_url_rule("/complaints/", endpoint="complaints", view_func=_coming_soon("Complaints"))

    return app


app = create_app()

if __name__ == "__main__":
    app.run(debug=True)