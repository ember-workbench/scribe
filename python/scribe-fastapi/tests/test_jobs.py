from sqlalchemy.orm import sessionmaker

from scribe_fastapi._core.commands import Command, Registry
from scribe_fastapi._core.log import Run
from scribe_fastapi.jobs import SessionJobs
from scribe_fastapi.store import SqlStore
from tests.conformance.app import make_app


def test_session_jobs_run_a_job_to_the_end():
    _, scribe = make_app("sqlite://")
    sessions: sessionmaker = scribe.session_factory
    registry = Registry()

    @registry.register
    class Count(Command):
        id = "count"
        title = "Count"

        def run(self, ctx):
            yield 0.5
            return {"count": ctx.args["n"], "session": ctx.session is not None}

    with sessions.begin() as session:
        SqlStore(session).save_run(
            Run(
                id="r1",
                command="count",
                arguments={"n": 2},
                context={},
                actor="ada",
                status="queued",
            )
        )
    SessionJobs(sessions, registry).enqueue("r1")
    with sessions() as session:
        run = SqlStore(session).find_run("r1")
    assert (run.status, run.result) == ("done", {"count": 2, "session": True})
