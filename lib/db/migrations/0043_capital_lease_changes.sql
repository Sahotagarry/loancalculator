-- Nullable opt-in evidence leaves all historical schedules unchanged.
ALTER TABLE loans ADD COLUMN IF NOT EXISTS lease_changes jsonb;
ALTER TABLE loans ADD COLUMN IF NOT EXISTS lease_change_draft jsonb;
ALTER TABLE loans ADD COLUMN IF NOT EXISTS lease_change_version integer NOT NULL DEFAULT 0;
