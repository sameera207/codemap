# Multi-repo maps and workspaces

Status: **built** on `feat/multi-repo` (build steps 1–11 below), from the design discussion on 2026-12-21.
SPEC §5.1.2 now points here, and DECISIONS has D29. The open questions (§14) are still open.

## 1. Problem

A system often spans several repos: a monolith and the services around it, or a set of services owned by
different teams. Codemap today has two models that don't meet:

- **The hub.** One repo's `system.md` lists every codebase (`codebases:` with `id`, `name`, `repo`), and
  components in other codebases sit in that one map as labels. Their covers aren't checked, nobody in the
  other repo can brief or build them, and lines to them are drawn by hand.
- **Per-repo init.** `codemap init` gives each repo its own map, which knows nothing about the system it is
  part of. The only link today is `hasMap` and **Open its map** in the codebase dialog, which switches the
  window to the other repo's map.

So mapping repo B from repo A's map makes dead copies, and mapping B in B makes a second, separate picture.
Both drift. And a repo used by two teams must not end up with two architecture documents.

Most people also don't start inside a repo: they download the Codemap app and open it.

## 2. Principles

1. **Each repo owns its own map.** A repo's components, ports and lines live in that repo
   (`.codemap/` and `docs/arch/`), beside the code they describe. No repo holds copies of another repo's
   components.
2. **One map per repo, shared by everyone who uses it.** Two teams working in repo B edit the same map,
   through git, exactly like B's code.
3. **The system view is assembled, not authored.** No repo has to own the system level. The editor puts
   it together from each repo's map and the lines each repo already draws to the others.
4. **A workspace is a view, not a source of truth.** It says which repos to show together, where they
   are, and how the canvas is laid out. It holds no components, with one exception: planned components of
   a codebase whose repo doesn't exist yet (§6).
5. **Ports are the contract between repos and teams.** A repo that calls another links to its port; a
   change to that port shows up as a finding in the caller.
6. **Any git host.** Everything works with plain git URLs. GitHub-specific features come on top (§9).

## 3. Workspaces

A workspace is a folder the Codemap app creates, anywhere the user chooses, outside any repo.

```
~/Codemap/shop/
  workspace.yaml          # the repos in this workspace and per-machine settings
  layout.json             # positions on the system canvas, open containers
  planned/                # planned codebases not linked to a repo yet (§6)
    notifications/        # laid out like a repo: docs/arch/<component>/<component>.md
      docs/arch/
```

Fetched map files (§5) aren't kept in the workspace but in one cache for the machine,
`~/.codemap/cache/maps/`, shared by every workspace and by checks run inside a repo (CI included).

```yaml
codemap_workspace: 1
name: Shop
repos:
  - id: shop                               # local name in this workspace
    name: Shop monolith
    repo: git@github.com:acme/shop.git     # any git URL
    path: ~/code/shop                      # local checkout, absolute or relative to the workspace
    mine: true
  - id: billing
    name: Billing service
    repo: https://gitlab.com/acme/billing.git   # no path: map fetched read-only
    mine: false
  - id: notifications
    name: Notifications
    repo: not-yet                          # planned: its components live in planned/notifications/
```

- A repo is identified **by its normalized URL** (`normalizeRepoUrl`: SSH, HTTPS and scp forms are equal),
  not by its local `id`. Two maps may call the same repo different names; they still mean the same repo.
- A repo with only a `path` (no remote yet) is identified by its path.
- Workspaces are personal by default. The same repo can be in several workspaces: yours holds A, B and C;
  another team's holds B and D. Both show the same B, read from B's own map.
- The app records every workspace on the machine in `~/.codemap/workspaces.yaml`, so a session inside a
  repo can find the workspaces that repo belongs to without writing anything into the repo (§8).
- `codemap init` inside a repo still works as today, without a workspace: a single-repo map is the simple
  case and stays simple.

## 4. Repo maps in the system view

- **Each repo is a container** at L2 (D24). Opened in place (D25), it shows that repo's own components,
  read from its map. A repo's virtual containers (`container: true`) show inside it as today.
- **Lines between repos** belong to the repo that makes the call, like every line. The target is the other
  repo's component, written with the codebase ID that repo declares in its own `system.md`:

  ```yaml
  lines:
    - { to: billing:payments, via: ChargeCustomer, note: "Charges each order over HTTP" }
  ```

  `system.md`'s `codebases:` stays, as the list of repos *this* repo talks to (ID, name, URL). It no longer
  holds their components.
- **L2 lines** are the cross-repo lines rolled up, one per pair of repos, as for virtual containers.
- **Checks:** a line to another repo is checked against that repo's map when it's available (checked out
  or fetched), as §4.1 says. When that map can't be read (offline, CI without access), the check is a
  warning, never an error. Each repo's own checks still run only against its own code.
- **Used by:** a repo can't know every caller. Briefs and the inspector list the callers in the current
  view and say that the list is limited to it.

### 4.1 When the other side changes

A line to another repo hangs on **the port, not the component**: the port is the contract, and the other
repo is free to reorganise what's behind it. When the line is built, the calling repo records the port's
version and hash, beside its own ports, in its `ports.lock`:

```yaml
# repo A: .codemap/ports.lock
uses:
  billing:ChargeCustomer:
    version: 1.4.0
    hash: 3f9c…                      # of its operations and types
    component: payments
    operations: [...]                # a copy, so a later change can be listed even after it's gone
    types: {...}
```

A link drawn to a port that doesn't exist yet records `waiting: true`; when the port appears the line
says so ("arrived"), and **Accept** records it.

So the caller always knows what it was built against, even when it can't read the other map. On every load
and every check, Codemap compares the record with the other repo's port as shown (§5):

| The other repo… | The line in the caller |
|---|---|
| hasn't changed the port | an ordinary line |
| made a non-breaking change (minor version, §7.3 of SPEC) | an ordinary line with an *updated* mark; **Accept** (or `codemap approve billing:ChargeCustomer`) updates the record |
| made a breaking change (major version) | drawn as broken; a finding lists what changed between the recorded version and now (the §7.3 diff); **Plan the fix** adds a goal to the calling component to adapt |
| moved the port to another component | the line follows the port; the record's `component` is updated on **Accept** |
| removed the port | a dangling line: "billing no longer offers ChargeCustomer (remote · main, fetched 10:42)" |
| can't be read | the line is drawn from the record, marked *not checked* |

- **Warn by default, `strict: true` fails.** Findings about another repo's port (a breaking change, a
  removed port, an unreadable map) are warnings, because the calling team doesn't control when the other
  repo merges. With `strict: true` in `.codemap/config.yaml`, a breaking change or a removed port is an
  error, so the caller's CI fails until the line is fixed or the record accepted. An unreadable map stays
  a warning either way.
- **The version checked against is named** in every finding and on the line (`local · feat/x` or
  `remote · main`, §5), since a local checkout on a feature branch may show a change that was never merged.
  CI checks against the other repo's default branch.
- **The providing side.** When someone changes a port that callers in their view have recorded, the editor
  and `codemap check` warn: "breaking change to ChargeCustomer; shop's `orders` uses 1.4.0". That's the
  prompt to keep the change compatible (add, don't change) or to hand the callers a goal (§8).
- **Planned links.** A line to a port the other repo hasn't built yet (handed over as a goal) is recorded
  as waiting (`{ waiting: true }`) and drawn dashed. When the port appears, the line becomes ordinary and the
  record gets its version, or a finding says how the built port differs from what the line's goal asked
  for.

## 5. Which version is shown

- **A local checkout if there is one**, on whatever branch it is on.
- **Otherwise the remote's default branch**, fetching only the map files (`.codemap/` and the map root),
  with a sparse, shallow clone, cached read-only under `~/.codemap/cache/maps/` (with any CODEOWNERS file,
  for §9). Opening a workspace never waits on the network: it shows what was fetched last; **Refresh** in
  Settings → Repos, `codemap workspace fetch` or `codemap check --fetch` fetch again.
- The editor labels each container with what it shows: `local · feat/refunds` or `remote · main`, and
  when it was fetched.
- A full checkout is needed to **change** a repo's map or check it against its code; seeing it needs only
  its map files. A repo that is neither checked out nor reachable shows as a closed card with
  **Locate…** / **Clone…**.

## 6. Creating containers and components: the repo question

Creating a **container** first asks what it is:

- **A repo (codebase)**, then where it is:
  - **Local path**: editable now.
  - **Remote URL**: its map is fetched read-only; it can be cloned later.
  - **Both**: Codemap checks that the folder's git remotes include the URL.
  - **Not yet**: a new repo to come. The container is **planned**, drawn dashed, and its planned
    components live in the workspace under `planned/<id>/`, in the same file format as a repo's map.
- **An area inside a repo**: a virtual container (`container: true`), created in that repo's map. It never
  asks for a repo; it has its repo's.

The same question is asked when a **top-level component** is created outside any container.

- **Nested components inherit.** Anything created inside a container uses the container's repo and never
  asks. Moving a component into a container gives it that container's repo; moving it out to the top level
  keeps the one it had (as nested components already inherit `codebase` today).
- **If the linked repo has no map**, Codemap offers to set one up (writing into that repo, on a branch).
  For a repo that isn't yours (§8), the default is to leave it as a closed card.
- **At build time the repo is required.** Building a component or goal in a "not yet" container asks for
  the repo again, and work can't start until one is linked: an existing repo (path and/or URL) or a new
  one Codemap creates.
- **Linking moves the components.** When a planned container gets a repo, its planned components move from
  `planned/<id>/` into that repo's map in one go, on a branch, as one change.

## 7. Settings → Repos

Repo setup moves into the app's Settings, as the one place to manage a workspace's repos:

- the list of repos, each with its status: checked out, fetched only, path not found, no map yet, planned
- the version shown (§5) and when it was fetched; **Refresh**
- mine / others (§8)
- add, edit, remove; the existing `CodebaseDialog` becomes the edit form

The first run of the app is: name the workspace, choose its folder, then add repos (here, or from the
new-container dialog, which uses the same code). The sidebar's codebase list becomes navigation only, with
**Manage repos…** linking to Settings.

## 8. Changes across repos

- **One map, one PR, per repo.** When a change spans repos, Claude works in each local checkout on a branch,
  and in each repo **the map change and the code change go together**, so a repo's map can't disagree with
  its code.
- **Claude commits, pushes and opens PRs only when the user asks.** It then opens one PR per repo and links
  them to each other.
- **The change file** (§5.1.4) is written in each repo the change touches, with that repo's goals, and
  lists the related repos and PRs; the change is done when every repo's part is built.
- **Order:** the repo that provides a port goes first. A goal that calls a port another repo is adding says
  so, and its PR says which PR it waits for.
- **A repo that isn't checked out** can't be changed: Claude offers to clone it, or to hand the work over as
  a goal (below).
- **Repos that aren't yours.** For a repo marked `mine: false`, Claude asks each time whether to build the
  change as a PR or hand it over as a **goal in that repo's map** (a map-only PR, or an issue) for the
  owning team to build. The suggested answer is the goal.
- **Mine or others'** is asked once per repo, the first time it matters, and kept in `workspace.yaml`. It's
  per person, because it depends on who is asking. CODEOWNERS can give the first guess later (§9).
- **From inside a repo** (Claude Code), the workspace is found through `~/.codemap/workspaces.yaml`. If the
  repo is in several workspaces, Claude asks which one. With none, it works in that repo alone, as today.

## 9. Git hosts

- **Any git URL** works for linking, fetching maps, cloning and pushing branches.
- **GitHub extras** on top: open and link PRs, read CODEOWNERS to suggest mine / others', show PR status on
  a change. Other hosts can get the same later; until then those steps are left to the user.

## 10. Sharing a repo's map between teams

Nothing new is needed: the map is files in the repo, so concurrent edits are branches, PRs and merges.

- **One file per component** keeps conflicts small: two teams changing different components don't touch.
- **Generated content mustn't cause conflicts:** after a merge, `codemap render` regenerates the Mermaid
  (a merge driver can do it); `layout.json` merges per key, and either side is fine to keep.
- **Ownership** uses what the host has: CODEOWNERS on `docs/arch/<component>/` means a team reviews
  changes to its components.
- A team that only **calls** B never edits B's map; it links to B's ports from its own repo.

## 11. Migration from the hub

A map whose components in other codebases are labels (today's §5.1.2) keeps working. When the other repo
gets its own map, the editor offers, per codebase, to **move those components into it**: they're written
into that repo's map on a branch, and removed from this one, leaving only the lines to them. Lines from
this repo's components keep pointing at them, now as `billing:<component>`.

## 12. Out of scope

- A server, accounts or real-time co-editing: git is the collaboration layer.
- Checking another repo's code from this one (running its adapters): each repo checks its own code.
- A central registry of every repo's callers; "Used by" is limited to the view (§4). A CI step that
  collects every repo's outbound lines may come later.

## 13. Build steps

1. **Workspace model in core.** `workspace.yaml` and `~/.codemap/workspaces.yaml` (parse, validate,
   write); repos matched by normalized URL; assemble the system from each repo's map.
2. **Fetching maps.** Fetch only the map files from any git URL into the cache; local checkout first,
   default branch otherwise; record what was fetched and when.
3. **Editor opens a workspace.** First-run flow (name, folder); the system canvas shows a container per
   repo with its own map inside; version labels; closed cards with Locate… / Clone….
4. **Settings → Repos.** List, status, add / edit / remove, mine / others, Refresh; the sidebar's codebase
   list becomes navigation.
5. **The repo question.** New container: repo or area; path, URL, both or not yet; inheritance for nested
   components; offer to set up a map in a repo that has none.
6. **Planned codebases.** `planned/<id>/` in the workspace; the build-time repo requirement; linking moves
   the planned components into the repo as one change.
7. **Cross-repo lines.** `<codebase>:<component>` targets, roll-up to L2, "Used by" limited to the view;
   `uses:` records in `ports.lock`, compared with the other repo's ports on every load and check (§4.1):
   updated / broken / moved / removed / not checked, Accept and Plan the fix, warnings unless `strict: true`,
   and the providing side's warning.
8. **Changes across repos.** Change files per repo with related repos and PRs; branch per repo; PRs on
   request, linked; provider-first order; goal hand-off for others' repos, asked each time; workspace
   lookup from Claude Code.
9. **GitHub extras.** Open and link PRs, CODEOWNERS for mine / others', PR status on a change.
10. **Migration.** Move label components from a hub map into the repo's own map.
11. **Docs.** Replace SPEC §5.1.2, add D29, update ROADMAP, README and the plugin's skills.

### What was built

| Step | Where |
|---|---|
| 1, 2 | `workspace.ts`, `fetch.ts`, `home.ts` (`$CODEMAP_HOME`, default `~/.codemap`) |
| 3, 4 | editor: welcome flow, Settings → Repos, repo cards on the system canvas |
| 5, 6 | New container: repo or area; `planned/<id>/docs/arch` in the workspace; `linkPlannedRepo` (branch `codemap/<id>-map` when the tree is clean); `codemap brief` refuses a planned repo's components |
| 7 | `crossrepo.ts`, `system.ts`; check `cross-repo`; `codemap approve`, `codemap check --fetch` |
| 8 | `repos:` on a change (`codebase`, `pr`, `first`); `codemap change link / unlink / repos`; the plugin skill's rule 13 |
| 9 | `github.ts`: CODEOWNERS → `codemap workspace owners`, Settings → Suggest; PR state via `gh` |
| 10 | `migrate.ts`: `codemap move-to-repo <codebase>`, the codebase dialog's *Move them into its map…* |
| 11 | SPEC §5.1.2, D29, ROADMAP, README, plugin skill |

The CLI for workspaces is `codemap workspace list | status | create | add | remove | fetch | mine | owners |
link`, acting on `--workspace <dir>` or the workspace this repo is in.

## 14. Open questions

- **Sharing a workspace.** Personal by default; should a team be able to commit one (without `path` and
  `mine`, which are per machine) to a repo of its choice, as a starting point?
- **Cross-repo change file.** One file per repo with links (above), or one canonical file in the repo
  where the change started, with the others pointing to it?
- **Target syntax.** `billing:payments` uses this repo's ID for billing. Is that enough, or should a line
  carry the repo URL too, for maps read outside any workspace?
- **Creating a new repo** when a planned codebase is linked: on the git host (GitHub first), or locally
  only, with the user pushing it?
