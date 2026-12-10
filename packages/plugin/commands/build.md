---
description: Build a planned Codemap component, an open goal (<component>#<goal>), or several together as one slice
argument-hint: "<component id> | <component id>#<goal> [more…]"
allowed-tools: ["Bash", "Read", "Glob", "Grep", "Write", "Edit"]
---

Build `$ARGUMENTS`: a planned Codemap component; or, written `<component>#<goal>`, one open goal of a
component (an agreed change not built yet). Use `codemap` if it is on PATH, otherwise
`~/.codemap/bin/codemap`. Follow the architecture skill throughout.

Codemap records the architecture; it doesn't decide how work is sliced or in what order. That's the
user's planner (an epic planner, a spec tool, or the user). Build exactly what was named:

**Several at once** (`$ARGUMENTS` names more than one): they're one slice the planner chose. Build them
together with the steps below: read each brief, propose one plan covering all of them, and mark each
built as its own step 6 says. Don't add goals that weren't named, even ones they need.

**A change ID** (`codemap change list` shows them), not a component: don't build the change or pick an
order. Run `codemap brief --change $ARGUMENTS`, show the user its goals with what each needs, and ask
which to build now (or point them to their planner). Then build the goals they name.

**A goal whose needs aren't built** (its brief, or the change's brief, lists "Needs: …" that are still in
the map): say so in step 3. The user decides whether to build it anyway (e.g. behind a stub) or build
what it needs first; don't build those on your own.

**For a goal** (`<component>#<goal>`), follow the same steps with these differences:
- Step 1: `codemap brief <component>#<goal>` gives the brief with that goal on top. If the goal doesn't
  exist, stop and tell the user (the error lists the open goals). The component may already be built.
- Steps 3–5: build only that goal. The connections the brief lists as planned for it are approved: build
  each one as its note says. Other open goals in the brief are for later.
- Step 6: instead of removing `status: planned`, delete the goal's entry from `goals:` in the component's
  frontmatter (remove the `goals:` key if it was the last one), and remove `goal: <id>` from the lines
  planned for it, so they stay as ordinary lines. Do this once your changes add no check errors.
  Then run `codemap render` and report what was built.
- If the goal is part of a change (`change:` on it) and it was the change's last goal, run
  `codemap change done <change>` too.

**For a planned component that's part of a change** (`change:` in its frontmatter): in step 6 remove
`change:` along with `status: planned`, and if it was the change's last goal, run `codemap change done <change>`.

1. **Read the brief.** Run `codemap brief $ARGUMENTS`: the goal, where the code goes, nested
   components, the ports it can use and the rules. Confirm the component is planned and has a goal; if not,
   stop and tell the user. Its file (named in the brief) may have more notes.
2. **Read the map around it.** Run `codemap check` once and note any errors that are already
   there, so you can tell later which ones you caused. Then look at the code behind the components
   the goal and its planned connections mention (`codemap brief <other component>` for any of them; `codemap map` for
   everything as JSON). Prefer calling an existing port over reaching into
   another component's internals.
3. **Propose a plan, then stop for approval.** Show the user:
   - **Files** to create, all inside the component's `covers` (if they can't fit, propose a `covers`
     change instead of writing outside it).
   - **Ports** the component will offer, if other components will call it: name, operations, types.
   - **Planned connections** already in the map (listed in the brief with their notes): how
     you'll build each one, on both sides, and any port it needs. These are approved already;
     don't drop or reroute one without asking.
   - **Other lines** the component needs, each to a named port where the target has one, e.g.
     `{ to: payments, via: ChargeCustomer }`, and why the goal needs it.
   - **Changes in other components** the goal implies (e.g. "Orders calls Billing after payment"),
     each with the line it needs in *that* component's frontmatter.
   - Anything in the goal that's unclear or conflicts with the map, as questions.
   Don't write code or touch the map until the user approves. Apply their changes to the plan.
4. **Build it.** Write the code inside `covers`; add the approved ports (`<component>/ports/*.yaml`,
   listed under `ports:`) and lines (`lines:` in each component that depends on another). Keep each
   planned connection's `note`, and add `via:` once the port it uses exists. Add tests in
   the repo's usual style. Change only the map entries that were approved.
5. **Check.** Run `codemap render`, then `codemap check`, plus the repo's build and tests.
   Fix every error your changes caused (compare with step 2) by changing the code, not by
   widening the map. Errors that were already there aren't yours to fix here; mention them.
6. **Mark it built.** Only when your changes add no check errors and the component owns files,
   remove `status: planned` from its frontmatter (keep the `goal` as a record), run
   `codemap render` again, and report what was built, the map changes made, and the
   check result.
