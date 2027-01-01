---
name: django-package
paths:
  - 'python/scribe-django/src/**/*.py'
---
# Review guide: Django package

## Startup (Important)

The code of a package runs at the start of each management command of the project. A query
there can read the production database in a test run.

Flag:
- A query in `AppConfig.ready()` or in the scope of a module.
- An import of a model in the scope of `apps.py` or of the `__init__.py` of the package.
- Work in `ready()` that is wrong when `ready()` runs two times, such as a signal handler with
  no `dispatch_uid`.

## Settings (Important)

The project owns its settings, and its tests change them with `override_settings`.

Flag:
- A setting that the package reads in the scope of a module, so a later change has no effect.
- A new setting with no prefix of the package, no default and no text in the docs.
- A wrong or missing value that gives an error only in a request, where a system check or
  `ImproperlyConfigured` is correct.
- A change to the settings of the project.

## Models and migrations (Important)

The migrations of a package run in databases that its authors do not see.

Flag:
- A package with models and no `default_auto_field` in its `AppConfig`.
- A relation to `auth.User`, where `settings.AUTH_USER_MODEL` is correct.
- A change to a model with no migration in the same change.
- A change to a migration that is in a release. Add a new migration.
- A change to the `label` of an app that is in a release.
- A migration that cannot go back, with no reason in a comment.

## Databases (Important)

A project can have more than one database, and a database that is not yours.

Flag:
- `transaction.atomic()`, `on_commit` or `connection` with no alias, when the query can use a
  different database.
- Raw SQL for one database, with no check of the vendor and no text in the docs.
- Raw SQL with a value in the string, where a parameter is correct.
- A check and then a write, with no constraint or lock that stops a second request.

Do not flag:
- SQL for one database in a module that the docs give for that database only.

## Access and fields (Important)

The package cannot know who can see a row. The project must be able to say it.

Flag:
- An endpoint that accepts an id from the user, with no filter or permission hook, or with no
  test that a user with no access is refused.
- A view whose default permits each user, when the docs do not say so.
- A serializer or a form with `fields = '__all__'`, or with a writable field that the server
  must own.

## Queries (Important)

Flag:
- A loop over rows that reads a related object, with no `select_related` or
  `prefetch_related`.
- A list endpoint or a task with no test that its query count is the same for few rows and for
  many rows.

## Async and threads (Important)

A project can run the package in threads and under ASGI.

Flag:
- A call of the sync ORM or of blocking I/O in an async function.
- State of one request in a module variable or a class attribute.
- A middleware that supports only one of sync and async, and does not say so.
- A task that is enqueued in a transaction and not in `transaction.on_commit`, or that gives a
  wrong result when it runs two times.

## The project (Nit)

Flag:
- A patch of Django or of a different package (Important).
- The use of an API that is newer than the lowest version of Django or Python that the
  manifest gives (Important).
- URLs with no `app_name`, or a template or a static file outside the folder of the package.

## Tests

Flag:
- New behaviour that no test uses (Important).
- Behaviour that is tested only through mocks (Important).
- Test style (Nit).

## Ethos (Nit)

- Use the ORM, the auth and the checks of Django before custom code.
- Let the project replace a part through a setting, a subclass or a hook.
- Prefer explicit code. A reader must find the behaviour from the call.
