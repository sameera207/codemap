# frozen_string_literal: true

$LOAD_PATH.unshift File.expand_path("../lib", __dir__)
require "codemap/adapter/ruby"
require "minitest/autorun"
require "stringio"

FIXTURE = File.expand_path("fixtures/rails_app", __dir__)

module AdapterHelpers
  def run_cli(*argv)
    out = StringIO.new
    err = StringIO.new
    code = Codemap::Adapter::Ruby::CLI.run(argv, out: out, err: err)
    [code, out.string.empty? ? nil : JSON.parse(out.string), err.string]
  end

  def edges
    @edges ||= run_cli("edges", "--root", FIXTURE)[1].map { |e| [e["from"], e["to"] || "package:#{e["package"]}", e["kind"], e["line"]] }
  end

  def edges_from(file) = edges.select { |e| e[0] == file }.map { |e| e[1..] }
end
