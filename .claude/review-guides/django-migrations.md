---
name: django-migrations
paths:
  - 'python/scribe-django/src/**/migrations/*.py'
---
# Review guide: Django migrations

## Reversible (Important)

A migration that cannot go back makes a bad release permanent.

Flag:
- `RunPython` with no reverse function, or `RunSQL` with no `reverse_sql`.

Do not flag:
- `RunPython.noop` as the reverse, with a comment that gives the reason.

## Models in a migration (Important)

The model class of today does not match the schema at the time of an old migration.

Flag:
- The use of an app model class from an import in the code of `RunPython`. Use
  `apps.get_model`.

## Large tables and deployed code (Important)

Flag:
- A schema change and a data change in one migration.
- A new column that is not null and has no default, on a table that has rows.
- The removal or the rename of a column in the same release as the code that stops its use.
- On PostgreSQL, an index on a large table that is not concurrent (`AddIndexConcurrently`).

## Names (Nit)

- A migration name says what the migration does.
