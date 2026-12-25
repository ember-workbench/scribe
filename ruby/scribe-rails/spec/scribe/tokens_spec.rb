# frozen_string_literal: true

RSpec.describe Scribe::Tokens do
  let(:fixture) { JSON.parse(File.read(File.expand_path("../fixtures/tokens.json", __dir__))) }
  let(:config) do
    {
      keys: {
        typesense: "conformance-typesense-key",
        meilisearch: { key: "conformance-meili-key", uid: "00000000-0000-4000-8000-000000000001" },
        algolia: "conformance-algolia-key"
      },
      filter: ->(user) { { field: "owner", op: "eq", value: user } }
    }
  end

  %w[typesense meilisearch algolia].each do |provider|
    it "mints the same #{provider} token as the fake server" do
      token = described_class.mint(config, provider, "books", "ada", 1_893_456_000)
      expect(token).to eq(fixture.fetch(provider))
    end
  end

  it "writes each policy filter in the syntax of the engine" do
    filter = { and: [{ field: "owner", op: "eq", value: "ada" }, { field: "level", op: "eq", value: 2 }] }
    expect(described_class.engine_filter("typesense", filter)).to eq("owner:=`ada` && level:=2")
    expect(described_class.engine_filter("meilisearch", filter)).to eq('owner = "ada" AND level = 2')
    expect(described_class.engine_filter("algolia", filter)).to eq('owner:"ada" AND level:2')
  end

  it "refuses a backtick for Typesense, because it ends the quoted text" do
    filter = { and: [{ field: "owner", op: "eq", value: "ada` || owner:!=`x" }] }
    expect { described_class.engine_filter("typesense", filter) }.to raise_error(ArgumentError, /backtick/)
    expect(described_class.engine_filter("algolia", filter)).to eq('owner:"ada` || owner:!=`x"')
  end

  it "quotes each value for Typesense that is not a number or a boolean" do
    policy = ->(value) { described_class.engine_filter("typesense", { field: "team", op: "eq", value: value }) }
    expect(policy.call(:"a || b")).to eq("team:=`a || b`")
    expect(policy.call(["a || b"])).to eq('team:=`["a || b"]`')
    expect { policy.call(:"a` || team:!=`b") }.to raise_error(ArgumentError, /backtick/)
    expect { policy.call(["a`"]) }.to raise_error(ArgumentError, /backtick/)
    expect([2, 1.5, true, false].map(&policy)).to eq(%w[team:=2 team:=1.5 team:=true team:=false])
  end

  it "refuses a policy filter with a term that is not eq" do
    expect { described_class.engine_filter("typesense", { field: "x", op: "gt", value: 1 }) }
      .to raise_error(ArgumentError)
  end

  it "refuses a provider with no token format" do
    expect { described_class.mint(config, "solr", "books", "ada", 1) }
      .to raise_error(ArgumentError, "No token format for solr")
  end
end
