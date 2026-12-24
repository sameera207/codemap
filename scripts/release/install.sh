#!/bin/sh
# Install Codemap (CLI, editor, Claude Code plugin) from the latest GitHub release.
#
#   curl -fsSL https://github.com/sameera207/codemap/releases/latest/download/install.sh | sh
#
# Needs: macOS on Apple Silicon, Node 20+ and curl. Re-running it reinstalls the latest release.
# After this, the plugin and the editor keep Codemap up to date on their own.
set -eu

REPO="${CODEMAP_REPO:-sameera207/codemap}"
HOME_DIR="${CODEMAP_HOME:-$HOME/.codemap}"

fail() { echo "codemap install: $*" >&2; exit 1; }

command -v curl >/dev/null 2>&1 || fail "curl not found."
command -v node >/dev/null 2>&1 || fail "Node.js not found. Install Node 20 or newer (brew install node)."
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' || fail "Node 20 or newer is needed (found $(node --version))."

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) PLATFORM=darwin-arm64 ;;
  *) fail "no package for $(uname -s) $(uname -m) yet (only macOS on Apple Silicon)" ;;
esac

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# latest.json: { version, assets: { <platform>: <file> } }, published with every release.
curl -fsSL "https://github.com/$REPO/releases/latest/download/latest.json" -o "$TMP/latest.json" \
  || fail "could not fetch the latest release from github.com/$REPO"
VERSION="$(node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version ?? ""))' "$TMP/latest.json")"
[ -n "$VERSION" ] || fail "latest.json has no version"

echo "Downloading Codemap $VERSION ($PLATFORM)…"
curl -fL --progress-bar "https://github.com/$REPO/releases/download/v$VERSION/codemap-$VERSION-$PLATFORM.tar.gz" \
  -o "$TMP/codemap-$VERSION-$PLATFORM.tar.gz" || fail "release v$VERSION has no package for $PLATFORM"
tar -xzf "$TMP/codemap-$VERSION-$PLATFORM.tar.gz" -C "$TMP" "codemap-$VERSION-$PLATFORM/update.mjs"

mkdir -p "$HOME_DIR"
CODEMAP_HOME="$HOME_DIR" node "$TMP/codemap-$VERSION-$PLATFORM/update.mjs" install "$TMP/codemap-$VERSION-$PLATFORM.tar.gz"

cat <<EOF

Put the CLI on your PATH (add this to ~/.zshrc):
  export PATH="$HOME_DIR/bin:\$PATH"

Then, in a repo: codemap init, codemap adapters install for its languages, and codemap open for the editor.
In Claude Code, start a new session to load the plugin (/codemap:init, /codemap:open).
EOF
