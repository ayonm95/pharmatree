-- Migration 002: Composite Primary Key and Multi-Contract Support for seal_secrets
-- Backfills chain_id (11155111 - Sepolia) and contract_address (v2 contract)
-- Upgrades PRIMARY KEY from (unit_id) to (chain_id, contract_address, unit_id)

ALTER TABLE seal_secrets ADD COLUMN IF NOT EXISTS chain_id BIGINT NOT NULL DEFAULT 11155111;
ALTER TABLE seal_secrets ADD COLUMN IF NOT EXISTS contract_address VARCHAR(42) NOT NULL DEFAULT '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc';
ALTER TABLE seal_secrets ADD COLUMN IF NOT EXISTS serial_hash VARCHAR(66) DEFAULT '';

UPDATE seal_secrets SET chain_id = 11155111 WHERE chain_id IS NULL;
UPDATE seal_secrets SET contract_address = '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc' WHERE contract_address IS NULL OR contract_address = '';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON tc.constraint_name = kcu.constraint_name
      AND tc.table_schema = kcu.table_schema
    WHERE tc.table_name = 'seal_secrets'
      AND tc.constraint_type = 'PRIMARY KEY'
    GROUP BY tc.constraint_name
    HAVING count(*) = 1 AND max(kcu.column_name) = 'unit_id'
  ) THEN
    ALTER TABLE seal_secrets DROP CONSTRAINT IF EXISTS seal_secrets_pkey;
    ALTER TABLE seal_secrets ALTER COLUMN chain_id SET NOT NULL;
    ALTER TABLE seal_secrets ALTER COLUMN contract_address SET NOT NULL;
    ALTER TABLE seal_secrets ALTER COLUMN unit_id SET NOT NULL;
    ALTER TABLE seal_secrets ADD CONSTRAINT seal_secrets_pkey PRIMARY KEY (chain_id, contract_address, unit_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_seals_chain_contract_unit ON seal_secrets (chain_id, contract_address, unit_id);
CREATE INDEX IF NOT EXISTS idx_seals_chain_contract_serial ON seal_secrets (chain_id, contract_address, serial_hash);
