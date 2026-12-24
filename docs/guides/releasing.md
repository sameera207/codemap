# Installing, updating and releasing Codemap

Two kinds of install:

| | Dev machine | Any other machine |
|---|---|---|
| Installed by | `pnpm install:local` in the checkout | `install.sh` from the latest GitHub release |
| `~/.codemap/install.json` `source` | `local` | `release` |
| Editor | runs Electron from the checkout | `~/.codemap/editor/Codemap.app` |
| Plugin | the checkout's marketplace (`/plugin marketplace add <checkout>`) | `~/.codemap/plugin`, registered with Claude Code by the installer |
| Auto-update | never: your local build stays put | yes |

## Install on another machine

Needs macOS on Apple Silicon and Node 20+ (`brew install node`):

```sh
curl -fsSL https://github.com/sameera207/codemap/releases/latest/download/install.sh | sh
export PATH="$HOME/.codemap/bin:$PATH"   # add to ~/.zshrc
```

This installs the CLI, `Codemap.app`, the updater, and the plugin (it runs
`claude plugin marketplace add ~/.codemap/plugin` and `claude plugin install codemap@codemap`).
Start a new Claude Code session to load the plugin. Running it again reinstalls the latest release.

## How updates reach installed machines

The updater is `~/.codemap/update.mjs` (source: `scripts/release/update.mjs`). Three things run it:

- **The plugin.** On every Claude Code session start, `update-hook.mjs` runs it in the background.
  It checks GitHub at most every 6 hours, and the session never waits on it. The next session after an update shows
  "Codemap updated X → Y".
- **The editor.** On launch and every 6 hours while it's open, it runs the same check. When a newer
  version is installed (by its own check or the plugin's), it offers **Restart now**.
- **You.** `codemap update` installs the latest release now. `codemap update --check` only reports.

An update reads the latest release's `latest.json` and downloads the `codemap-<version>-darwin-arm64.tar.gz`
it names, both with curl from the public release assets. It then swaps in
the CLI, app, plugin and updater, and refreshes the plugin with
`claude plugin marketplace update codemap` + `claude plugin update codemap@codemap`. The new plugin
takes effect in new sessions.

Set `CODEMAP_NO_AUTO_UPDATE=1` to turn off the background checks. `CODEMAP_UPDATE_INTERVAL_MINUTES`
changes the 6-hour interval.

## Release a new version

On this machine, with your changes merged to `main`:

```sh
pnpm release:try          # optional: build the package and test install + auto-update in a sandbox
pnpm release              # patch; or: pnpm release minor | major | 1.2.3   (--dry-run to only build and test)
```

`pnpm release` checks that `main` is clean and up to date with origin, then builds, runs the tests
and `codemap check`. It asks for confirmation, bumps the version (core, contract, editor, plugin,
`plugin.json`, `version.ts`), commits `Release vX.Y.Z`, tags it and pushes both.

The tag push runs [`.github/workflows/release.yml`](../../.github/workflows/release.yml) on an Apple Silicon
runner. It repeats the build, tests and checks, packages, installs the package into a temp dir as a
smoke test, and publishes a GitHub release with `codemap-<version>-darwin-arm64.tar.gz`,
`install.sh` and `latest.json`. Installed machines pick it up within 6 hours, or immediately with
`codemap update`. To rebuild an existing tag, run the workflow by hand ("Run workflow", with the tag).

### When GitHub can't build it

GitHub is sometimes short of Apple Silicon runners: the run stays queued, then fails after 15 minutes with
"The job was not acquired by Runner of type hosted". Run it again later, or publish the tag from this machine:

```sh
pnpm release:publish      # --dry-run to do everything but publish
```

It does what the workflow does, for the version checked out here: checks the commit is the one tagged on
GitHub and isn't released yet, builds, tests, packages, and installs the package into a temp folder. Then it
asks, cancels a run still waiting for a runner, publishes the release and checks the uploaded package. If a
run is already building, it stops and leaves that run to finish. Don't re-run the workflow afterwards: it would
replace the published files with a new build.

Adapters are released from [codemap-adapters](https://github.com/sameera207/codemap-adapters), each with its own
version. A Codemap release doesn't include or update them, and leaves the ones already installed alone. The Node
adapter this repo's own tests and checks use is pinned in the root `package.json`.

Each release also has `codemap-contract-<version>.tgz`, which the adapters repo tests against.

## Testing locally

`pnpm release:try` builds the package exactly as CI does and installs it into `out/try/home`. It
doesn't touch `~/.codemap` or Claude Code's plugin config. It then runs the installed CLI and
`codemap check`, publishes a fake next version to a local feed (`CODEMAP_RELEASE_DIR`) and runs the
updater against it: throttling, the update itself, "nothing newer", and the plugin's one-time notice.
At the end it prints a command that opens the sandboxed editor, so you can see the restart prompt.

Pieces on their own:

```sh
pnpm package                                         # build out/release/
node scripts/release/update.mjs install out/release/codemap-*.tar.gz   # install it for real into ~/.codemap
CODEMAP_HOME=/tmp/cm CODEMAP_SKIP_CLAUDE=1 node scripts/release/update.mjs install out/release/codemap-*.tar.gz
CODEMAP_RELEASE_DIR=out/release codemap update --check   # use a local folder instead of GitHub
```

Installing a release into the real `~/.codemap` on the dev machine switches it to `source: release`
(auto-updating, app editor). `pnpm install:local` switches it back. The plugin step skips itself while
the `codemap` marketplace points at your checkout.

## Package layout

```
codemap-<version>-darwin-arm64/
  manifest.json              version, platform, commit
  update.mjs                 installer/updater
  bin/codemap.mjs            CLI (one esbuild bundle)
  adapters/                  empty: updaters up to 0.3.4 expect the folder
  editor/Codemap.app         Electron app (main bundled with esbuild, ad-hoc signed)
  plugin/                    one-plugin marketplace: .claude-plugin/marketplace.json + codemap/
```

The app is ad-hoc signed, not notarized. Files fetched with curl aren't quarantined, so Gatekeeper
doesn't block it. If you copy the package to a machine some other way, for example by a browser download, run
`xattr -dr com.apple.quarantine ~/.codemap/editor/Codemap.app`.
