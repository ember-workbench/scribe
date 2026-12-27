"""The Django project of the conformance app (docs/protocol.md). Tests only: not in the wheel."""

import os
import tempfile
from pathlib import Path
from urllib.parse import unquote, urlparse

SECRET_KEY = "conformance-only"
DEBUG = False
ALLOWED_HOSTS = ["127.0.0.1", "localhost", "testserver"]
INSTALLED_APPS = ["scribe_django", "tests.conformance.notes"]
MIDDLEWARE = ["tests.conformance.notes.users.TestUserMiddleware"]
ROOT_URLCONF = "tests.conformance.urls"
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": str(Path(tempfile.gettempdir()) / "scribe-django-conformance.sqlite3"),
    }
}
USE_TZ = True
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
SCRIBE = {
    "ACTOR": "tests.conformance.notes.users.actor",
    "TOKENS": "tests.conformance.notes.commands.TOKENS",
    "JOBS": "tests.conformance.notes.commands.JOBS",
    "READS_ALL_HISTORY": "tests.conformance.notes.users.reads_all_history",
}

# servers.d/django-postgres.json sets SCRIBE_CONFORMANCE_DB=postgres. The SQLite entry does not,
# so the two entries never share a database.
if os.environ.get("SCRIBE_CONFORMANCE_DB") == "postgres":
    _url = urlparse(os.environ["SCRIBE_DJANGO_PG_URL"])
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.postgresql",
            "NAME": _url.path.lstrip("/"),
            "USER": unquote(_url.username or ""),
            "PASSWORD": unquote(_url.password or ""),
            "HOST": _url.hostname or "",
            "PORT": str(_url.port or ""),
        }
    }
    SCRIBE["SEARCH"] = "tests.conformance.notes.search.INDEXES"
