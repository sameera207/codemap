require "money_format"
require "csv"

task :report do
  puts MoneyFormat.format(Order.sum(:total))
end
