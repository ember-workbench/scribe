"""Who reads which rows of the log (ADR 0019), with no web framework."""

import pytest

from scribe_django._core.history import HistoryReader, own_actor
from scribe_django.conf import default_actor


class User:
    def __init__(self, pk):
        self.pk = pk


class AnonymousUser:
    """The user of `django.contrib.auth` for a request with no user. That app is not installed."""

    pk = None
    is_authenticated = False


def test_a_user_with_an_id_has_own_rows():
    assert own_actor(User(0), default_actor) == "0"
    assert own_actor(User("ada"), default_actor) == "ada"


@pytest.mark.parametrize("user", [None, AnonymousUser(), User(None), User("")])
def test_a_request_with_no_user_has_no_own_rows(user):
    assert own_actor(user, default_actor) is None


def test_an_anonymous_user_has_no_own_rows_when_the_actor_function_gives_a_name():
    assert own_actor(None, lambda user: "guest") is None
    assert own_actor(AnonymousUser(), lambda user: "guest") is None


def test_the_hook_runs_one_time_for_each_scope():
    calls = []

    def hook(user, scope):
        calls.append((user, scope))
        return scope == "a:1"

    reader = HistoryReader("ada", "ada", hook)
    assert [reader.reads("bob", scope) for scope in ("a:1", "b:1", "a:1", "b:1")] == [
        True, False, True, False]
    assert calls == [("ada", "a:1"), ("ada", "b:1")]


def test_an_own_row_needs_no_hook():
    reader = HistoryReader("ada", "ada", None)
    assert reader.reads("ada", "a:1")
    assert not reader.reads("bob", "a:1")
    assert not HistoryReader(None, None, None).reads("None", "a:1")


@pytest.mark.parametrize("answer", [1, "yes", object(), None])
def test_only_true_permits_the_rows_of_other_users(answer):
    assert not HistoryReader("ada", "ada", lambda user, scope: answer).reads_all("a:1")


def test_an_async_hook_permits_nothing():
    answers = []

    async def hook(user, scope):
        return True

    def spy(user, scope):
        answers.append(hook(user, scope))
        return answers[0]

    assert not HistoryReader("ada", "ada", spy).reads_all("a:1")
    answers[0].close()
