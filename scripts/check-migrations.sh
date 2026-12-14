#!/bin/sh
# Exits 1 while production is missing a migration from supabase/migrations/, or when that
# cannot be checked. A push to main deploys the code but migrates nothing, and #11, #12 and
# #14 all shipped that way (gotchas.md, "A push to `main` does not migrate production").
# Read-only: a dry run applies nothing. `.githooks/pre-push` runs it before a push to main.
set -eu

errors=$(mktemp)
trap 'rm -f "$errors"' EXIT

# `--linked` spelled out: CLI v3 falls back to the local stack in an unlinked checkout,
# which would pass while saying nothing about production.
if ! result=$(bunx supabase db push --linked --dry-run --output-format json 2>"$errors"); then
  cat "$errors" >&2
  echo "check-migrations: could not ask production. If this checkout is not linked, run" >&2
  echo "  bunx supabase link --project-ref beolqxlclwhnvmoglgmo" >&2
  exit 1
fi

printf '%s' "$result" | python3 -c '
import json, sys
result = json.load(sys.stdin)
if result["upToDate"]:
    print("check-migrations: production is up to date")
    sys.exit()
print("check-migrations: production is missing migrations:", file=sys.stderr)
for migration in result["migrations"]:
    print("  " + str(migration), file=sys.stderr)
print("Apply them with `bunx supabase db push`, then push the code straight after.", file=sys.stderr)
sys.exit(1)
'
