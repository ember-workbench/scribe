#!/bin/sh
# The Python gate: Ruff and the tests of each package. `pnpm test:python` and `pnpm gate` run this
# file. It needs uv (https://docs.astral.sh/uv/). uv installs the Python of `.python-version`.
set -eu
root="$(cd "$(dirname "$0")/.." && pwd)"
for pkg in scribe-django scribe-fastapi; do
  echo "== python/$pkg"
  (
    cd "$root/python/$pkg"
    uv run --frozen ruff check
    uv run --frozen ruff format --check
    uv run --frozen pytest -q
  )
done
