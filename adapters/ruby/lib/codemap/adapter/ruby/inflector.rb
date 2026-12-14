# frozen_string_literal: true

module Codemap
  module Adapter
    module Ruby
      # Just enough of ActiveSupport's inflector for Zeitwerk file names and Rails association names.
      module Inflector
        IRREGULAR = { "people" => "person", "men" => "man", "women" => "woman", "children" => "child", "mice" => "mouse" }.freeze
        UNCOUNTABLE = %w[equipment information rice money species series fish sheep news data].freeze

        module_function

        # "line_items" → "LineItems", "admin/users" → "Admin::Users"
        def camelize(path)
          path.split("/").map { |seg| seg.split("_").map { |w| w[0] ? w[0].upcase + w[1..] : w }.join }.join("::")
        end

        # "Admin::LineItem" → "admin/line_item", "HTMLParser" → "html_parser"
        def underscore(name)
          name.gsub("::", "/")
              .gsub(/([A-Z\d]+)([A-Z][a-z])/, '\1_\2')
              .gsub(/([a-z\d])([A-Z])/, '\1_\2')
              .downcase
        end

        def singularize(word)
          return word if UNCOUNTABLE.include?(word)
          return IRREGULAR[word] if IRREGULAR.key?(word)

          case word
          when /(.*)ies\z/ then "#{Regexp.last_match(1)}y"
          when /(.*)(ss|x|ch|sh|zz)es\z/ then "#{Regexp.last_match(1)}#{Regexp.last_match(2)}"
          when /(.*)(ss)\z/ then word
          when /(.*)s\z/ then Regexp.last_match(1)
          else word
          end
        end
      end
    end
  end
end
