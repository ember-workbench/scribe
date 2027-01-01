# frozen_string_literal: true

# The rules of packages/protocol/src/headers.ts.
RSpec.describe Scribe::Headers do
  def read(headers)
    described_class.read(headers.transform_keys(&:downcase).method(:[]).to_proc)
  end

  describe ".parse_command" do
    {
      nil => nil,
      "" => nil,
      "note.rename" => { id: "note.rename", scope: nil },
      "note.rename; scope=notes:1" => { id: "note.rename", scope: "notes:1" },
      "note.rename;scope=notes:12" => { id: "note.rename", scope: "notes:12" }
    }.each do |value, expected|
      it "reads #{value.inspect}" do
        expect(described_class.parse_command(value)).to eq(expected)
      end
    end

    ["Note.rename", "1note", "note.rename; scope=notes", "note.rename; scope=Notes:1",
     "note.rename; scope=notes:1; x=y", "note.rename; other=notes:1"].each do |value|
      it "refuses #{value.inspect}" do
        expect { described_class.parse_command(value) }.to raise_error(Scribe::BadHeader)
      end
    end
  end

  describe ".parse_if_match" do
    { nil => nil, "" => nil, "*" => nil, "2" => 2, '"2"' => 2, 'W/"2"' => 2 }.each do |value, expected|
      it "reads #{value.inspect}" do
        expect(described_class.parse_if_match(value)).to eq(expected)
      end
    end

    ['"2', '2"', "W/2", "two", "-1"].each do |value|
      it "refuses #{value.inspect}" do
        expect { described_class.parse_if_match(value) }.to raise_error(Scribe::BadHeader)
      end
    end
  end

  describe ".read" do
    it "gives all four values, with UUIDs in lower case" do
      value = read(
        "X-Command" => "note.rename; scope=notes:1",
        "X-Command-Group" => "00000000-0000-4000-8000-00000000000A",
        "X-Command-Client-Id" => "00000000-0000-4000-8000-000000000001",
        "If-Match" => "3"
      )
      expect(value).to eq(
        command: { id: "note.rename", scope: "notes:1" },
        group: "00000000-0000-4000-8000-00000000000a",
        client_id: "00000000-0000-4000-8000-000000000001",
        if_match: 3
      )
    end

    it "gives one error for each bad header" do
      expect { read("X-Command-Group" => "x", "If-Match" => "W/2") }.to raise_error(Scribe::HttpError) { |error|
        expect(error.status).to eq(400)
        expect(error.errors.map { |e| e[:source][:header] }).to eq(%w[X-Command-Group If-Match])
        expect(error.errors.map { |e| e[:code] }.uniq).to eq(["bad-header"])
      }
    end
  end
end
