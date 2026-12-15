-- Existing listing attributes and photo arrays are stored as JSON text.
CREATE FUNCTION json_extract(document text, field text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE WHEN field='$[0]' THEN document::jsonb ->> 0
              ELSE document::jsonb ->> substring(field FROM 3) END
$$;
CREATE FUNCTION json_each(document text) RETURNS TABLE(value text)
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT jsonb_array_elements_text(document::jsonb)
$$;
