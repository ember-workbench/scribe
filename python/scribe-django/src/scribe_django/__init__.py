"""Scribe for Django: the command server, the command log with undo, the search view, scoped
search keys and indexers.

Add `"scribe_django"` to `INSTALLED_APPS`, and mount `scribe_django.urls`. The README has the
details.
"""

from ._core.commands import Command, Registry, RunContext, registry
from ._core.indexers import (
    AlgoliaEngine,
    ElasticsearchEngine,
    Indexer,
    MeilisearchEngine,
    PineconeEngine,
    TypesenseEngine,
)
from ._core.log import current_command
from ._core.protocol import ScribeError, Stale
from ._core.search import SearchIndex, tsvector_column_sql
from ._core.service import Jobs
from ._core.tokens import TokenConfig

__version__ = "1.0.0"

__all__ = [
    "AlgoliaEngine",
    "Command",
    "ElasticsearchEngine",
    "Indexer",
    "Jobs",
    "MeilisearchEngine",
    "PineconeEngine",
    "Registry",
    "RunContext",
    "ScribeError",
    "SearchIndex",
    "Stale",
    "TokenConfig",
    "TypesenseEngine",
    "current_command",
    "registry",
    "tsvector_column_sql",
]
