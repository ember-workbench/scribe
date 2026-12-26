# frozen_string_literal: true

require "spec_helper"

RSpec.describe "Scribe::Rails::VERSION" do
  it "is the version of the release" do
    expect(Scribe::Rails::VERSION).to eq("2.0.0")
  end
end
