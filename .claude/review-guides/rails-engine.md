---
name: rails-engine
paths:
  - 'ruby/scribe-rails/lib/**/*.rb'
  - 'ruby/scribe-rails/app/**/*.rb'
  - 'ruby/scribe-rails/config/**/*.rb'
  - 'ruby/scribe-rails/db/migrate/*.rb'
---
# Review guide: Rails gem or engine

## Load order (Important)

A gem loads before the app has its configuration. A framework class that loads too early makes
the boot slow, and it can ignore the settings of the app.

Flag:
- A reference to a framework class, such as `ActiveRecord::Base`, that runs when the gem
  loads, where `ActiveSupport.on_load` is correct.
- A read of the configuration of the app when the gem loads, where an initializer is correct.

Do not flag:
- A subclass of a framework class in `app/` of an engine. The autoloader loads it later.

## Code reload (Important)

In development, Rails replaces each class of the app after a change. A class that the gem
keeps is then an old class.

Flag:
- A class of the app in a constant, a class variable or the configuration, where its name as a
  string is correct.
- A module of `app/` that goes into a framework class, or a middleware of `app/`. Rails does
  not replace it there.
- A `to_prepare` block that gives a wrong result when it runs two times.

## Namespace (Important)

The app and the gem share one process. The app must always win.

Flag:
- An engine with no `isolate_namespace`.
- A class, a helper, a table, a route or an asset of the gem outside its namespace.
- A patch of Ruby, Rails or a different gem.
- A link from a view of the engine to a page of the app, with no `main_app`.

Do not flag:
- An extension through a hook of Rails, such as a concern that the app includes.

## Threads (Important)

The server of the app runs many requests in one process.

Flag:
- State of one request in a class variable, or in an instance variable of a class or a module.
- A shared cache or registry that changes after the boot, with no lock.
- State in `Thread.current` that nothing clears, where `ActiveSupport::CurrentAttributes` is
  correct.

## Migrations and data (Important)

An app copies the migrations of an engine one time. It does not get a later change to the same
file.

Flag:
- A change to a migration that is in a release. Add a new migration.
- A migration that cannot go back, with no reason in a comment.
- A uniqueness validation, or a check and then a write, with no unique index or lock.
- A relation to a class of the app with its name in the code, where the app must set it.

## Access and input (Important)

The gem cannot know who can see a record. The app must be able to say it.

Flag:
- An action or a job that accepts an id from the user, with no scope or authorization hook, or
  with no test that a user with no access is refused.
- A controller that permits each user by default, when the docs do not say so.
- `permit!`, or a permitted attribute that the server must own.
- `raw`, `html_safe` or `<%==` on user data.
- String interpolation in a SQL fragment.

## Queries and jobs (Important)

Flag:
- A loop over a relation that reads an association with no `includes` or `preload`.
- A job that is enqueued in a transaction before the commit.
- A job that gives a wrong result when it runs two times.
- A callback that the gem adds to a model of the app, with no text in the docs.

Do not flag:
- An enqueue in a transaction, when Active Job holds the enqueue until the commit
  (`enqueue_after_transaction_commit`).

## The package (Nit)

Flag:
- The use of an API that is newer than the lowest version of Rails or Ruby that the gemspec
  gives (Important).
- A file that the gem needs and `spec.files` does not include (Important).
- A dependency on `rails`, where `railties` and the frameworks that the gem uses are
  sufficient.

## Tests

Flag:
- New behaviour that no test uses (Important).
- Behaviour that is tested only through mocks, where a small app in the tests can run it
  (Important).
- Test style (Nit).

## Ethos (Nit)

- Use convention before configuration. A new option has a default that is safe.
- Use a feature of Rails before a gem. Each dependency is also a dependency of the app.
- Let the app replace a part through a class name, a block or a subclass.
