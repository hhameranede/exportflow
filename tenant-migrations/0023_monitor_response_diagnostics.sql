-- Store a deliberately small allowlist of upstream response headers for Monitor diagnostics.
-- Never persist response bodies, cookies, authorization, arbitrary headers, or redirect locations.
ALTER TABLE monitor_checks
  ADD COLUMN response_headers_json TEXT
  CHECK (
    response_headers_json IS NULL OR
    (length(response_headers_json) BETWEEN 2 AND 2048 AND json_valid(response_headers_json))
  );
