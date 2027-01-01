---
name: rails-migrations
paths:
  - 'ruby/scribe-rails/db/migrate/*.rb'
---
# Review guide: Rails migrations

## Reversible (Important)

A migration that cannot go back makes a bad release permanent.

Flag:
- A `change` method with an operation that Rails cannot reverse, and no `up` and `down`.

Do not flag:
- A migration that raises `ActiveRecord::IrreversibleMigration` in `down`, with a comment that
  gives the reason.
- A `reversible` block in `change`.

## Deployed code (Important)

The old code continues to run during a deploy. It reads each column that it knows.

Flag:
- The removal or the rename of a column or a table that deployed code reads. The safe order
  is to stop the use first, for example with `ignored_columns`, and to remove it in a later
  release.

## Large tables (Important)

A lock on a large table stops each request that uses the table.

Flag:
- On PostgreSQL, an index that does not have `algorithm: :concurrently` with
  `disable_ddl_transaction!`. `add_reference` adds an index too.
- A NOT NULL constraint or a foreign key that the migration adds and validates in one step.
- A change of column type that rewrites the table.

Do not flag:
- A new table, or a table that the change shows to be small.
- A new column with `null: false` and a constant default.

## Models in a migration (Important)

The model class of today does not match the schema at the time of an old migration.

Flag:
- The use of an app model class.
- A data backfill in a schema migration.
