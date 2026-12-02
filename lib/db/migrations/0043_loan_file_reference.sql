-- Optional engagement-file cross-reference; does not affect accounting.
ALTER TABLE loans ADD COLUMN IF NOT EXISTS file_reference text;
