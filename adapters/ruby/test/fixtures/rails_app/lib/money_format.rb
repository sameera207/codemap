module MoneyFormat
  module_function

  def format(cents, symbol: "$")
    "#{symbol}#{cents / 100.0}"
  end
end
