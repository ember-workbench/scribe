"""Scribe for FastAPI: the command router, the command log with undo, the search route, scoped
search keys and indexers. The README has the details.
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
from .router import Scribe, Write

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
    "Scribe",
    "ScribeError",
    "SearchIndex",
    "Stale",
    "TokenConfig",
    "TypesenseEngine",
    "Write",
    "current_command",
    "registry",
    "tsvector_column_sql",
]
