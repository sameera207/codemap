# frozen_string_literal: true

require_relative "test_helper"

class EdgesTest < Minitest::Test
  include AdapterHelpers

  def test_superclasses_includes_and_associations_resolve_to_model_files
    assert_equal [
      ["app/models/application_record.rb", "constant", 1],
      ["app/models/concerns/auditable.rb", "constant", 2],
      ["app/models/line_item.rb", "constant", 4],
      ["app/models/tag.rb", "constant", 5],
      ["app/models/billing/account.rb", "constant", 6],
    ], edges_from("app/models/order.rb")
  end

  def test_constants_resolve_through_enclosing_namespaces
    assert_includes edges_from("app/services/billing/charge.rb"), ["app/services/billing/gateway.rb", "constant", 9]
    assert_includes edges_from("app/services/billing/charge.rb"), ["app/models/billing/account.rb", "constant", 15]
  end

  def test_qualified_and_top_level_constant_paths
    from_controller = edges_from("app/controllers/orders_controller.rb")
    assert_includes from_controller, ["app/services/billing/charge.rb", "constant", 4]
    assert_includes from_controller, ["app/services/billing/charge.rb", "constant", 5]
    assert_includes from_controller, ["app/models/order.rb", "constant", 3]
  end

  def test_references_to_ruby_and_gem_constants_and_self_are_left_out
    refute(edges.any? { |e| e[1].include?("active") || e[1] == e[0] })
    assert_empty edges_from("app/models/concerns/auditable.rb")
  end

  def test_polymorphic_associations_are_skipped
    refute(edges_from("app/models/order.rb").any? { |e| e[2] == 7 })
  end

  def test_requires_go_to_repo_files_or_packages
    assert_equal [
      ["lib/money_format.rb", "require", 1],
      ["package:csv", "package", 2],
      ["lib/money_format.rb", "constant", 5],
      ["app/models/order.rb", "constant", 5],
    ], edges_from("lib/tasks/report.rake")
  end

  def test_require_relative_and_unresolved_ones_go_to_stderr
    assert_equal [["lib/money_format.rb", "require", 1]], edges_from("config/initializers/setup.rb")
    _, _, err = run_cli("edges", "--root", FIXTURE)
    assert_includes err, "unresolved: config/initializers/setup.rb:2 require_relative missing"
  end

  def test_files_limits_which_files_edges_come_from
    _, out, = run_cli("edges", "--root", FIXTURE, "--files", "app/models/line_item.rb", "Gemfile.lock")
    assert_equal ["app/models/line_item.rb"], out.map { |e| e["from"] }.uniq
  end
end
