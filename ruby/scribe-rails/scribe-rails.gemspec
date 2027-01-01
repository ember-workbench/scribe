# frozen_string_literal: true

require_relative "lib/scribe/rails/version"

Gem::Specification.new do |spec|
  spec.name = "scribe-rails"
  spec.version = Scribe::Rails::VERSION
  spec.authors = ["Joe Gaudet"]
  spec.email = ["joe@joegaudet.com"]

  spec.summary = "Scribe for Rails: the command server, the command log with undo, the search endpoint, " \
                 "scoped search keys and indexers."
  spec.homepage = "https://ember-workbench.dev/scribe/"
  spec.license = "MIT"
  spec.required_ruby_version = ">= 3.3"

  spec.metadata["source_code_uri"] = "https://github.com/ember-workbench/scribe/tree/main/ruby/scribe-rails"
  spec.metadata["bug_tracker_uri"] = "https://github.com/ember-workbench/scribe/issues"
  spec.metadata["rubygems_mfa_required"] = "true"

  spec.files = Dir["lib/**/*.{rb,tt,rake}", "app/**/*.rb", "config/**/*.rb", "db/**/*.rb", "LICENSE", "README.md"]
  spec.require_paths = ["lib"]

  spec.add_dependency "activejob", ">= 7.1", "< 9"
  spec.add_dependency "activerecord", ">= 7.1", "< 9"
  spec.add_dependency "json_schemer", "~> 2.3"
  spec.add_dependency "railties", ">= 7.1", "< 9"
end
