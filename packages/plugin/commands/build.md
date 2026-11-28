---
description: Build a planned Codemap component from its goal
argument-hint: "<component id>"
allowed-tools: ["Bash", "Read", "Glob", "Grep", "Write", "Edit"]
---

Build the planned Codemap component `$ARGUMENTS`. Use `codemap` if it is on PATH, otherwise
`~/.codemap/bin/codemap`. Follow the architecture skill throughout.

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
