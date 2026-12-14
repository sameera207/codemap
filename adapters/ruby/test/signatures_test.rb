# frozen_string_literal: true

require_relative "test_helper"

class SignaturesTest < Minitest::Test
  include AdapterHelpers

  CHARGE = "app/services/billing/charge.rb"

  def signatures(file, symbol) = run_cli("signatures", "--root", FIXTURE, "--file", file, "--symbol", symbol)[1]

  def test_class_surface_is_its_public_methods_with_initialize_as_new
    names = signatures(CHARGE, "Billing::Charge").map { |s| s["name"] }
    assert_equal %w[for new call], names
  end

  def test_parameter_kinds_and_arity
    call = signatures(CHARGE, "Billing::Charge#call").first
    assert_equal 1, call["arity"]
    assert_equal [%w[amount req], %w[currency opt], %w[rest rest], %w[idempotency_key keyreq], %w[retries key], %w[opts keyrest], %w[block block]],
                 call["params"].map { |p| [p["name"], p["kind"]] }
  end

  def test_singleton_and_instance_methods_are_told_apart
    assert_equal [{ "name" => "for", "params" => [{ "name" => "order", "kind" => "req" }], "arity" => 1 }], signatures(CHARGE, "Billing::Charge.for")
    assert_empty signatures(CHARGE, "Billing::Charge#for")
  end

  def test_private_methods_are_not_part_of_the_surface_but_can_be_named
    assert_equal 1, signatures(CHARGE, "Billing::Charge#hidden").size
    refute_includes signatures(CHARGE, "Billing::Charge").map { |s| s["name"] }, "secret"
  end

  def test_module_function_methods_are_public_singletons
    assert_equal [%w[format 1]], signatures("lib/money_format.rb", "MoneyFormat").map { |s| [s["name"], s["arity"].to_s] }
    assert_equal 1, signatures("lib/money_format.rb", "MoneyFormat.format").size
  end

  def test_usage_error_without_file_or_symbol
    code, = run_cli("signatures", "--root", FIXTURE)
    assert_equal 2, code
  end
end
