# frozen_string_literal: true

module Codemap
  module Adapter
    module Ruby
      # Constant names as written in source, and the lexical scope (Module.nesting) they're written in.
      module Names
        module_function

        # `Foo` → "Foo", `Foo::Bar` → "Foo::Bar", `::Foo` → "::Foo"; nil when part of it isn't a constant
        # (`foo::Bar`, `self::Bar`).
        def path(node)
          case node
          when Prism::ConstantReadNode then node.name.to_s
          when Prism::ConstantPathNode, Prism::ConstantPathTargetNode
            return "::#{node.name}" if node.parent.nil?

            parent = path(node.parent)
            parent && "#{parent}::#{node.name}"
          end
        end

        # The full name a `class`/`module`/constant written as `name` defines inside `nesting`.
        def qualify(name, nesting)
          return name.delete_prefix("::") if name.start_with?("::")

          nesting.empty? ? name : "#{nesting.last}::#{name}"
        end
      end

      # A Prism visitor that keeps Module.nesting: the full name of each enclosing class/module,
      # innermost last. `class A::B` opens one scope ("A::B"), as in Ruby; `module A; class B` opens two.
      class ScopedVisitor < Prism::Visitor
        def initialize
          super
          @nesting = []
        end

        def visit_class_node(node)
          node.constant_path.accept(self) unless node.constant_path.is_a?(Prism::ConstantReadNode)
          node.superclass&.accept(self)
          in_scope(node) { node.body&.accept(self) }
        end

        def visit_module_node(node)
          node.constant_path.accept(self) unless node.constant_path.is_a?(Prism::ConstantReadNode)
          in_scope(node) { node.body&.accept(self) }
        end

        private

        def in_scope(node)
          written = Names.path(node.constant_path)
          return yield unless written

          name = Names.qualify(written, @nesting)
          defined(name, node)
          @nesting.push(name)
          yield
        ensure
          @nesting.pop if written
        end

        # Hook: a class or module named `name` is (re)opened at `node`.
        def defined(name, node); end
      end
    end
  end
end
