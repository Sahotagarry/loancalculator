-- Lender-issued loan/lease identifier; distinct from engagement file reference.
ALTER TABLE loans ADD COLUMN IF NOT EXISTS agreement_number text;
