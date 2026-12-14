# codemap-adapter-ruby

Codemap adapter for Ruby and Rails, built on [Prism](https://github.com/ruby/prism). It speaks the
`@codemap/contract` JSON protocol, like the Node adapter.

```sh
codemap-adapter-ruby describe
codemap-adapter-ruby edges --root <dir> [--files <f...>]
codemap-adapter-ruby signatures --root <dir> --file <f> --symbol <name>
```

Needs Ruby 3.0+ with prism 1.0+. Ruby 3.3 ships prism 0.19, so run `gem install prism`
if the adapter says so.

## Install

Pin it in the repo's `.codemap/config.yaml` (`codemap init` does this when it finds a `Gemfile`):

```yaml
adapters:
  - ruby@^0.1
```

Codemap finds the adapter in this order:

1. **Installed with Codemap:** the release installer and `pnpm install:local` put it in
   `~/.codemap/adapters/ruby@<version>/`. Nothing else to install.
2. **As a gem:** `gem install codemap-adapter-ruby` puts `codemap-adapter-ruby` on your PATH.
3. **Through Bundler:** add it to the project's Gemfile and point the config at `bundle exec`:

   ```ruby
   group :development do
     gem "codemap-adapter-ruby", require: false
   end
   ```

   ```yaml
   adapters:
     - { name: ruby, command: "bundle exec codemap-adapter-ruby" }
   ```

## What it reports

`edges`:

- **Constant references** (`kind: constant`), including superclasses and `include`/`extend`. Each is
  resolved the way Ruby does, through the enclosing `module`/`class` scopes, against every class,
  module and constant the repo defines. Zeitwerk file naming under the autoload roots (`app/*`,
  `app/*/concerns`, `lib`, also inside engines) is the fallback. Constants from Ruby itself and gems
  are left out.
- **Rails associations** (`has_many`, `has_one`, `belongs_to`, `has_and_belongs_to_many`) become a
  `constant` edge to the model, honouring `class_name:`. Polymorphic ones are skipped.
- **`require_relative`**, and **`require`/`load`** of a repo file (under the repo root or a `lib/`), are
  `kind: require`. Any other `require` is a `kind: package` edge named by its first path segment.
  A `require_relative` that doesn't resolve is printed to stderr as `unresolved:`.

`signatures --symbol`:

- `Payments::Charge`: the public methods of a class or module, instance and singleton. `initialize` is
  reported as `new`. `private`, `protected`, `private_class_method`, `module_function` and
  `class << self` are understood.
- `Payments::Charge#call` / `Payments::Charge.call`: one instance / singleton method, public or not.
- `call`: a method defined outside any class or module.

Parameter kinds are Ruby's own (`req`, `opt`, `rest`, `keyreq`, `key`, `keyrest`, `block`). `arity`
counts the required positional parameters.

**Not yet:** `constantize`/`send` and other dynamic references, `routes`/`tables`, and a precise
mode through Packwerk.

## Develop

```sh
ruby -Ilib -Itest -e 'Dir["test/**/*_test.rb"].each { |f| require File.expand_path(f) }'
pnpm --filter @codemap/adapter-ruby test   # the same, plus the contract check against @codemap/contract
gem build codemap-adapter-ruby.gemspec
```
