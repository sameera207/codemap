# frozen_string_literal: true

require_relative "test_helper"

class CLITest < Minitest::Test
  include AdapterHelpers

  def test_describe
    code, out, = run_cli("describe")
    assert_equal 0, code
    assert_equal({ "contract" => 1, "language" => "ruby", "version" => Codemap::Adapter::Ruby::VERSION, "extensions" => %w[.rb .rake .ru], "commands" => %w[edges signatures] }, out)
  end

  def test_unknown_command
    code, _, err = run_cli("routes")
    assert_equal 2, code
    assert_match(/usage/, err)
  end

  def test_executable_runs_on_its_own
    out = IO.popen([File.expand_path("../exe/codemap-adapter-ruby", __dir__), "describe"], &:read)
    assert_equal "ruby", JSON.parse(out)["language"]
  end
end
