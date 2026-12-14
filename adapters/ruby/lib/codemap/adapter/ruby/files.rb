# frozen_string_literal: true

require "open3"
require "find"

module Codemap
  module Adapter
    module Ruby
      # Which repo files are Ruby source, and listing them.
      module Files
        EXTENSIONS = %w[.rb .rake .ru].freeze
        NAMES = %w[Rakefile Gemfile].freeze
        SKIP = %w[.git node_modules vendor tmp log dist out bundle .turbo].freeze

        module_function

        def source?(path)
          EXTENSIONS.include?(File.extname(path)) || NAMES.include?(File.basename(path))
        end

        # Every file in the repo (git tracked + untracked, ignored ones left out), repo-relative.
        def list(root)
          out, status = Open3.capture2("git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", chdir: root, err: File::NULL)
          return out.split("\0").reject(&:empty?).select { |f| File.file?(File.join(root, f)) } if status.success?

          walk(root)
        rescue SystemCallError
          walk(root)
        end

        def walk(root)
          files = []
          Find.find(root) do |path|
            if File.directory?(path)
              Find.prune if path != root && SKIP.include?(File.basename(path))
            else
              files << path.delete_prefix("#{root}/")
            end
          end
          files.sort
        end
      end
    end
  end
end
