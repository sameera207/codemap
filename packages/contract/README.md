# @codemap/contract

The adapter contract: JSON schemas (`schemas/*.schema.json`, normative for adapters in any language),
plus TypeScript types and validators for `describe`, `edges` and `signatures`. Core validates
every adapter output against these.

An adapter usually wraps a tool its language already has (D30). Two things allow for what those tools can't do:

- `line` in `edges` is optional: leave it out (or 0) when the tool doesn't report one.
- `needsBuild: true` in `describe` means the adapter reads compiled code. Core leaves it out of checks made straight
  after an edit.

## Conformance suite

`codemap-conformance` runs an adapter the way core does, on a small sample project in its language:

```sh
npx codemap-conformance test/expected.json -- ./bin/codemap-adapter-python
npx codemap-conformance test/expected.json --update -- ./bin/codemap-adapter-python   # record the output, then review the diff
```

`expected.json` names the sample project and everything the adapter should find in it:

```json
{
  "root": "fixtures/shop",
  "edges": [{ "from": "shop/orders.py", "to": "shop/billing.py", "kind": "import", "line": 2 }],
  "signatures": [{ "file": "shop/billing.py", "symbol": "charge", "signatures": [{ "name": "charge", "arity": 1, "params": [{ "name": "amount", "kind": "req" }] }] }]
}
```

It fails when the edges or signatures aren't exactly those, so a new version of the tool an adapter wraps can't
change its output unnoticed. An expected edge without a `line` matches any line. It also checks what core relies on
for any project: only JSON on stdout, paths relative to `--root` that exist, `extensions` that cover every `from`, the
same output on every run, `--files` giving exactly those files' edges, and no crash on a deleted file.

It exits 0 when the adapter conforms, 1 when it doesn't, and 2 when it couldn't run. From TypeScript,
use `runConformance` in `@codemap/contract/conformance`.
