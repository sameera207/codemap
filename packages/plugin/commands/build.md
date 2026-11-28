---
description: Build a planned Portolan box from its goal
argument-hint: "<box id>"
allowed-tools: ["Bash", "Read", "Glob", "Grep", "Write", "Edit"]
---

Build the planned Portolan box `$ARGUMENTS`. Use `portolan` if it is on PATH, otherwise
`~/.portolan/bin/portolan`. Follow the rutter skill throughout.

1. **Read the brief.** Run `portolan brief $ARGUMENTS`: the goal, where the code goes, nested
   boxes, the ports it can use and the rules. Confirm the box is planned and has a goal; if not,
   stop and tell the user. Its file (named in the brief) may have more notes.
2. **Read the chart around it.** Run `portolan check` once and note any errors that are already
   there, so you can tell later which ones you caused. Then look at the code behind the boxes
   the goal and its planned connections mention (`portolan brief <other box>` for any of them; `portolan chart` for
   everything as JSON). Prefer calling an existing port over reaching into
   another box's internals.
3. **Propose a plan, then stop for approval.** Show the user:
   - **Files** to create, all inside the box's `covers` (if they can't fit, propose a `covers`
     change instead of writing outside it).
   - **Ports** the box will offer, if other boxes will call it: name, operations, types.
   - **Planned connections** already in the chart (listed in the brief with their notes): how
     you'll build each one, on both sides, and any port it needs. These are approved already;
     don't drop or reroute one without asking.
   - **Other rhumb lines** the box needs, each to a named port where the target has one, e.g.
     `{ to: payments, via: ChargeCustomer }`, and why the goal needs it.
   - **Changes in other boxes** the goal implies (e.g. "Orders calls Billing after payment"),
     each with the line it needs in *that* box's frontmatter.
   - Anything in the goal that's unclear or conflicts with the chart, as questions.
   Don't write code or touch the chart until the user approves. Apply their changes to the plan.
4. **Build it.** Write the code inside `covers`; add the approved ports (`<box>/ports/*.yaml`,
   listed under `ports:`) and lines (`lines:` in each box that depends on another). Keep each
   planned connection's `note`, and add `via:` once the port it uses exists. Add tests in
   the repo's usual style. Change only the chart entries that were approved.
5. **Check.** Run `portolan render`, then `portolan check`, plus the repo's build and tests.
   Fix every error your changes caused (compare with step 2) by changing the code, not by
   widening the chart. Errors that were already there aren't yours to fix here; mention them.
6. **Mark it built.** Only when your changes add no soundings errors and the box owns files,
   remove `status: planned` from its frontmatter (keep the `goal` as a record), run
   `portolan render` again, and report what was built, the chart changes made, and the
   soundings result.
