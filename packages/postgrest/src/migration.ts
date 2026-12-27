// The same text as migrations/0001_scribe_search.sql. A unit test keeps the two the same.
/**
 * The SQL of `scribe_search` and its index table. Run it, or copy it into a migration, also at an
 * update that changes it. It replaces the functions and keeps the table.
 */
export const SEARCH_MIGRATION = `-- Scribe search through PostgREST RPC (ADR 0003): POST /rpc/scribe_search.
-- PostgREST functions: https://docs.postgrest.org/en/stable/references/api/functions.html
-- PostgREST errors (PTxyz gives HTTP xyz): https://docs.postgrest.org/en/stable/references/errors.html
--
-- The strategy is fts: a weighted tsvector of the searchable fields, ts_rank_cd, and pg_trgm
-- word_similarity for typos. It is the same SQL as postgresSearch() of @scribe-ts/server.
-- The functions are SECURITY INVOKER, so the row level security of the table applies to each
-- user. Give the PostgREST role EXECUTE on scribe_search and SELECT on the indexed tables.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- One row for each index. The columns of the table are the fields of the index.
CREATE TABLE IF NOT EXISTS scribe_search_indexes (
  name text PRIMARY KEY,
  table_name regclass NOT NULL,
  searchable text[] NOT NULL,
  facets text[] NOT NULL DEFAULT '{}',
  sortable text[] NOT NULL DEFAULT '{}',
  language regconfig NOT NULL DEFAULT 'simple'
);

-- A refused query: HTTP 422 through PostgREST. The hint unsupported marks a missing feature.
CREATE OR REPLACE FUNCTION scribe_search_refuse(message text, hint text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'PT422', MESSAGE = message, HINT = coalesce(hint, '');
END
$fn$;

-- The SQL of a filter tree (the Filter of @scribe-ts/core). Each value is a quoted literal,
-- and each field must be one of fields. jsonb comparison works for text and number columns.
CREATE OR REPLACE FUNCTION scribe_search_filter(filter jsonb, fields text[])
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $fn$
DECLARE
  part jsonb;
  parts text[] := '{}';
  field text := filter ->> 'field';
  -- A null of JSON is no value. A comparison with NULL matches nothing, as in the other servers.
  value jsonb := nullif(filter -> 'value', 'null'::jsonb);
  member text;
BEGIN
  IF jsonb_typeof(filter) <> 'object' THEN
    PERFORM scribe_search_refuse('A filter is an object');
  END IF;
  IF filter ? 'and' OR filter ? 'or' THEN
    FOR part IN SELECT * FROM jsonb_array_elements(coalesce(filter -> 'and', filter -> 'or')) LOOP
      parts := parts || scribe_search_filter(part, fields);
    END LOOP;
    IF filter ? 'and' THEN
      RETURN '(' || coalesce(nullif(array_to_string(parts, ' AND '), ''), 'true') || ')';
    END IF;
    RETURN '(' || coalesce(nullif(array_to_string(parts, ' OR '), ''), 'false') || ')';
  END IF;
  IF filter ? 'not' THEN
    RETURN '(NOT ' || scribe_search_filter(filter -> 'not', fields) || ')';
  END IF;
  IF field IS NULL OR NOT field = ANY (fields) THEN
    PERFORM scribe_search_refuse(format('The index has no field %s', field));
  END IF;
  member := format('(t.%I IS NOT NULL AND %L::jsonb @> jsonb_build_array(to_jsonb(t.%I)))', field, value, field);
  -- A value that is not in a list with a null is unknown, as it is for = ANY of an array.
  IF value IS NULL OR value @> '[null]'::jsonb THEN
    member := '(' || member || ' OR NULL)';
  END IF;
  CASE filter ->> 'op'
    WHEN 'eq' THEN RETURN format('to_jsonb(t.%I) = %L::jsonb', field, value);
    WHEN 'neq' THEN RETURN format('to_jsonb(t.%I) IS DISTINCT FROM %L::jsonb', field, value);
    WHEN 'in' THEN RETURN member;
    WHEN 'nin' THEN RETURN 'NOT ' || member;
    WHEN 'lt' THEN RETURN format('to_jsonb(t.%I) < %L::jsonb', field, value);
    WHEN 'lte' THEN RETURN format('to_jsonb(t.%I) <= %L::jsonb', field, value);
    WHEN 'gt' THEN RETURN format('to_jsonb(t.%I) > %L::jsonb', field, value);
    WHEN 'gte' THEN RETURN format('to_jsonb(t.%I) >= %L::jsonb', field, value);
    ELSE PERFORM scribe_search_refuse(format('No filter operator %s', filter ->> 'op'));
  END CASE;
  RETURN NULL;
END
$fn$;

-- One search. request is {"index": "<name>", "query": <SearchQuery without signal>}. The
-- answer is a SearchResult without raw. A highlight is the ts_headline text, with chr(2)
-- before and chr(3) after each match: the postgrest adapter splits it into parts.
CREATE OR REPLACE FUNCTION scribe_search(request jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER AS $fn$
DECLARE
  started timestamptz := clock_timestamp();
  idx scribe_search_indexes;
  q jsonb := coalesce(request -> 'query', '{}');
  terms text[];
  n int;
  fields text[];
  known text[];
  highlight text[];
  typo boolean := coalesce((q ->> 'typo')::boolean, true);
  page int := coalesce((q ->> 'page')::int, 1);
  per_page int := coalesce((q ->> 'perPage')::int, 20);
  tsv text;
  doc_text text;
  tsq text;
  match_sql text := 'true';
  score_sql text := 'NULL::float8';
  order_sql text;
  highlight_sql text := '''{}''::jsonb';
  hits jsonb;
  total bigint;
  facets jsonb := '{}';
  counts jsonb;
  f text;
  i int;
BEGIN
  SELECT * INTO idx FROM scribe_search_indexes WHERE name = request ->> 'index';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'PT404',
      MESSAGE = format('Index %s does not exist', request ->> 'index');
  END IF;
  IF q ? 'semantic' THEN
    PERFORM scribe_search_refuse('scribe_search does not support vector search', 'unsupported');
  END IF;
  IF page < 1 OR per_page < 1 OR per_page > 250 THEN
    PERFORM scribe_search_refuse('page and perPage are positive integers, perPage 250 or less');
  END IF;

  known := ARRAY['id'] || idx.searchable || idx.facets || idx.sortable;
  fields := CASE WHEN q ? 'fields'
    THEN ARRAY(SELECT x FROM jsonb_array_elements_text(q -> 'fields') x WHERE x = ANY (idx.searchable))
    ELSE idx.searchable END;
  -- The words of the query: letters and digits, in lower case.
  terms := ARRAY(SELECT m[1] FROM regexp_matches(lower(coalesce(q ->> 'q', '')), '([[:alnum:]]+)', 'g') m);
  n := cardinality(terms);

  -- The weighted tsvector of the searchable fields: A for the first field, then B, C, D.
  SELECT string_agg(format('setweight(to_tsvector(%L::regconfig, coalesce(t.%I::text, %L)), %L)',
           idx.language, x, '', (ARRAY['A', 'B', 'C', 'D'])[least(o, 4)]), ' || ')
    INTO tsv FROM unnest(fields) WITH ORDINALITY AS u(x, o);
  SELECT format('concat_ws(%L, %s)', ' ', string_agg(format('t.%I::text', x), ', '))
    INTO doc_text FROM unnest(fields) x;

  -- Each word must match: the last word as a prefix, and with typos a pg_trgm match.
  IF n > 0 THEN
    match_sql := '';
    FOR i IN 1 .. n LOOP
      match_sql := match_sql || CASE WHEN i > 1 THEN ' AND ' ELSE '' END
        || format('((%s) @@ to_tsquery(%L::regconfig, %L)', tsv, idx.language,
                  terms[i] || CASE WHEN i = n THEN ':*' ELSE '' END);
      IF typo AND length(terms[i]) > 3 THEN
        match_sql := match_sql || format(' OR word_similarity(%L, %s) >= 0.6', terms[i], doc_text);
      END IF;
      match_sql := match_sql || ')';
    END LOOP;
    tsq := format('to_tsquery(%L::regconfig, %L)', idx.language,
                  array_to_string(terms[1:n - 1] || (terms[n] || ':*'), ' & '));
    score_sql := format('(ts_rank_cd(%s, %s) + 0.01 * word_similarity(%L, %s))',
                        tsv, tsq, array_to_string(terms, ' '), doc_text);
  END IF;
  IF q ? 'filter' THEN
    match_sql := match_sql || ' AND ' || scribe_search_filter(q -> 'filter', known);
  END IF;

  -- The order: the sort fields, else the score, else the id.
  IF jsonb_array_length(coalesce(q -> 'sort', '[]')) > 0 THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(q -> 'sort') s
                WHERE NOT (s ->> 'field') = ANY (ARRAY['id'] || idx.sortable)
                   OR coalesce(s ->> 'direction', '') NOT IN ('asc', 'desc')) THEN
      PERFORM scribe_search_refuse('The index cannot sort by that field');
    END IF;
    SELECT string_agg(format('t.%I %s', s ->> 'field', upper(s ->> 'direction')), ', ') || ', t.id'
      INTO order_sql FROM jsonb_array_elements(q -> 'sort') s;
  ELSIF n > 0 THEN
    order_sql := score_sql || ' DESC, t.id';
  ELSE
    order_sql := 't.id';
  END IF;

  -- The highlights of the page: ts_headline with HighlightAll, so the text is whole.
  highlight := CASE
    WHEN q -> 'highlight' = 'false'::jsonb THEN '{}'
    WHEN q ? 'highlight' THEN ARRAY(SELECT jsonb_array_elements_text(q -> 'highlight'))
    ELSE fields END;
  IF EXISTS (SELECT 1 FROM unnest(highlight) x WHERE NOT x = ANY (idx.searchable)) THEN
    PERFORM scribe_search_refuse('The index cannot highlight that field');
  END IF;
  IF n > 0 AND cardinality(highlight) > 0 THEN
    SELECT format('jsonb_build_object(%s)', string_agg(
             format('%L, ts_headline(%L::regconfig, coalesce(t.%I::text, %L), %s, %L)',
                    x, idx.language, x, '', tsq,
                    format('StartSel=%s, StopSel=%s, HighlightAll=true', chr(2), chr(3))), ', '))
      INTO highlight_sql FROM unnest(highlight) x;
  END IF;

  EXECUTE format(
    'SELECT coalesce(jsonb_agg(h ORDER BY r), %L) FROM (
       SELECT row_number() OVER (ORDER BY %s) AS r,
              jsonb_build_object(%L, t.id::text, %L, to_jsonb(t), %L, %s, %L, %s) AS h
         FROM %s t WHERE %s ORDER BY %s LIMIT %s OFFSET %s) x',
    '[]', order_sql, 'id', 'document', 'score', score_sql, 'highlights', highlight_sql,
    idx.table_name, match_sql, order_sql, per_page, (page - 1) * per_page)
    INTO hits;
  EXECUTE format('SELECT count(*) FROM %s t WHERE %s', idx.table_name, match_sql) INTO total;

  -- The facet counts over the matched set: one GROUP BY for each facet.
  FOR f IN SELECT jsonb_array_elements_text(coalesce(q -> 'facets', '[]')) LOOP
    IF NOT f = ANY (idx.facets) THEN
      PERFORM scribe_search_refuse(format('The index has no facet %s', f));
    END IF;
    EXECUTE format(
      'SELECT coalesce(jsonb_agg(jsonb_build_object(%L, v, %L, c) ORDER BY c DESC, v), %L)
         FROM (SELECT t.%I::text AS v, count(*) AS c FROM %s t
                WHERE %s AND t.%I IS NOT NULL GROUP BY 1) x',
      'value', 'count', '[]', f, idx.table_name, match_sql, f)
      INTO counts;
    facets := facets || jsonb_build_object(f, counts);
  END LOOP;

  RETURN jsonb_build_object(
    'hits', hits, 'total', total, 'totalExact', true, 'page', page, 'perPage', per_page,
    'facets', facets,
    'tookMs', extract(epoch FROM clock_timestamp() - started) * 1000);
END
$fn$;
`
