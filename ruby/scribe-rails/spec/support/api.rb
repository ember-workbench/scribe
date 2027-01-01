# frozen_string_literal: true

require "rack/test"

# Requests to the dummy app, as the conformance client sends them.
module Api
  include Rack::Test::Methods

  MEDIA_TYPE = "application/vnd.api+json"
  SCOPE = "notes:1"

  def app = Rails.application

  def api(method, path, body: nil, headers: {}, user: "ada")
    header "Accept", MEDIA_TYPE
    header "X-Test-User", user
    header "Content-Type", MEDIA_TYPE if body
    headers.each { |name, value| header name, value }
    custom_request(method.to_s.upcase, "/scribe#{path}", body ? JSON.generate(body) : nil)
    last_response
  end

  def json = last_response.body.empty? ? nil : JSON.parse(last_response.body)

  def run_command(command, args = {}, context = nil, **init)
    attributes = { command: command, arguments: args }
    attributes[:context] = context if context
    api(:post, "/command-runs", body: { data: { type: "command-runs", attributes: attributes } }, **init)
  end

  def history(user: "ada", scope: SCOPE)
    api(:get, "/history-entries?filter[scope]=#{scope}", user: user)
    json.fetch("data")
  end

  def titles(q = "")
    api(:get, "/commands/note.open/options?filter[step]=note&filter[q]=#{CGI.escape(q)}")
    json.fetch("data").map { |item| item.dig("attributes", "label") }
  end

  def undo(entry, kind = "undos", **init)
    api(:post, "/#{kind}", body: { data: { type: kind, attributes: { entry: entry } } }, **init)
  end

  def error_codes = json.fetch("errors").map { |e| e["code"] }

  def uuid(number) = format("00000000-0000-4000-8000-%012d", number)
end

RSpec.configure { |config| config.include Api, type: :request }
