# frozen_string_literal: true

require_relative "lib/codemap/adapter/ruby/version"

Gem::Specification.new do |spec|
  spec.name = "codemap-adapter-ruby"
  spec.version = Codemap::Adapter::Ruby::VERSION
  spec.summary = "Codemap adapter for Ruby and Rails: references and signatures, via Prism"
  spec.description = "Reports constant references (Zeitwerk naming), requires and Rails associations, " \
                     "and method signatures, in the @codemap/contract JSON protocol."
  spec.authors = ["Sameera Gayan"]
  spec.homepage = "https://github.com/sameera207/codemap"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.0"

  spec.files = Dir["lib/**/*.rb", "exe/*", "README.md"]
  spec.bindir = "exe"
  spec.executables = ["codemap-adapter-ruby"]
  spec.require_paths = ["lib"]

  spec.add_dependency "prism", ">= 1.0"
end
