# frozen_string_literal: true

require "json"
require "set"

begin
  require "prism"
rescue LoadError
  abort "codemap-adapter-ruby needs the prism gem (1.0 or later): `gem install prism`"
end
if Gem::Version.new(Prism::VERSION) < Gem::Version.new("1.0")
  abort "codemap-adapter-ruby needs prism 1.0 or later (found #{Prism::VERSION}): `gem install prism`"
end

require_relative "ruby/version"
require_relative "ruby/inflector"
require_relative "ruby/files"
require_relative "ruby/names"
require_relative "ruby/constant_index"
require_relative "ruby/edges"
require_relative "ruby/signatures"
require_relative "ruby/cli"
