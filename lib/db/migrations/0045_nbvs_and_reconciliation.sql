-- Explicit external-Azure migration. Additive only; no historical policy adoption.
BEGIN;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS depreciation_policies jsonb;
ALTER TABLE loans ADD COLUMN IF NOT EXISTS asset_policy_adoptions jsonb;
ALTER TABLE files ADD COLUMN IF NOT EXISTS reconciliation jsonb;
COMMIT;
