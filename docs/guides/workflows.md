# Using Codemap from your own workflow

Codemap holds the architecture and keeps code inside it. Your workflow (an epic planner, Spec Kit, your
own skills, or Codemap's own `/codemap:build`) supplies the process around it: planning, slicing,
building, reviewing. This guide shows how to connect the two without changing your workflow's skills.

There are three parts:

1. **Workflow steps:** tell Codemap where your workflow's moments are, and what to do at each one.
2. **The plan's Architecture section:** put the architecture in your plan documents.
3. **The contract:** the commands any workflow can call. See [CONTRACT.md](../CONTRACT.md).

## Workflow steps

Every workflow does observable things in a Claude Code session: it starts a skill, writes a file, runs a
command, finishes. A step names one of those moments (`when`), what Claude is told then (`tell`) and
what Codemap checks then (`check`). Step names are yours; the words inside a step are Codemap's.

```yaml
# .codemap/config.yaml
workflow:
  <any-step-name>:
    when: { ... }      # the moment: skill | file | command | prompt | stop
    tell: ...          # what Claude is told: text, and/or briefs
    check: [ ... ]     # what Codemap verifies: changed | plan-architecture | task-components
    on_fail: warn      # block | warn (default warn)
```

### `when`: the moment

| `when` | Runs when | Hook |
|---|---|---|
| `{ skill: core:epic-planner }` | A skill or slash command starts: typed as `/core:epic-planner …`, or started by Claude | UserPromptSubmit, PostToolUse on Skill |
| `{ file: "specs/*/plan.md" }` | Claude writes or edits a matching file (a repo glob; start with `/` or `~/` for files outside the repo) | PostToolUse on Write/Edit |
| `{ command: "gh pr create" }` | A shell command is about to run (whole words, anywhere a command starts: `cd app && gh pr create` matches) | PreToolUse on Bash |
| `{ prompt: "\\bepic\\b" }` | A prompt matches a regex (case-insensitive) | UserPromptSubmit |
| `stop` (or `{ stop: true }`) | Claude is about to finish | Stop |

Each takes one value or a list: `skill: [speckit.plan, speckit-plan]`. A skill matches with or without
its plugin prefix (`epic-planner` and `core:epic-planner` match each other), and `*` matches anything.

### `tell`: what Claude hears

Text in your words, and briefs from the map:

| `brief` | Adds |
|---|---|
| `system` | The whole map: every component, what it's for, where its code lives, its connections |
| `named` | The brief of each component the prompt, the skill's arguments or the written file names (by ID, label or `component#goal`), and the component owning a written file |
| `change` | The design of each change named (`codemap brief --change <id>`), or the list of changes |

```yaml
tell: Put an Architecture section in the plan.            # text only
tell: { brief: named }                                    # briefs only
tell: { brief: [system, change], text: "Before slicing…" } # both
```

A step tells once per session for each skill or file (it tells again after `/clear` or a compaction).
Claude sees it as a message starting "Codemap, workflow step `<name>`".

### `check`: what Codemap verifies

| Check | Passes when | Works at |
|---|---|---|
| `changed` | The files changed in this branch (against HEAD) pass `codemap check` | file, command, stop |
| `plan-architecture` | The written file has an `Architecture` section. One made by `codemap brief --change <id> --format doc` must still match the change; one written by hand must name a real component | file |
| `task-components` | Each `- [ ]` task names its component (a `[orders]` tag, a `[orders#goal]` tag, the component's name, or a file path it covers; `[none]` for setup), and each `Components:` line lists real components | file |

`on_fail: block` stops the moment: a command is denied, a written file is handed back to Claude, a
stop is held once. `on_fail: warn` gives Claude the failure as context and lets it carry on.

Codemap's own guardrails run whatever the workflow says: a component's brief before the first edit in
it, writes outside every component stopped once, checks after each edit and before Claude stops.

### Presets

A preset is a ready-made set of steps:

```yaml
presets: [speckit]
workflow:
  implement: off          # drop a preset step
  tasks:                  # or replace it with your own
    when: { skill: speckit.tasks }
    tell: Tag each task with its component.
```

| Preset | Steps |
|---|---|
| `speckit` | `plan` (tell: system brief, how to fill plan.md's Architecture section), `plan-written` (check `specs/*/plan.md`), `tasks` (tell: tag tasks with components), `tasks-written` (check `specs/*/tasks.md`), `implement` (tell: briefs of the components named) |

### See what happens at each step

```
codemap workflow                                   # every step: when, what's told, what's checked
codemap workflow try --skill core:epic-planner     # exactly what Claude would be told there
codemap workflow try --file specs/refunds/plan.md  # ...and what the checks find now
codemap workflow try --command "gh pr create"
codemap workflow check task-components --file specs/refunds/tasks.md
```

`codemap workflow` exits 1 and lists any mistake in the config; a step with a mistake is skipped, never
half-run. When a repo has workflow steps, the plugin's general "this looks like planning" reminder is
switched off: your steps say where planning happens.

Steps only run Codemap's own checks. A step can't run commands of your own: the config is committed,
and the hooks run on every developer's machine.

## Example: an epic-planning route

```yaml
workflow:
  epic-planning:
    when: { skill: core:epic-planner }
    tell:
      brief: system
      text: >
        Before delivery planning, sort each component the epic touches into inside, reshaped or new.
        Draw new ones in the editor as a change named after the epic key, and put the output of
        `codemap brief --change <id> --format doc` in the plan's Architecture section.
  plan-saved:
    when: { file: ".claude/plans/**" }    # wherever your planner saves plans
    check: [plan-architecture]
  stories:
    when: { skill: core:epic-plan-to-stories }
    tell: Give each story a `Components:` line with the components it touches.
  story-build:
    when: { skill: core:story-implementer }
    tell:
      brief: named
      text: When a planned component or goal is done, run `codemap mark-built <ref>`.
  open-pr:
    when: { command: "gh pr create" }
    check: [changed]
    on_fail: block
```

## Example: Spec Kit

```yaml
presets: [speckit]
```

That's all. To see what it does: `codemap workflow`.

## The plan's Architecture section

A plan should point to the architecture and carry a snapshot of it:

```
codemap brief --change refunds --format doc
```

prints a section to paste into the plan (or Confluence, a PR, a ticket):

- a link to the live design (`docs/arch/changes/refunds.md`; on GitHub, a link to it on the default branch);
- the change's diagram;
- an impact table: each component the change touches is **New**, **Reshaped** (it has a goal in the
  change) or **Used, unchanged** (a new connection reaches it);
- a marker with the change's digest and the commit, so the `plan-architecture` check can tell when the
  design has moved on (`regenerate with …`). Once the change is built and closed, the section stays as
  a record.

`--level 3` makes it a `###` section; `--link <url>` sets the link.

## Closing the loop

`codemap mark-built <component>` (a planned component) or `codemap mark-built <component>#<goal>` (an
open goal) records that it's built: it refuses while a planned component owns no files or the work's
files have check errors, then updates the map and closes the change after its last goal. Any workflow
can call it at the end of a story; `/codemap:build` uses it too.

## In CI

The hooks only run inside Claude Code. In CI, check what the branch changed:

```yaml
# .github/workflows/codemap.yml
name: Codemap
on: pull_request
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }          # the base branch is needed to compare with
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: curl -fsSL https://github.com/sameera207/codemap/releases/latest/download/install.sh | sh
      - run: ~/.codemap/bin/codemap check --changed --base origin/${{ github.base_ref }}
```

`--base <ref>` adds every file the branch changed since it left `<ref>`; a ref that can't be found fails
the job instead of checking nothing. `codemap workflow check plan-architecture --file <plan>` checks a
plan the same way.
