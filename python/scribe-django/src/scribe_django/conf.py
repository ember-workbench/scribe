"""The `SCRIBE` setting of the host.

```python
SCRIBE = {
    "REGISTRY": "scribe_django.registry",   # the commands (the default registry)
    "ACTOR": "myapp.scribe.actor",          # actor(user) -> str, default str(user.pk)
    "TOKENS": "myapp.scribe.TOKENS",        # a TokenConfig, for POST /search-tokens
    "JOBS": "scribe_django.jobs.THREADS",   # a Jobs object: THREADS or CELERY
    "SEARCH": "myapp.scribe.INDEXES",       # {name: SearchIndex}, for POST /search-results
    "READS_ALL_HISTORY": "myapp.scribe.reads_all_history",  # (user, scope) -> bool, ADR 0019
}
```

A value is the object, or the dotted path of the object.
"""

from __future__ import annotations

from typing import Any

from django.conf import settings
from django.utils.module_loading import import_string

from ._core.commands import registry
from ._core.service import Config


def _load(value: Any) -> Any:
    return import_string(value) if isinstance(value, str) else value


def default_actor(user: Any) -> str:
    return str(user.pk)


def config() -> Config:
    from .jobs import THREADS

    options: dict[str, Any] = getattr(settings, "SCRIBE", {})
    return Config(
        registry=_load(options.get("REGISTRY", registry)),
        actor=_load(options.get("ACTOR", default_actor)),
        tokens=_load(options.get("TOKENS")),
        jobs=_load(options.get("JOBS", THREADS)),
        search=_load(options.get("SEARCH", {})),
        reads_all_history=_load(options.get("READS_ALL_HISTORY")),
    )
