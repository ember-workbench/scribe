# frozen_string_literal: true

RSpec.describe "Search tokens", type: :request do
  def mint(provider, index = "books", user: "ada")
    api(:post, "/search-tokens", body: { data: { type: "search-tokens", attributes: { provider: provider, index: index } } },
                                 user: user)
  end

  it "mints a Typesense key with the filter of the user and a future expiry" do
    expect(mint("typesense", user: "bob").status).to eq(201)
    attributes = json.dig("data", "attributes")
    expect(json.dig("data", "id")).to eq("typesense:books:bob")
    expect(Time.iso8601(attributes["expiresAt"])).to be > Time.now
    decoded = attributes["token"].unpack1("m0")
    expect(JSON.parse(decoded[48..])).to include("filter_by" => "owner:=`bob`")
  end

  it "refuses a token that the policy refuses" do
    expect(mint("algolia", user: "bob").status).to eq(403)
    expect(error_codes).to eq(["forbidden"])
  end

  it "refuses a provider or an index that the host did not configure" do
    expect(mint("pinecone").status).to eq(404)
    expect(mint("typesense", "no-such-index").status).to eq(404)
  end

  it "answers 404 when the host has no tokens, or no key for the provider" do
    saved = Scribe.config.tokens
    [nil, saved.merge(keys: saved[:keys].except(:algolia)), saved.merge(keys: saved[:keys].merge(solr: "k"))].each do |tokens|
      Scribe.config.tokens = tokens
      provider = tokens&.dig(:keys, :solr) ? "solr" : "algolia"
      api(:post, "/search-tokens", body: { data: { type: "search-tokens", attributes: { provider: provider, index: "books" } } })
      expect(last_response.status).to eq(404)
    end
  ensure
    Scribe.config.tokens = saved
  end
end
