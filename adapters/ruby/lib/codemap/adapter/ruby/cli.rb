# frozen_string_literal: true

module Codemap
  module Adapter
    module Ruby
      # codemap-adapter-ruby: speaks the @codemap/contract JSON protocol, one command per invocation,
      # JSON on stdout, diagnostics on stderr.
      module CLI
        USAGE = "usage: codemap-adapter-ruby <describe|edges|signatures> [--root <dir>] [--files <f...>] [--file <f> --symbol <name>]"

        module_function

        def flag(argv, name)
          i = argv.index("--#{name}")
          return nil unless i

          argv[(i + 1)..].take_while { |a| !a.start_with?("--") }
        end

        def run(argv, out: $stdout, err: $stderr)
          command = argv.first
          root = File.expand_path(flag(argv, "root")&.first || ".")
          case command
          when "describe"
            out.puts JSON.generate(contract: CONTRACT, language: "ruby", version: VERSION, extensions: Files::EXTENSIONS, commands: %w[edges signatures])
            0
          when "edges"
            repo_files = Files.list(root)
            files = (flag(argv, "files") || repo_files).select { |f| Files.source?(f) }
            edges, unresolved = Edges.extract(root, files, repo_files)
            unresolved.each { |u| err.puts "unresolved: #{u}" }
            out.puts JSON.generate(edges)
            0
          when "signatures"
            file = flag(argv, "file")&.first
            symbol = flag(argv, "symbol")&.first
            unless file && symbol
              err.puts "usage: codemap-adapter-ruby signatures --root <dir> --file <f> --symbol <name>"
              return 2
            end
            out.puts JSON.generate(Signatures.extract(root, file, symbol))
            0
          else
            err.puts USAGE
            2
          end
        end
      end
    end
  end
end
