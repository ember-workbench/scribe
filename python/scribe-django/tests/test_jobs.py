import sys
import types

import pytest

from scribe_django._core.commands import Command, Registry
from scribe_django._core.jobs import execute
from scribe_django._core.log import Run
from scribe_django.jobs import CeleryJobs
from scribe_django.store import DjangoStore


@pytest.fixture
def jobs_registry():
    registry = Registry()

    @registry.register
    class Count(Command):
        id = "count"
        title = "Count"

        def run(self, ctx):
            yield 0.25
            yield 0.75
            return {"count": ctx.args["n"]}

    @registry.register
    class Broken(Command):
        id = "broken"
        title = "Broken"

        def run(self, ctx):
            yield 0.1
            raise RuntimeError("boom")

    return registry


def queued(command, **args):
    run = Run(id=command, command=command, arguments=args, context={}, actor="ada",
              status="queued")
    DjangoStore().save_run(run)
    return run.id


def test_execute_runs_a_job_to_the_end(db, jobs_registry):
    store = DjangoStore()
    execute(store, jobs_registry, queued("count", n=3))
    run = store.find_run("count")
    assert (run.status, run.progress, run.result) == ("done", 1.0, {"count": 3})


def test_a_job_that_raises_fails(db, jobs_registry):
    store = DjangoStore()
    execute(store, jobs_registry, queued("broken"))
    run = store.find_run("broken")
    assert run.status == "failed"
    assert run.error["code"] == "command-failed"


def test_celery_jobs_send_the_run_to_the_task(monkeypatch):
    sent = []
    task = types.SimpleNamespace(delay=sent.append)
    monkeypatch.setitem(sys.modules, "scribe_django.tasks",
                        types.SimpleNamespace(run_scribe_job=task))
    CeleryJobs().enqueue("r1")
    assert sent == ["r1"]


def test_thread_jobs_run_the_work_in_a_thread():
    import threading

    from scribe_django._core.jobs import ThreadJobs

    done = threading.Event()
    seen = []
    ThreadJobs(lambda run_id: (seen.append(run_id), done.set())).enqueue("r2")
    assert done.wait(5)
    assert seen == ["r2"]
