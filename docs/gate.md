# The gate

One command runs each check of Scribe:

```bash
volta run --node 24.11.1 pnpm gate
```

CI (`.github/workflows/ci.yml`) runs `pnpm gate` and nothing else, so a green local gate is a
green CI. Before the gate, CI only installs: Node 24.11.1, pnpm, Ruby 3.3, uv, PHP 8.4,
Composer, the npm packages, the gem and the Composer packages. `scripts/gate.test.mjs` checks that CI runs no other check.

## Before the first run

1. Install Node 24 with volta. The default Node 22 stops ESLint with
   `ERR_REQUIRE_CYCLE_MODULE`. The gate stops at once on a Node older than 24.
2. Run `volta run --node 24.11.1 pnpm install`.
3. Run `bundle install` in `ruby/scribe-rails`.
4. Install uv. `pnpm test:python` uses it, and uv installs the Python of each package.
5. Install PHP 8.2 or later and Composer 2.7 or later. Run `composer install` in
   `php/scribe-laravel`.
6. Make sure that Google Chrome is installed. The Ember tests and the guide tests run in headless
   Chrome (`testem.cjs`). `CHROME_BIN` names another Chrome or Chromium.

## The steps

The gate runs the steps in this order and stops at the first step that fails. At the end, it
shows a summary with `pass` or `FAIL` for each step.

| Step          | Command             | What it checks                                                           |
| ------------- | ------------------- | ------------------------------------------------------------------------ |
| `format`      | `pnpm format:check` | Prettier.                                                                |
| `build`       | `pnpm build`        | Each package builds, in dependency order.                                |
| `lint`        | `pnpm lint`         | ESLint.                                                                  |
| `typecheck`   | `pnpm typecheck`    | `tsc --build`, the tools project, and `ember-tsc` in each app and addon. |
| `unit`        | `pnpm test`         | Vitest (`packages/*/tests`), the script tests and the CLI tests.         |
| `ember`       | `pnpm test:ember`   | The render tests and the story tests of `test-app`, in Chrome.           |
| `guide`       | `pnpm test:guide`   | The guide tests of `docs-app`, in Chrome.                                |
| `ruby`        | `pnpm test:ruby`    | `bundle exec rspec` in `ruby/scribe-rails`.                              |
| `python`      | `pnpm test:python`  | `uv run pytest` in each package of `python/`.                            |
| `php`         | `pnpm test:php`     | Pest in `php/scribe-laravel`.                                            |
| `conformance` | `pnpm conformance`  | The conformance suite (`packages/conformance/suite`).                    |

To run the gate from one step to the end, use `--from`:

```bash
volta run --node 24.11.1 pnpm gate --from ember
```
