# frozen_string_literal: true

module Codemap
  module Adapter
    module Ruby
      # Every class, module and constant the repo defines, and the file it lives in, so a reference
      # can be resolved to a file the way Ruby (and Zeitwerk, in Rails) would find it.
      class ConstantIndex
        # Rails autoload roots: app/<dir> (and app/<dir>/concerns), lib; engines and components nested
        # anywhere in the repo too.
        APP_ROOT = %r{\A((?:[^/]+/)*?)app/([^/]+)/}
        LIB_ROOT = %r{\A((?:[^/]+/)*?)lib/}

        # Records the definitions in one file.
        class Collector < ScopedVisitor
          def initialize(file, defs)
            super()
            @file = file
            @defs = defs
          end

          def visit_constant_write_node(node)
            add(Names.qualify(node.name.to_s, @nesting))
            super
          end

          def visit_constant_path_write_node(node)
            written = Names.path(node.target)
            add(Names.qualify(written, @nesting)) if written
            super
          end

          private

          def defined(name, _node) = add(name)

          def add(name)
            (@defs[name] ||= []) << @file unless @defs[name]&.include?(@file)
          end
        end

        attr_reader :files, :roots

        # `files`: every repo file (repo-relative); the Ruby ones are parsed.
        def initialize(root, files)
          @files = files.to_set
          @defs = {}
          @roots = autoload_roots(files)
          files.each do |f|
            next unless Files.source?(f)

            result = Prism.parse_file(File.join(root, f))
            result.value.accept(Collector.new(f, @defs))
          rescue SystemCallError
            next
          end
        end

        # The file that defines `name` (fully qualified, no leading ::), if any.
        def lookup(name)
          defined = @defs[name]
          return zeitwerk_file(name) unless defined

          # Reopened in several files: the one Zeitwerk would load wins.
          expected = "#{Inflector.underscore(name)}.rb"
          defined.find { |f| f == expected || f.end_with?("/#{expected}") } || defined.min
        end

        # Resolve a reference written as `ref` inside `nesting`: [full name, file], or nil when the
        # repo doesn't define it (a gem's or Ruby's own constant).
        def resolve(ref, nesting)
          candidates = ref.start_with?("::") ? [ref.delete_prefix("::")] : nesting.reverse.map { |s| "#{s}::#{ref}" } + [ref]
          candidates.each do |c|
            file = lookup(c)
            return [c, file] if file
          end
          # `Foo::Bar` where only Foo is found (Bar defined dynamically): it still depends on Foo.
          candidates.each do |c|
            while c.include?("::")
              c = c.rpartition("::").first
              file = lookup(c)
              return [c, file] if file
            end
          end
          nil
        end

        private

        def zeitwerk_file(name)
          rel = "#{Inflector.underscore(name)}.rb"
          @roots.each do |root|
            path = "#{root}/#{rel}"
            return path if @files.include?(path)
          end
          nil
        end

        def autoload_roots(files)
          roots = Set.new
          files.each do |f|
            next unless f.end_with?(".rb")

            if (m = APP_ROOT.match(f))
              roots << "#{m[1]}app/#{m[2]}"
              roots << "#{m[1]}app/#{m[2]}/concerns" if f.start_with?("#{m[1]}app/#{m[2]}/concerns/")
            end
            roots << "#{LIB_ROOT.match(f)[1]}lib" if LIB_ROOT.match?(f)
          end
          # Deeper roots first, so app/models/concerns/x.rb is X, not Concerns::X.
          roots.sort_by { |r| [-r.count("/"), r] }
        end
      end
    end
  end
end
