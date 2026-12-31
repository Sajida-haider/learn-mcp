#!/usr/bin/env bash
# Enforces ARCHITECTURE.md boundaries across src/ and widgets/.
# Note: Static regex checks cannot catch dynamic imports (e.g. import(var)),
# bracket-notation env access (e.g. env[key]), or SQL constructed at runtime.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SRC_DIR="$ROOT_DIR/src"
WIDGETS_DIR="$ROOT_DIR/widgets"

if [[ ! -d "$SRC_DIR" || ! -d "$WIDGETS_DIR" ]]; then
  echo "ARCHITECTURE CHECK FAILED: required directory missing (src/ or widgets/)." >&2
  exit 1
fi

fail=0

check_absent() {
  local rule="$1"
  local pattern="$2"
  local allow_regex="$3"
  shift 3
  local files=("$@")
  local matches
  matches="$(grep -rnE "$pattern" "${files[@]}" || true)"
  if [[ -n "$matches" ]]; then
    while IFS= read -r line; do
      local file="${line%%:*}"
      local rel="${file#"$ROOT_DIR/"}"
      if [[ -n "$allow_regex" && "$rel" =~ $allow_regex ]]; then
        continue
      fi
      echo "ARCHITECTURE VIOLATION [$rule]: $rel:${line#*:}" >&2
      fail=1
    done <<< "$matches"
  fi
}

mapfile -t ALL_SRC < <(find "$SRC_DIR" -type f -name "*.ts")
mapfile -t ALL_WIDGETS < <(find "$WIDGETS_DIR" -type f \( -name "*.ts" -o -name "*.tsx" \))

# Rule 1: Only src/db.ts may import pg or call set_config('app.tenant_id', ...)
check_absent "Rule 1 (db driver only in src/db.ts)" 'from ["'\'']pg["'\'']|set_config\(["'\'']app\.tenant_id' '^src/db\.ts$' "${ALL_SRC[@]}" "${ALL_WIDGETS[@]}"

# Rule 2: Widgets must never import server/db/tenant modules
check_absent "Rule 2 (widgets isolated from src/)" 'from ["'\'']\.\./.*src/' '^$' "${ALL_WIDGETS[@]}"

# Rule 3: Tool input schemas must not declare orgId or userId fields (output schemas may return them)
input_violations="$(node -e '
const fs = require("node:fs");
for (const f of ["src/server.ts", "src/company-tools.ts"]) {
  const lines = fs.readFileSync(f, "utf8").split(/\r?\n/);
  let inInput = false;
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/inputSchema\s*:/.test(line)) { inInput = true; depth = 0; }
    if (inInput) {
      for (const ch of line) {
        if (ch === "{") depth++;
        else if (ch === "}") depth--;
      }
      if (/^\s*(orgId|userId)\s*:/.test(line)) {
        console.log(`${f}:${i + 1}:${line.trim()}`);
      }
      if (depth <= 0 && /\)/.test(line)) inInput = false;
    }
  }
}
')"
if [[ -n "$input_violations" ]]; then
  while IFS= read -r v; do
    echo "ARCHITECTURE VIOLATION [Rule 3 (no orgId/userId in tool input schemas)]: $v" >&2
  done <<< "$input_violations"
  fail=1
fi

# Rule 4: Only auth.ts, security.ts, db.ts, and pagination.ts may read secret env vars
check_absent "Rule 4 (secret env access restricted)" 'BETTER_AUTH_SECRET|PROD_DATABASE_URL|TEST_DATABASE_URL' '^src/(auth|security|db|pagination)\.ts$' "${ALL_SRC[@]}"

if [[ "$fail" -ne 0 ]]; then
  exit 1
fi

echo "Architecture check passed (4 rules verified across ${#ALL_SRC[@]} src files and ${#ALL_WIDGETS[@]} widget files)."
