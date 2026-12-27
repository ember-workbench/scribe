# frozen_string_literal: true

# What a user may read of the log (ADR 0019).
RSpec.describe Scribe::HistoryReader do
  let(:calls) { [] }

  def reader(user, &hook)
    allow(Scribe.config).to receive(:reads_all_history).and_return(hook)
    described_class.new(user)
  end

  it "permits only the own rows with no hook" do
    ada = reader("ada")
    expect(ada.reads?("ada", "a:1")).to be(true)
    expect(ada.reads?("bob", "a:1")).to be(false)
    expect(ada.reads?(nil, "a:1")).to be(false)
  end

  it "asks the hook one time for each scope" do
    ada = reader("ada") do |user, scope|
      calls << [user, scope]
      scope == "a:1"
    end
    expect(%w[a:1 b:1 a:1 b:1].map { |scope| ada.reads?("bob", scope) }).to eq([true, false, true, false])
    expect(calls).to eq([%w[ada a:1], %w[ada b:1]])
  end

  it "takes only true as a permission" do
    [1, "yes", {}, nil].each do |answer|
      expect(reader("ada") { answer }.all?("a:1")).to be(false)
    end
  end

  it "gives an error for a hook that is not a function" do
    allow(Scribe.config).to receive(:reads_all_history).and_return(false)
    expect { described_class.new("ada").all?("a:1") }.to raise_error(NoMethodError)
  end

  it "gives no own rows to a request with no user, and to a user with no id" do
    guest = Struct.new(:id).new(nil)
    [nil, guest].each do |user|
      nobody = reader(user)
      expect(nobody.actor).to be_nil
      expect([nil, "", "ada"].map { |actor| nobody.reads?(actor, "a:1") }).to eq([false, false, false])
    end
  end

  it "gives no own rows to a request with no user when the host gives it a name" do
    allow(Scribe.config).to receive(:user_id).and_return(->(user) { user || "guest" })
    expect(reader(nil).reads?("guest", "a:1")).to be(false)
  end
end
