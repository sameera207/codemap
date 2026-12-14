# frozen_string_literal: true

module Codemap
  module Adapter
    module Ruby
      # References from Ruby files to other repo files (and gems), as @codemap/contract edges.
      #
      # - `require_relative` and `require`/`load` of a repo file: kind `require`
      # - `require` of anything else: kind `package`, named by its first path segment
      # - constant references, including superclasses and `include`/`extend`: kind `constant`,
      #   resolved through the enclosing scopes against the constants the repo defines (Zeitwerk naming
      #   as a fallback); Ruby's and gems' constants are left out
      # - Rails associations (`has_many`, `belongs_to`, `has_one`, `has_and_belongs_to_many`): kind
      #   `constant` to the associated model, honouring `class_name:`
      module Edges
        ASSOCIATIONS = %i[has_many has_one belongs_to has_and_belongs_to_many].freeze
        PLURAL = %i[has_many has_and_belongs_to_many].freeze

        # Finds the references in one file.
        class Finder < ScopedVisitor
          attr_reader :edges, :unresolved

          def initialize(file, index, load_roots)
            super()
            @file = file
            @index = index
            @load_roots = load_roots
            @edges = []
            @unresolved = []
          end

          def visit_constant_read_node(node)
            constant(node.name.to_s, node)
          end

          def visit_constant_path_node(node)
            written = Names.path(node)
            # `foo::Bar`: only the receiver can be followed.
            return super unless written

            constant(written, node)
          end

          def visit_call_node(node)
            if node.receiver.nil?
              case node.name
              when :require_relative then require_relative(node)
              when :require, :load then require_path(node)
              when *ASSOCIATIONS then association(node)
              end
            end
            super
          end

          private

          def line(node) = node.location.start_line

          def edge(to, kind, node)
            return if to == @file

            @edges << { from: @file, to: to, kind: kind, line: line(node) }
          end

          def constant(written, node)
            hit = @index.resolve(written, @nesting)
            edge(hit[1], "constant", node) if hit
          end

          def string_arg(node)
            arg = node.arguments&.arguments&.first
            arg.is_a?(Prism::StringNode) ? arg.unescaped : nil
          end

          def require_relative(node)
            path = string_arg(node)
            return unless path

            target = File.expand_path(path, "/#{File.dirname(@file)}").delete_prefix("/")
            target += ".rb" unless target.end_with?(".rb")
            if @index.files.include?(target)
              edge(target, "require", node)
            else
              @unresolved << "#{@file}:#{line(node)} require_relative #{path}"
            end
          end

          def require_path(node)
            path = string_arg(node)
            return unless path

            rel = path.end_with?(".rb") ? path : "#{path}.rb"
            target = [rel, *@load_roots.map { |r| "#{r}/#{rel}" }].find { |f| @index.files.include?(f) }
            if target
              edge(target, "require", node)
            elsif node.name == :require
              @edges << { from: @file, package: path.split("/").first, kind: "package", line: line(node) }
            end
          end

          def association(node)
            args = node.arguments&.arguments || []
            name = args.first.is_a?(Prism::SymbolNode) ? args.first.unescaped : nil
            return unless name

            options = args.grep(Prism::KeywordHashNode).flat_map(&:elements).grep(Prism::AssocNode).to_h do |a|
              [a.key.is_a?(Prism::SymbolNode) ? a.key.unescaped : nil, a.value]
            end
            return if options["polymorphic"].is_a?(Prism::TrueNode)

            class_name = options["class_name"]
            model = if class_name.is_a?(Prism::StringNode)
                      class_name.unescaped
                    elsif class_name
                      return # computed at runtime
                    else
                      Inflector.camelize(PLURAL.include?(node.name) ? Inflector.singularize(name) : name)
                    end
            constant(model, node)
          end
        end

        module_function

        # Edges from `files` (repo-relative), resolved against every file in `repo_files`.
        # Returns [edges, unresolved].
        def extract(root, files, repo_files, index: ConstantIndex.new(root, repo_files))
          load_roots = index.roots.select { |r| r == "lib" || r.end_with?("/lib") }
          edges = []
          unresolved = []
          files.each do |f|
            next unless Files.source?(f)

            path = File.join(root, f)
            next unless File.file?(path)

            finder = Finder.new(f, index, load_roots)
            Prism.parse_file(path).value.accept(finder)
            edges.concat(finder.edges.uniq)
            unresolved.concat(finder.unresolved)
          end
          [edges, unresolved]
        end
      end
    end
  end
end
