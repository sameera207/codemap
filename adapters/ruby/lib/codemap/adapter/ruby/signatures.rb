# frozen_string_literal: true

module Codemap
  module Adapter
    module Ruby
      # The callable surface of a symbol in one file, as @codemap/contract signatures. `symbol` is:
      #
      # - `Payments::Charge`: the class or module's public methods, instance and singleton
      #   (`initialize` is reported as `new`, how callers reach it)
      # - `Payments::Charge#call` / `Payments::Charge.call`: one instance / singleton method
      # - `call`: a method defined outside any class or module
      #
      # Parameter kinds are Ruby's own (Method#parameters); `arity` counts required positional ones.
      module Signatures
        Method = Struct.new(:owner, :name, :singleton, :visibility, :node)

        # Collects every `def` with its owner, whether it's a singleton method, and its visibility.
        class Collector < ScopedVisitor
          attr_reader :methods

          def initialize
            super
            @methods = []
            # Per open scope: [default visibility, module_function on?]
            @modes = [[:public, false]]
            @singleton = 0
          end

          def visit_class_node(node) = scoped { super }
          def visit_module_node(node) = scoped { super }

          def visit_singleton_class_node(node)
            return super unless node.expression.is_a?(Prism::SelfNode)

            @singleton += 1
            scoped { node.body&.accept(self) }
          ensure
            @singleton -= 1 if node.expression.is_a?(Prism::SelfNode)
          end

          def visit_def_node(node)
            singleton = node.receiver.is_a?(Prism::SelfNode) || @singleton.positive?
            visibility, module_function = @modes.last
            if module_function && !singleton
              add(node, singleton: true, visibility: :public)
              add(node, singleton: false, visibility: :private)
            else
              add(node, singleton: singleton, visibility: singleton ? :public : visibility)
            end
            # Methods defined inside a method aren't part of the surface.
          end

          def visit_call_node(node)
            return super unless node.receiver.nil?

            case node.name
            when :private, :protected, :public then visibility(node, node.name)
            when :module_function then visibility(node, :module_function)
            when :private_class_method then mark(node, singleton: true, visibility: :private)
            else super
            end
          end

          private

          def scoped
            @modes.push([:public, false])
            yield
          ensure
            @modes.pop
          end

          def owner = @nesting.last

          def add(node, singleton:, visibility:)
            @methods << Method.new(owner, node.name.to_s, singleton, visibility, node)
          end

          # `private` alone changes what follows; `private def x` / `private :x, :y` change those methods.
          def visibility(node, mode)
            args = node.arguments&.arguments
            if args.nil? || args.empty?
              @modes[-1] = mode == :module_function ? [:public, true] : [mode, @modes.last[1]]
              return
            end

            args.each do |arg|
              if arg.is_a?(Prism::DefNode)
                before = @methods.size
                arg.accept(self)
                @methods[before..].each { |m| m.visibility = mode } unless mode == :module_function
              elsif (name = symbol_name(arg))
                if mode == :module_function
                  @methods.select { |m| m.owner == owner && m.name == name && !m.singleton }.each do |m|
                    m.visibility = :private
                    @methods << Method.new(owner, name, true, :public, m.node)
                  end
                else
                  @methods.select { |m| m.owner == owner && m.name == name && !m.singleton }.each { |m| m.visibility = mode }
                end
              end
            end
          end

          def mark(node, singleton:, visibility:)
            (node.arguments&.arguments || []).each do |arg|
              name = symbol_name(arg)
              @methods.select { |m| m.owner == owner && m.name == name && m.singleton == singleton }.each { |m| m.visibility = visibility }
            end
          end

          def symbol_name(arg)
            case arg
            when Prism::SymbolNode, Prism::StringNode then arg.unescaped
            end
          end
        end

        module_function

        def extract(root, file, symbol)
          collector = Collector.new
          Prism.parse_file(File.join(root, file)).value.accept(collector)
          methods = collector.methods
          owner, sep, name = symbol.rpartition(/[#.]/)
          owner = owner.delete_prefix("::")

          chosen =
            if !sep.empty?
              methods.select { |m| m.owner == owner && m.name == name && m.singleton == (sep == ".") }
            elsif methods.any? { |m| m.owner == symbol.delete_prefix("::") }
              surface(methods.select { |m| m.owner == symbol.delete_prefix("::") })
            else
              methods.select { |m| m.owner.nil? && m.name == symbol }
            end
          chosen.map { |m| signature(m) }
        end

        def surface(methods)
          methods.filter_map do |m|
            if m.name == "initialize" && !m.singleton
              m.dup.tap { |n| n.name = "new" }
            elsif m.visibility == :public
              m
            end
          end
        end

        def signature(method)
          params = params(method.node.parameters)
          { name: method.name, params: params, arity: params.count { |p| p[:kind] == "req" } }
        end

        def params(node)
          return [] unless node
          # `def f(...)`
          return [{ name: "...", kind: "rest" }] if node.keyword_rest.is_a?(Prism::ForwardingParameterNode) && node.requireds.empty? && node.optionals.empty?

          out = []
          node.requireds.each { |p| out << { name: param_name(p), kind: "req" } }
          node.optionals.each { |p| out << { name: p.name.to_s, kind: "opt" } }
          out << { name: node.rest.name&.to_s || "*", kind: "rest" } if node.rest.is_a?(Prism::RestParameterNode)
          node.posts.each { |p| out << { name: param_name(p), kind: "req" } }
          node.keywords.each do |p|
            out << { name: p.name.to_s, kind: p.is_a?(Prism::RequiredKeywordParameterNode) ? "keyreq" : "key" }
          end
          case node.keyword_rest
          when Prism::KeywordRestParameterNode then out << { name: node.keyword_rest.name&.to_s || "**", kind: "keyrest" }
          when Prism::ForwardingParameterNode then out << { name: "...", kind: "rest" }
          end
          out << { name: node.block.name&.to_s || "&", kind: "block" } if node.block
          out
        end

        # `def f((a, b))` destructures one positional argument.
        def param_name(param)
          param.respond_to?(:name) && param.name ? param.name.to_s : param.slice
        end
      end
    end
  end
end
