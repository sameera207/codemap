# The workflow contract

What any workflow can rely on when it uses Codemap: an epic planner, Spec Kit, CI, a script, or Codemap's
own `/codemap:build`. Codemap's own skills use only these commands. If one of them needs something
that isn't here, the contract is missing it, and so is every other workflow.

**Contract version: 1.** Within a version, commands and fields listed here keep their
meaning: new commands, options and JSON fields can be added, but none is removed or renamed. Anything
not listed here (the map's file format, text output other than what's marked stable, the editor's
pending files) can change between releases; read the map through these commands, not from the files.

## Read the architecture

| Command | Gives |
|---|---|
| `codemap brief` | The whole map as markdown: every component, what it's for, where its code lives, its connections |
| `codemap brief <component>` | One component: where its code goes, nested components, ports, what it may depend on, who uses it, rules |
| `codemap brief <component>#<goal>` | The same, with one open goal on top: what to build and the connections planned for it |
| `codemap brief --list --format json` | `[{ id, label, status?, goal?, goals?, change? }]` |
| `codemap brief --file <path> --format json` | `{ key, text }`: the component owning a file (`key` is its ID, `unmapped`, or `overlap:…`) |
| `codemap brief --change <id>` | A change's whole design as markdown, self-contained |
| `codemap brief --change <id> --format json` | The same as data: `{ id, title, file, source?, notes, body, mermaid, goals: [{ ref, kind, needs, neededBy, component, text, covers, files, fileCount, offers, dependsOn, usedBy, done }], rules }` |
| `codemap brief --change <id> --format doc` | A plan's Architecture section (see below) |
| `codemap change list --format json` | `[{ id, title, file, goals }]` |
| `codemap map` | Everything as JSON: the map, ownership, references, findings |

The markdown briefs are written for an agent to read. Their wording can improve between releases;
their content (the facts listed above) is part of the contract.

## Check it

| Command | Exit | Gives |
|---|---|---|
| `codemap check [--changed [--base <ref>]] [--files <f…>] --format json` | 0 clear, 1 errors, 2 couldn't run | `{ ok, findings: [{ check, severity, message, file?, line?, component?, target? }], scope }` |
| `codemap workflow check changed [--base <ref>] --format json` | 0 / 1 / 2 | `{ check, ok, problems }` |
| `codemap workflow check plan-architecture --file <plan> --format json` | 0 / 1 | `{ check, ok, problems }` |
| `codemap workflow check task-components --file <tasks> --format json` | 0 / 1 | `{ check, ok, problems }` |

`--base <ref>` also checks every file the branch changed since it left `<ref>` (CI). A ref that can't be
found exits 2.

## Record what was built

| Command | Exit | Does |
|---|---|---|
| `codemap mark-built <component> [--format json]` | 0 done, 1 refused | A planned component that owns files and passes checks is built: `status: planned` and `change:` go, the goal stays as a record |
| `codemap mark-built <component>#<goal> [--format json]` | 0 / 1 | The goal is removed; the lines planned for it stay as ordinary lines |

After the last goal of a change, the change is closed (its file removed) unless `--keep-change`. JSON:
`{ ref, kind, change?, changeDone, files, removed }`. `--force` marks it built despite check errors in its
files (for errors that were there before the work).

## Design a change

| Command | Does |
|---|---|
| `codemap change new <id> --title <t> [--body-file <f>] [--source <url>]` | Start a change; `source` links back to the epic, spec or plan |
| `codemap change set <id> [--title <t>] [--source <url>]` | Rename it, or set where it came from |
| `codemap open --change <id>` | Open the editor on it, for the engineer to draw |
| `codemap change done <id>` | Delete a change with no goals left (`mark-built` does this for you) |

## The Architecture section

`codemap brief --change <id> --format doc` prints:

~~~markdown
## Architecture

<!-- codemap:architecture change=<id> digest=<12 hex> commit=<short sha> -->
Codemap change `<id>`: <title>. Live design: [<file>](<link>). Snapshot at `<sha>`; regenerate with …

```mermaid
flowchart LR …
```

| Component | Impact | What changes | Code in |
|---|---|---|---|
| **Refunds** `refunds` | New | … | `src/refunds/**` |
| **Orders** `orders` | Reshaped | … (`orders#refund-on-cancel`) | `src/orders/**` |
| **Payments** `payments` | Used, unchanged | through ChargeCustomer: … | `src/payments/**` |

…
<!-- /codemap:architecture -->
~~~

The marker comments, the `change=` and `digest=` attributes, and the three impact values (`New`,
`Reshaped`, `Used, unchanged`) are stable. The digest changes when the change's goals, their covers or
its connections change; notes, design text and layout don't count.

## Workflow steps

`workflow:` and `presets:` in `.codemap/config.yaml` (see [the guide](guides/workflows.md)). The keys
inside a step are stable: `when` (`skill`, `file`, `command`, `prompt`, `stop`), `tell` (`text`,
`brief`: `system`, `named`, `change`), `check` (`changed`, `plan-architecture`, `task-components`) and
`on_fail` (`block`, `warn`). New values can be added; none is removed within a version. A preset's
steps can change between releases; copy them into `workflow:` to pin them.
