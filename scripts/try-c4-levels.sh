#!/usr/bin/env bash
# Try the C4 levels locally: builds this checkout, makes a demo repo from fixtures/node-sample carved into a
# Commerce container, shows the CLI and plugin output, then opens this checkout's editor on it.
#
#   scripts/try-c4-levels.sh [--dir <path>] [--no-build] [--no-editor] [--install]
#
#   --dir <path>   where to make the demo repo (default: $TMPDIR/codemap-c4-demo; replaced each run)
#   --no-build     skip `pnpm build`
#   --no-editor    don't open the editor at the end
#   --install      also run `pnpm install:local`, so the plugin's hooks use this version
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEMO="${TMPDIR:-/tmp}/codemap-c4-demo"
BUILD=1 EDITOR_OPEN=1 INSTALL=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) DEMO="$2"; shift 2 ;;
    --no-build) BUILD=0; shift ;;
    --no-editor) EDITOR_OPEN=0; shift ;;
    --install) INSTALL=1; shift ;;
    -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
DEMO="${DEMO%/}"
CLI="$ROOT/packages/core/dist/cli.js"
codemap() { node "$CLI" "$@"; }
step() { printf '\n\033[1;34m== %s\033[0m\n\n' "$*"; }

cd "$ROOT"
if [[ $BUILD == 1 ]]; then step "Building this checkout"; pnpm build >/dev/null && echo "built"; fi
if [[ $INSTALL == 1 ]]; then step "Installing this version (pnpm install:local)"; pnpm install:local; fi
[[ -f "$CLI" ]] || { echo "No $CLI: run without --no-build first." >&2; exit 1; }

step "Making the demo repo at $DEMO"
# Only ever replace a folder this script made (it leaves a marker), never anything else at that path.
if [[ -e "$DEMO" ]]; then
  [[ -f "$DEMO/.codemap-c4-demo" ]] || { echo "$DEMO exists and isn't a demo repo this script made; pick another --dir." >&2; exit 1; }
  rm -rf "$DEMO"
fi
cp -R "$ROOT/fixtures/node-sample" "$DEMO"
touch "$DEMO/.codemap-c4-demo"
# The fixture's adapter path is relative to this checkout; point it at the installed one.
sed -i.bak "s#node ../../node_modules/codemap-adapter-node/adapter.mjs#node $ROOT/node_modules/codemap-adapter-node/adapter.mjs#" "$DEMO/.codemap/config.yaml" && rm "$DEMO/.codemap/config.yaml.bak"

# Carve: a Commerce container holding Orders and Payments, with Refunds nested in Payments. Legacy,
# Notifications and Shared stay in Ungrouped; Stripe stays an external beside them.
node --input-type=module -e "
  import { createComponent, moveComponent } from '$ROOT/packages/core/dist/index.js';
  const root = process.argv[1];
  createComponent(root, { id: 'commerce', label: 'Commerce', description: 'Orders and payments', container: true });
  moveComponent(root, 'orders', 'commerce');
  moveComponent(root, 'payments', 'commerce');
  createComponent(root, { id: 'commerce/payments/refunds', label: 'Refunds' });
" "$DEMO"
(cd "$DEMO" && codemap render >/dev/null)
(cd "$DEMO" && git init -q && git add -A && git -c user.name=demo -c user.email=demo@example.com commit -qm "demo: carved node-sample")
echo "Commerce (orders, payments › refunds) · Ungrouped (legacy, notifications, shared) · Stripe"

cd "$DEMO"
step "codemap brief: the map grouped by container"
codemap brief | sed -n '/^Containers/,$p'

step "codemap brief commerce: one container"
codemap brief commerce

step "codemap check: crossings between containers are named first"
codemap check || true

step "system.md: the L2 diagram (render on GitHub or mermaid.live)"
sed -n '/codemap:generated:start/,/codemap:generated:end/p' docs/arch/system.md

step "commerce.md: the Commerce container's L3 diagram"
sed -n '/codemap:generated:start/,/codemap:generated:end/p' docs/arch/commerce/commerce.md

step "Plugin session-start index"
echo '{}' | CODEMAP_BIN="$CLI" CLAUDE_PROJECT_DIR="$DEMO" node "$ROOT/packages/plugin/scripts/context-hook.mjs" session \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(s?JSON.parse(s).hookSpecificOutput.additionalContext:"(no output)"))'

step "Plugin Stop hook after an edit to orders (the change is then undone)"
echo "export const touched = 1;" >> src/orders/checkout.ts
echo '{}' | CODEMAP_BIN="$CLI" CLAUDE_PROJECT_DIR="$DEMO" node "$ROOT/packages/plugin/scripts/check-hook.mjs" stop \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(s?JSON.parse(s).reason:"(let through)"))'
git checkout -q -- . && git clean -qfd -e .codemap-c4-demo

if [[ $EDITOR_OPEN == 1 ]]; then
  step "Opening this checkout's editor on the demo repo"
  # A window from an older build keeps its old code: quit it first to see these changes.
  if pgrep -f "apps/editor --repo" >/dev/null; then
    echo "Note: a dev editor window is already running; if it's from an older build, quit it (⌘Q) and run this again with --no-build."
  fi
  CODEMAP_EDITOR="$ROOT/apps/editor" node "$CLI" open --level 2
fi

cat <<EOF

Try in the editor:
  - Click Commerce (container inspector), click the ✕ 1 line (the component lines behind it)
  - Double-click Commerce, press Enter or click its ▸: it opens in place; do the same to Ungrouped and
    follow the red line from Orders to Notifications; Esc: up to the container, Esc again: close it
  - Click Notifications in the System tree: Ungrouped opens and it's selected; Expand all / Collapse all
  - Select Payments, press Space: Refunds shows inside it; ⌘K "refunds": jump there
  - Select Orders, ⌘O: open its code (set \`editor: code\` in $DEMO/.codemap/config.yaml to choose the app)
  - Select Commerce, Focus: just Commerce, its neighbours as ghosts; Esc: back, Commerce still open
  - + New container, then drag components onto it in the sidebar's System tree

Demo repo: $DEMO (made again on each run)
EOF
