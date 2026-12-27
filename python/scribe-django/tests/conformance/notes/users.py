"""The two users of the conformance app. `X-Test-User: bob` is Bob. No header is Ada."""

from collections.abc import Callable
from dataclasses import dataclass

from django.http import HttpRequest, HttpResponse


@dataclass
class TestUser:
    pk: str
    is_authenticated: bool = True


def actor(user: TestUser) -> str:
    return user.pk


def reads_all_history(user: TestUser, scope: str) -> bool | str:
    """For Bob, the answer for the scope `text:1` is a text."""
    return user.pk == "ada" or scope == "team:1" or (scope == "text:1" and "yes")


class TestUserMiddleware:
    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]):
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        name = request.headers.get("X-Test-User") or "ada"
        setattr(request, "user", TestUser(name if name in ("ada", "bob") else "ada"))
        return self.get_response(request)
