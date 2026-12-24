# @codemap/contract

The adapter contract: JSON schemas (`schemas/*.schema.json`, normative for adapters in any language),
plus TypeScript types and validators for `describe`, `edges` and `signatures`. Core validates
every adapter output against these.

An adapter usually wraps a tool its language already has (D30). Two things allow for what those tools can't do:

- `line` in `edges` is optional: leave it out (or 0) when the tool doesn't report one.
- `needsBuild: true` in `describe` means the adapter reads compiled code. Core leaves it out of checks made straight
  after an edit.

A conformance suite runnable from each adapter's CI is still to come.
