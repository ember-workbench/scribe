# frozen_string_literal: true

module Scribe
  # The catalog and the paged options of a step.
  class CommandsController < ApplicationController
    def index
      have = filter("context")&.then { |names| names.split(",").map(&:strip).reject(&:empty?) }
      data = Scribe.config.command_classes.select do |command|
        command.allowed?(scribe_user, {}) && (have.nil? || (command.command_needs - have).empty?)
      end
      render_document(200, { data: data.map(&:resource) })
    end

    def options
      command = Scribe.config.find_command(params[:id])
      raise HttpError.one(404, "not-found", "Command #{params[:id]} does not exist") unless command

      forbidden! unless command.allowed?(scribe_user, {})

      step = filter("step").to_s
      q = filter("q").to_s
      # shortcut: the command gives all options and the server cuts the page; give the command
      # the page if a step has many options.
      all = command.new(user: scribe_user).options(step, q)
      page = all[page_start, page_size] || []
      data = page.each_with_index.map { |option, index| option_resource("#{command.command_id}:#{step}", option, index) }
      more = page_start + page_size < all.size
      link = more && next_link("/commands/#{command.command_id}/options", { "filter[step]" => step, "filter[q]" => q },
                               page_start + page_size)
      render_document(200, { data: data, links: { next: link || nil } })
    end

    private

    def option_resource(prefix, option, index)
      attributes = option.to_h.compact
      { type: "command-options", id: "#{prefix}:#{attributes[:value]}:#{index}", attributes: attributes }
    end
  end
end
