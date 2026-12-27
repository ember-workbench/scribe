"""The routes of docs/protocol.md, with no web framework. Each stack turns a request into a call
of this service, and the `Reply` into a response.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlencode

from . import hooks
from .commands import Registry, RunContext
from .history import HistoryReader, own_actor
from .log import Change, LoggedCommand, OpenCommand, Run, Store, opened
from .protocol import (
    ScribeError,
    Stale,
    error,
    forbidden,
    invalid,
    not_found,
    read_headers,
)
from .schema import check_arguments
from .search import Execute, SearchIndex, check_query, search
from .tokens import PROVIDERS, TokenConfig, mint


@dataclass
class Reply:
    """A response: the status, the JSON:API body, `X-Command-Seq`, and a job to start."""

    status: int
    body: Any
    seq: int | None = None
    job: str | None = None


class Jobs:
    """A job backend (ADR 0013). `enqueue` starts a run. `poll` runs before each GET of it."""

    def enqueue(self, run_id: str) -> None:
        raise NotImplementedError

    def poll(self, run_id: str) -> None:
        return None


@dataclass
class Config:
    """The configuration of a host.

    `actor(user)` gives the id of the user in the log and in token ids. `search` has the
    indexes of `POST /search-results`. `reads_all_history(user, scope)` is the policy hook of the
    history (ADR 0019): `True` when the user may read the log rows of all users in the scope. With
    another answer, or with no hook, a user reads only the own log rows, and can undo and redo only
    the own entries.
    """

    registry: Registry
    actor: Callable[[Any], str]
    tokens: TokenConfig | None = None
    jobs: Jobs | None = None
    search: dict[str, SearchIndex] = field(default_factory=dict)
    now: Callable[[], datetime] = field(default=lambda: datetime.now(UTC))
    reads_all_history: Callable[[Any, str], bool] | None = None

    def __post_init__(self) -> None:
        # The log keeps the id of the user, and FastAPI asks for it on the event loop.
        hooks.check_hook("Config", "actor", self.actor, wait=False)
        hooks.check_hook("Config", "reads_all_history", self.reads_all_history)


def _attributes(body: Any) -> dict[str, Any]:
    data = body.get("data") if isinstance(body, dict) else None
    attributes = data.get("attributes") if isinstance(data, dict) else None
    return attributes if isinstance(attributes, dict) else {}


def _size(value: str | None) -> int:
    try:
        size = int(value or 20)
    except ValueError:
        return 20
    return min(size, 100) if size > 0 else 20


# The largest integer of JSON. A larger offset is an error of the database.
MAX_START = 2**53 - 1


def _start(value: str | None) -> int:
    try:
        return min(max(int(value or 0), 0), MAX_START)
    except ValueError:
        return 0


def _latest(changes: list[Change]) -> list[Change]:
    """The last change of each record."""
    latest: dict[tuple[str, str], Change] = {}
    for change in changes:
        latest[(change.label, change.object_id)] = change
    return list(latest.values())


def _has_needs(command: Any, have: list[str] | None) -> bool:
    return have is None or all(key in have for key in command.needs)


def _join_policy(index: SearchIndex, user: Any, query: dict[str, Any]) -> None:
    if index.filter is None:
        return
    policy = hooks.settled(index.filter(user), "The hook `filter` of an index")
    if policy:
        given = query.get("filter")
        query["filter"] = {"and": [policy, given]} if given else policy


class Service:
    def __init__(self, config: Config, store: Store, session: Any = None):
        self.config = config
        self.store = store
        self.session = session

    # --- catalog and options ------------------------------------------------------------------

    def catalog(self, user: Any, context: str | None) -> Reply:
        have = None if context is None else [k.strip() for k in context.split(",") if k.strip()]
        data = [
            command.resource()
            for command in self.config.registry
            if command.allows(user, {}) and _has_needs(command, have)
        ]
        return Reply(200, {"data": data})

    def options(
        self, user: Any, id: str, path: str, params: Callable[[str], str | None]
    ) -> Reply:
        command = self.config.registry.get(id)
        if not command.allows(user, {}):
            raise forbidden()
        step, text = params("filter[step]") or "", params("filter[q]") or ""
        size, start = _size(params("page[size]")), _start(params("page[cursor]"))
        all_options = command.options(self._context(user), step, text)
        rows = list(all_options[start : start + size + 1])
        next_link = None
        if len(rows) > size:
            query = {"filter[step]": step, "filter[q]": text, "page[size]": size}
            next_link = f"{path}?{urlencode({**query, 'page[cursor]': start + size})}"
        data = [
            {"type": "command-options", "id": f"{id}:{step}:{row['value']}:{n}", "attributes": row}
            for n, row in enumerate(rows[:size])
        ]
        return Reply(200, {"data": data, "links": {"next": next_link}})

    def _context(self, user: Any, **extra: Any) -> RunContext:
        actor = self.config.actor(user) if user is not None else ""
        return RunContext(
            args=extra.get("args", {}),
            context=extra.get("context", {}),
            user=user,
            actor=actor,
            if_match=extra.get("if_match"),
            session=self.session,
        )

    # --- runs ---------------------------------------------------------------------------------

    def _check_run(self, user: Any, command: Any, context: Any, args: dict[str, Any]) -> None:
        if not isinstance(context, dict):
            raise invalid("context is an object", source={"pointer": "/data/attributes/context"})
        if not command.allows(user, context):
            raise forbidden()
        missing = [key for key in command.needs if not context.get(key)]
        if missing:
            raise invalid(
                "Missing context",
                detail=f"The command needs {', '.join(missing)}.",
                source={"pointer": "/data/attributes/context"},
            )
        problems = check_arguments(command.arguments, args)
        if problems:
            raise ScribeError(422, problems)

    def _checked_run(self, user: Any, body: Any) -> tuple[Any, Any, Any]:
        """The command, the context and the arguments of the body, after their checks."""
        attributes = _attributes(body)
        command = self.config.registry.get(str(attributes.get("command") or ""))
        context = attributes.get("context") or {}
        args = attributes.get("arguments")
        args = {} if args is None else args
        self._check_run(user, command, context, args)
        return command, context, args

    def run(self, user: Any, body: Any, header: Callable[[str], str | None]) -> Reply:
        command, context, args = self._checked_run(user, body)
        headers = read_headers(header)
        if headers.errors:
            raise ScribeError(400, headers.errors)

        actor = self.config.actor(user)
        previous = self.store.find_retry(actor, headers.client_id) if headers.client_id else None
        if previous:
            return Reply(200, {"data": previous.resource()}, previous.seq)

        run = Run(
            id=str(uuid.uuid4()),
            command=command.id,
            arguments=args,
            context=context,
            actor=actor,
            client_id=headers.client_id,
        )
        ctx = self._context(user, args=args, context=context, if_match=headers.if_match)
        if command.is_job:
            run.status = "queued"
            with self.store.atomic():
                self.store.save_run(run)
            return Reply(202, {"data": run.resource()}, job=run.id)
        return self._run_now(command, run, ctx, headers)

    def _run_now(self, command: Any, run: Run, ctx: RunContext, headers: Any) -> Reply:
        scope = (headers.command and headers.command.scope) or command.scope_for(ctx) or ""
        open_command = OpenCommand(
            self.store,
            command=command.id,
            scope=scope,
            actor=run.actor,
            group=headers.group,
            client_id=headers.client_id,
            if_match=headers.if_match,
        )
        try:
            with self.store.atomic(), opened(open_command):
                run.result = command.run(ctx)
                run.seq = open_command.seq
                self.store.save_run(run)
        except Stale as stale:
            raise self.stale(ctx.user, stale.model, stale.object_id, stale.version) from stale
        except ScribeError:
            raise
        except Exception as caught:
            raise ScribeError(
                500, [error(500, "command-failed", "The command failed", detail=str(caught))]
            ) from caught
        return Reply(201, {"data": run.resource()}, run.seq)

    def _is_actor(self, user: Any, actor: str) -> bool:
        # The log keeps the id as a text, and the `actor` function of a host can give a number.
        return str(self.config.actor(user)) == actor

    def _run_of(self, user: Any, id: str) -> Run:
        """The run of the user. A run of another user is the same as a run that does not exist."""
        run = self.store.find_run(id)
        if run is None or not self._is_actor(user, run.actor):
            raise not_found(f"Run {id}")
        return run

    def poll(self, user: Any, id: str) -> Reply:
        self._run_of(user, id)
        if self.config.jobs:
            self.config.jobs.poll(id)
        return Reply(200, {"data": self._run_of(user, id).resource()})

    def _reader(self, user: Any) -> HistoryReader:
        own = own_actor(user, self.config.actor)
        return HistoryReader(user, own, self.config.reads_all_history)

    def stale(self, user: Any, label: str, object_id: str, version: int | None) -> ScribeError:
        """The 409 error of a record that changed. It names the last writer only when the user may
        read that log row.
        """
        last = self.store.last_write(label, object_id)
        if last and not self._reader(user).reads(last[0], last[2]):
            last = None
        meta = {
            "actor": {"id": last[0]} if last else None,
            "seq": last[1] if last else None,
            "version": version,
        }
        return ScribeError(409, [error(409, "stale", "The record changed", meta=meta)])

    # --- history, undo and redo ---------------------------------------------------------------

    def history(self, user: Any, path: str, params: Callable[[str], str | None]) -> Reply:
        scope = params("filter[scope]")
        if not scope:
            raise invalid("filter[scope] is required", source={"parameter": "filter[scope]"})
        size, start = _size(params("page[size]")), _start(params("page[cursor]"))
        reader = self._reader(user)
        keys = self._readable_keys(reader, scope, start, size + 1)
        next_link = None
        if len(keys) > size:
            query = {"filter[scope]": scope, "page[size]": size, "page[cursor]": start + size}
            next_link = f"{path}?{urlencode(query)}"
        groups = self.store.groups(keys[:size])
        data = []
        for key in keys[:size]:
            # The check of each row comes after the query of the keys: a group can have rows in
            # more than one scope, and another user can add a row at any time.
            rows = reader.readable(groups[key])
            if rows:
                data.append(self.entry(key, rows, whole=len(rows) == len(groups[key])))
        return Reply(200, {"data": data, "links": {"next": next_link}})

    def _readable_keys(
        self, reader: HistoryReader, scope: str, start: int, count: int
    ) -> list[str]:
        if reader.reads_all(scope):
            return self.store.history_keys(scope, start, count)
        if reader.own is None:
            return []
        return self.store.history_keys(scope, start, count, actor=reader.own)

    def entry(self, key: str, rows: list[LoggedCommand], whole: bool = True) -> dict[str, Any]:
        """The entry of some log rows. `whole` is False when the user may not read each of its
        rows.
        """
        last = rows[-1]
        changes = [change for row in rows for change in row.changes]
        undone = rows[0].undone
        return {
            "type": "history-entries",
            "id": key,
            "attributes": {
                "seq": last.seq,
                "command": last.command,
                "scope": last.scope,
                "group": last.group,
                "actor": {"id": last.actor},
                "createdAt": last.created_at.isoformat().replace("+00:00", "Z"),
                "undone": undone,
                "undoable": whole and not undone and self._at_logged(changes),
                "changes": [change.resource() for change in changes],
            },
        }

    def _at_logged(self, changes: list[Change]) -> bool:
        return self._moved(changes) is None

    def _moved(self, changes: list[Change]) -> Change | None:
        """The first record that is not at the version that the log wrote, or None."""
        for change in _latest(changes):
            version = self.store.current_version(change.label, change.object_id)
            expected = None if change.op == "delete" else change.version_after
            if version != expected:
                return change
        return None

    def _policy_context(self, user: Any, member: LoggedCommand) -> dict[str, str]:
        """The context that the policy hook gets for an undo or a redo of a logged command.

        For a run of another user, it is the context of that run. For an own run, it is empty,
        as in the catalog: the run already had this check, and the record can be gone now, for
        example after a delete. A host write has no context.
        """
        if member.client_id is None or self._is_actor(user, member.actor):
            return {}
        run = self.store.find_retry(member.actor, member.client_id)
        return run.context if run and run.command == member.command else {}

    def _members_to_change(self, user: Any, key: str, undo: bool) -> list[LoggedCommand]:
        members = self.store.group(key)
        if not members:
            raise not_found(f"History entry {key}")
        # The answer has each log row of the entry, so the user must be able to read all of them.
        if len(self._reader(user).readable(members)) < len(members):
            raise forbidden()
        for member in members:
            if member.command not in self.config.registry:
                continue
            command = self.config.registry.get(member.command)
            if not command.allows(user, self._policy_context(user, member)):
                raise forbidden()
        if members[0].undone == undo:
            title = "The entry is already undone" if undo else "The entry is not undone"
            raise ScribeError(409, [error(409, "not-writable", title)])
        return members

    def undo_or_redo(self, user: Any, body: Any, undo: bool) -> Reply:
        key = str(_attributes(body).get("entry") or "")
        members = self._members_to_change(user, key, undo)
        changes = [change for member in members for change in member.changes]
        with self.store.atomic():
            if undo:
                self._undo(user, changes)
            else:
                self._redo(user, changes)
            self.store.save_group(key, undo, changes)
        for member in members:
            member.undone = undo
        return Reply(201, {"data": self.entry(key, members)})

    def _undo(self, user: Any, changes: list[Change]) -> None:
        moved = self._moved(changes)
        if moved:
            raise self._stale_change(user, moved)
        for change in reversed(changes):
            change.undo_version = self.store.revert(change)

    def _redo(self, user: Any, changes: list[Change]) -> None:
        # The undo reverts the newest change first, so the oldest change of a record has the
        # version that the undo wrote last.
        undone: dict[tuple[str, str], int | None] = {}
        for change in reversed(changes):
            undone[(change.label, change.object_id)] = change.undo_version
        for change in _latest(changes):
            version = self.store.current_version(change.label, change.object_id)
            if version != undone[(change.label, change.object_id)]:
                raise self._stale_change(user, change)
        for change in changes:
            self.store.reapply(change)

    def _stale_change(self, user: Any, change: Change) -> ScribeError:
        version = self.store.current_version(change.label, change.object_id)
        return self.stale(user, change.label, change.object_id, version)

    # --- search tokens ------------------------------------------------------------------------

    def _token_config(self, user: Any, provider: str, index: str) -> TokenConfig:
        tokens = self.config.tokens
        if tokens is None or provider not in PROVIDERS or provider not in tokens.keys:
            raise not_found(f"Token minting for {provider}")
        if index not in tokens.indexes:
            raise not_found(f"Index {index}")
        if tokens.allowed is not None:
            answer = tokens.allowed(user, provider, index)
            if not hooks.permits(answer, "The hook `allowed` of the tokens"):
                raise forbidden()
        return tokens

    def token(self, user: Any, body: Any) -> Reply:
        attributes = _attributes(body)
        provider = str(attributes.get("provider") or "")
        index = str(attributes.get("index") or "")
        tokens = self._token_config(user, provider, index)
        now = self.config.now()
        expires_at = int(now.timestamp()) + tokens.ttl
        token = mint(tokens, provider, index, user, expires_at)
        actor = self.config.actor(user)
        expires = datetime.fromtimestamp(expires_at, UTC).isoformat().replace("+00:00", "Z")
        data = {
            "type": "search-tokens",
            "id": f"{provider}:{index}:{actor}",
            "attributes": {
                "provider": provider,
                "index": index,
                "token": token,
                "expiresAt": expires,
            },
        }
        return Reply(201, {"data": data})


    # --- search results -----------------------------------------------------------------------

    def _checked_search(self, user: Any, n: int, item: Any) -> tuple[SearchIndex, dict[str, Any]]:
        attributes = _attributes({"data": item})
        name = str(attributes.get("index") or "")
        index = self.config.search.get(name)
        if index is None:
            pointer = f"/data/{n}/attributes/index"
            raise not_found(f"Index {name}", source={"pointer": pointer})
        if index.allowed is not None and not hooks.permits(
            index.allowed(user), f'The hook `allowed` of the index "{name}"'
        ):
            raise forbidden()
        query = check_query(index, attributes.get("query"), f"/data/{n}/attributes/query")
        _join_policy(index, user, query)
        return index, query

    def search(self, user: Any, body: Any, execute: Execute) -> Reply:
        """`POST /search-results`. `execute` runs one SQL statement on the database of the
        indexes. The checks of all searches come first, so a bad search runs no SQL.
        """
        items = body.get("data") if isinstance(body, dict) else None
        if not isinstance(items, list) or not items:
            raise invalid("data is a list of searches", source={"pointer": "/data"})
        searches = [self._checked_search(user, n, item) for n, item in enumerate(items)]
        data = [
            {"type": "search-results", "id": str(n), "attributes": search(index, query, execute)}
            for n, (index, query) in enumerate(searches)
        ]
        return Reply(200, {"data": data})
