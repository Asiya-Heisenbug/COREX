from datetime import timezone
from zoneinfo import ZoneInfo
from flask import Flask, redirect, url_for
from config import Config
from modules.auth.routes import auth_bp
from modules.classrooms.routes import classrooms_bp
from modules.latecomers.routes import latecomers_bp
from modules.users.routes import users_bp

def _to_campus(value):
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(ZoneInfo(Config.CAMPUS_TIMEZONE))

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

    app.register_blueprint(auth_bp)
    app.register_blueprint(latecomers_bp)
    app.register_blueprint(classrooms_bp)
    app.register_blueprint(users_bp)
    return app

app = create_app()

if __name__ == "__main__":
    app.run(debug=True)