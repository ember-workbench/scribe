# frozen_string_literal: true

# The engines of `Scribe::Indexer`. Each engine calls the REST API of its search engine over
# HTTP, as the Node indexers do (packages/server/src/indexers.ts).
#
# - Typesense documents: https://typesense.org/docs/latest/api/documents.html
# - Meilisearch add or replace documents:
#   https://www.meilisearch.com/docs/reference/api/documents/add-or-replace-documents
# - Meilisearch delete documents by batch:
#   https://www.meilisearch.com/docs/reference/api/documents/delete-documents-by-batch
# - Meilisearch get task: https://www.meilisearch.com/docs/reference/api/async-task-management/get-task
# - Algolia batch: https://www.algolia.com/doc/rest-api/search/batch/
# - Algolia get task: https://www.algolia.com/doc/rest-api/search/get-task/
# - Algolia delete a record: https://www.algolia.com/doc/rest-api/search/delete-object/
# - Elasticsearch bulk: https://www.elastic.co/docs/api/doc/elasticsearch/operation/operation-bulk
# - OpenSearch bulk: https://docs.opensearch.org/latest/api-reference/document-apis/bulk/
# - Pinecone upsert: https://docs.pinecone.io/reference/api/latest/data-plane/upsert
# - Pinecone delete: https://docs.pinecone.io/reference/api/latest/data-plane/delete
require "net/http"

module Scribe
  module Indexers
    class Error < StandardError; end

    # The default transport: `call(method, url, headers, body)` gives `[status, body]`. Each
    # engine takes another one as `http:`, for example a recorded answer in a test.
    HTTP = lambda do |method, url, headers, body|
      uri = URI(url)
      request = Net::HTTPGenericRequest.new(method, !body.nil?, true, uri.request_uri, headers)
      request.body = body if body
      response = Net::HTTP.start(uri.host, uri.port, use_ssl: uri.scheme == "https") { |http| http.request(request) }
      [response.code.to_i, response.body.to_s]
    end

    # The shared parts of the engines.
    class Base
      def initialize(http: HTTP, wait: true, poll: 0.1)
        @http = http
        @wait = wait
        @poll = poll
      end

      private

      def request(method, url, headers, body = nil)
        status, text = @http.call(method, url, headers, body)
        raise Error, "#{name}: HTTP #{status} #{text}" unless (200..299).cover?(status)

        text
      end

      def json(method, url, headers, body = nil) = JSON.parse(request(method, url, headers, body))

      def pause = sleep(@poll)
    end

    # Typesense: a JSONL import with `action=upsert`, and a delete by an `id` filter.
    class Typesense < Base
      # Typesense: "To delete multiple documents by ID, you can use filter_by=id: [id1, id2, id3]".
      ID = /\A[A-Za-z0-9_-]+\z/

      def initialize(url:, api_key:, collection:, **)
        super(**)
        @base = "#{url.chomp('/')}/collections/#{ERB::Util.url_encode(collection)}/documents"
        @headers = { "X-TYPESENSE-API-KEY" => api_key }
      end

      def name = "typesense"

      def upsert(docs)
        text = request("POST", "#{@base}/import?action=upsert", @headers.merge("content-type" => "text/plain"),
                       docs.map { |doc| JSON.generate(doc) }.join("\n"))
        # The import answers 200 even when a line fails, so each line is checked.
        errors = text.lines.map(&:strip).reject(&:empty?).map { |line| JSON.parse(line) }.reject { |line| line["success"] }
        raise Error, "typesense: #{errors.size} documents failed: #{errors.first['error']}" if errors.any?
      end

      def delete(ids)
        bad = ids.find { |id| !ID.match?(id) }
        raise Error, "typesense: the id #{bad.inspect} cannot go in a filter" if bad

        query = URI.encode_www_form(filter_by: "id: [#{ids.join(', ')}]", batch_size: ids.size)
        request("DELETE", "#{@base}?#{query}", @headers)
      end
    end

    # Meilisearch: add or replace, and delete by batch. It waits for each task.
    class Meilisearch < Base
      def initialize(url:, api_key:, index:, primary_key: "id", **)
        super(**)
        @root = url.chomp("/")
        @base = "#{@root}/indexes/#{ERB::Util.url_encode(index)}/documents"
        @primary_key = primary_key
        @headers = { "Authorization" => "Bearer #{api_key}", "content-type" => "application/json" }
      end

      def name = "meilisearch"
      def upsert(docs) = send_task("#{@base}?#{URI.encode_www_form(primaryKey: @primary_key)}", docs)
      def delete(ids) = send_task("#{@base}/delete-batch", ids)

      private

      def send_task(url, body)
        uid = json("POST", url, @headers, JSON.generate(body))["taskUid"]
        return unless @wait

        loop do
          task = json("GET", "#{@root}/tasks/#{uid}", @headers)
          return if task["status"] == "succeeded"
          if %w[failed canceled].include?(task["status"])
            raise Error, "meilisearch: task #{uid} #{task['status']}: #{task.dig('error', 'message')}"
          end

          pause
        end
      end
    end

    # Algolia: a batch of `addObject` (it replaces the record with the same `objectID`). The
    # batch page does not document the body of `deleteObject`, so a delete sends one request
    # for each id.
    class Algolia < Base
      def initialize(app_id:, api_key:, index:, **)
        super(**)
        @base = "https://#{app_id}.algolia.net/1/indexes/#{ERB::Util.url_encode(index)}"
        @headers = { "x-algolia-application-id" => app_id, "x-algolia-api-key" => api_key,
                     "content-type" => "application/json" }
      end

      def name = "algolia"

      def upsert(docs)
        requests = docs.map { |doc| { action: "addObject", body: { objectID: doc["id"], **doc.except("id") } } }
        settle(json("POST", "#{@base}/batch", @headers, JSON.generate(requests: requests))["taskID"])
      end

      def delete(ids)
        ids.each { |id| settle(json("DELETE", "#{@base}/#{ERB::Util.url_encode(id)}", @headers)["taskID"]) }
      end

      private

      def settle(task_id)
        return unless @wait

        pause until json("GET", "#{@base}/task/#{task_id}", @headers)["status"] == "published"
      end
    end

    # Elasticsearch and OpenSearch: the `_bulk` API with `index` and `delete` actions.
    class Elasticsearch < Base
      def initialize(url:, index:, headers: {}, refresh: nil, **)
        super(**)
        query = refresh ? "?#{URI.encode_www_form(refresh: refresh)}" : ""
        @url = "#{url.chomp('/')}/#{ERB::Util.url_encode(index)}/_bulk#{query}"
        @headers = headers.merge("content-type" => "application/x-ndjson")
      end

      def name = "elasticsearch"
      # An index action adds or replaces the document with the same _id.
      def upsert(docs) = bulk(docs.flat_map { |doc| [{ index: { _id: doc["id"] } }, doc] })
      def delete(ids) = bulk(ids.map { |id| { delete: { _id: id } } })

      private

      def bulk(lines)
        # The last line must end with a newline.
        answer = json("POST", @url, @headers, lines.map { |line| "#{JSON.generate(line)}\n" }.join)
        return unless answer["errors"]

        # A delete of a missing document gives 404: the document is not in the index, as wanted.
        failed = answer["items"].flat_map(&:to_a).find do |action, result|
          result["error"] && !(action == "delete" && result["status"] == 404)
        end
        raise Error, "elasticsearch: #{failed[1].dig('error', 'reason') || 'a bulk action failed'}" if failed
      end
    end

    # Pinecone: the `embed` proc of the host makes the vector (ADR 0004). The metadata keeps
    # only strings, numbers, booleans and lists of strings, as Pinecone requires. One request
    # takes 1000 vectors at most: keep the batch size of the indexer below it.
    class Pinecone < Base
      VERSION = "2026-07"

      def initialize(host:, api_key:, embed:, text:, namespace: nil, **)
        super(**)
        @host = host.chomp("/")
        @embed = embed
        @text = text
        @namespace = namespace ? { namespace: namespace } : {}
        @headers = { "Api-Key" => api_key, "X-Pinecone-Api-Version" => VERSION, "content-type" => "application/json" }
      end

      def name = "pinecone"

      def upsert(docs)
        vectors = docs.map { |doc| { id: doc["id"], values: @embed.call(@text.call(doc)), metadata: metadata(doc) } }
        request("POST", "#{@host}/vectors/upsert", @headers, JSON.generate(@namespace.merge(vectors: vectors)))
      end

      def delete(ids) = request("POST", "#{@host}/vectors/delete", @headers, JSON.generate(@namespace.merge(ids: ids)))

      private

      def metadata(doc)
        doc.select do |key, value|
          next false if key == "id" || key.start_with?("$")

          [String, Integer, Float, TrueClass, FalseClass].any? { |type| value.is_a?(type) } ||
            (value.is_a?(Array) && value.all?(String))
        end
      end
    end
  end
end
