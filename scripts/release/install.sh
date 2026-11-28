#!/bin/sh
# Install Codemap (CLI, editor, Claude Code plugin) from the latest GitHub release.
#
#   gh release download --repo sameera207/codemap --pattern install.sh --output - | sh
#
# Needs: macOS on Apple Silicon, Node 20+, and the GitHub CLI signed in (`gh auth login`),
# because the repo is private. Re-running it reinstalls the latest release. After this, the
# plugin and the editor keep Codemap up to date on their own.
set -eu

REPO="${CODEMAP_REPO:-sameera207/codemap}"
HOME_DIR="${CODEMAP_HOME:-$HOME/.codemap}"

fail() { echo "codemap install: $*" >&2; exit 1; }

command -v gh >/dev/null 2>&1 || fail "GitHub CLI not found. Install it (brew install gh) and run: gh auth login"
gh auth status >/dev/null 2>&1 || fail "gh is not signed in. Run: gh auth login"
command -v node >/dev/null 2>&1 || fail "Node.js not found. Install Node 20 or newer (brew install node)."
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' || fail "Node 20 or newer is needed (found $(node --version))."

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) PLATFORM=darwin-arm64 ;;
  *) fail "no package for $(uname -s) $(uname -m) yet (only macOS on Apple Silicon)" ;;
esac

TAG="$(gh release view --repo "$REPO" --json tagName --jq .tagName)"
VERSION="${TAG#v}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Downloading Codemap $VERSION ($PLATFORM)…"
gh release download "$TAG" --repo "$REPO" --pattern "codemap-$VERSION-$PLATFORM.tar.gz" --dir "$TMP"
tar -xzf "$TMP/codemap-$VERSION-$PLATFORM.tar.gz" -C "$TMP" "codemap-$VERSION-$PLATFORM/update.mjs"

mkdir -p "$HOME_DIR"
CODEMAP_HOME="$HOME_DIR" node "$TMP/codemap-$VERSION-$PLATFORM/update.mjs" install "$TMP/codemap-$VERSION-$PLATFORM.tar.gz"

cat <<EOF

Put the CLI on your PATH (add this to ~/.zshrc):
  export PATH="$HOME_DIR/bin:\$PATH"

Then, in a repo: codemap init, and codemap open for the editor.
In Claude Code, start a new session to load the plugin (/codemap:init, /codemap:open).
EOF
