-- Migration 004: PharmaTree v3 Unit-and-Box Schema & v2 unit_id Widening
-- Non-destructively widens v2 unit_id columns to VARCHAR(128) for 66-char 0x unit hashes
-- and creates all v3 projection, operation, custody, receive session, and signer vault tables.

-- 1. Non-destructively widen existing v2 unit_id columns to VARCHAR(128)
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'seal_secrets',
    'seal_attempts',
    'scans',
    'scan_logs',
    'incidents',
    'used_reset_nonces',
    'sales'
  ]
  LOOP
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = tbl
        AND column_name = 'unit_id'
        AND (character_maximum_length IS NULL OR character_maximum_length < 128)
    ) THEN
      EXECUTE format('ALTER TABLE %I ALTER COLUMN unit_id TYPE VARCHAR(128);', tbl);
    END IF;
  END LOOP;
END $$;

-- 2. v3_batches
CREATE TABLE IF NOT EXISTS v3_batches (
  chain_id BIGINT NOT NULL,
  contract_address VARCHAR(42) NOT NULL,
  batch_id BIGINT NOT NULL,
  gtin_hash VARCHAR(66) NOT NULL,
  lot_hash VARCHAR(66) NOT NULL,
  gtin VARCHAR(14),
  lot VARCHAR(64),
  expiry BIGINT NOT NULL,
  declared_count INTEGER NOT NULL CHECK (declared_count > 0),
  manufacturer VARCHAR(42) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('OPEN', 'CLOSED')),
  recalled BOOLEAN NOT NULL DEFAULT FALSE,
  registered_count INTEGER NOT NULL DEFAULT 0 CHECK (registered_count >= 0),
  active_count INTEGER NOT NULL DEFAULT 0 CHECK (active_count >= 0),
  sold_count INTEGER NOT NULL DEFAULT 0 CHECK (sold_count >= 0),
  quarantined_count INTEGER NOT NULL DEFAULT 0 CHECK (quarantined_count >= 0),
  recall_clear_pending BOOLEAN NOT NULL DEFAULT FALSE,
  recall_clear_after BIGINT DEFAULT 0,
  created_block BIGINT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (chain_id, contract_address, batch_id),
  CONSTRAINT chk_v3_batch_unit_conservation CHECK (
    registered_count <= declared_count
    AND registered_count = active_count + sold_count + quarantined_count
  )
);

CREATE INDEX IF NOT EXISTS idx_v3_batches_manufacturer
  ON v3_batches (chain_id, contract_address, LOWER(manufacturer));

-- 3. v3_boxes
CREATE TABLE IF NOT EXISTS v3_boxes (
  chain_id BIGINT NOT NULL,
  contract_address VARCHAR(42) NOT NULL,
  box_id VARCHAR(64) NOT NULL CHECK (box_id <> '0'),
  parent_box_id VARCHAR(64) NOT NULL DEFAULT '0',
  sscc VARCHAR(18),
  batch_id BIGINT NOT NULL DEFAULT 0,
  owner_address VARCHAR(42) NOT NULL,
  intended_receiver VARCHAR(42),
  status VARCHAR(16) NOT NULL CHECK (status IN ('OPEN', 'SEALED', 'SHIPPED', 'RECEIVED', 'CLOSED')),
  pre_ship_status VARCHAR(16),
  member_count INTEGER NOT NULL DEFAULT 0 CHECK (member_count >= 0),
  receive_nonce BIGINT NOT NULL DEFAULT 0,
  updated_block BIGINT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (chain_id, contract_address, box_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_v3_boxes_sscc
  ON v3_boxes (chain_id, contract_address, sscc)
  WHERE sscc IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_v3_boxes_owner_status
  ON v3_boxes (chain_id, contract_address, LOWER(owner_address), status);

-- 4. v3_units (strictly NO plaintext serial column)
CREATE TABLE IF NOT EXISTS v3_units (
  chain_id BIGINT NOT NULL,
  contract_address VARCHAR(42) NOT NULL,
  unit_hash VARCHAR(66) NOT NULL,
  batch_id BIGINT NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('ACTIVE', 'SOLD', 'QUARANTINED')),
  owner_address VARCHAR(42) NOT NULL,
  box_id VARCHAR(64),
  remaining_count INTEGER CHECK (remaining_count IS NULL OR remaining_count >= 0),
  updated_block BIGINT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (chain_id, contract_address, unit_hash),
  FOREIGN KEY (chain_id, contract_address, batch_id)
    REFERENCES v3_batches (chain_id, contract_address, batch_id)
);

CREATE INDEX IF NOT EXISTS idx_v3_units_box
  ON v3_units (chain_id, contract_address, box_id)
  WHERE box_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_v3_units_batch
  ON v3_units (chain_id, contract_address, batch_id);

-- 5. v3_box_members (DB mirror of Invariant 1: at most 1 active box per unit)
CREATE TABLE IF NOT EXISTS v3_box_members (
  id BIGSERIAL PRIMARY KEY,
  chain_id BIGINT NOT NULL,
  contract_address VARCHAR(42) NOT NULL,
  box_id VARCHAR(64) NOT NULL,
  unit_hash VARCHAR(66) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  added_block BIGINT NOT NULL,
  added_tx_hash VARCHAR(66) NOT NULL,
  removed_block BIGINT,
  removed_tx_hash VARCHAR(66),
  removed_reason VARCHAR(32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_v3_one_active_box_per_unit
  ON v3_box_members (chain_id, contract_address, unit_hash)
  WHERE active = TRUE;

CREATE INDEX IF NOT EXISTS idx_v3_box_members_active_box
  ON v3_box_members (chain_id, contract_address, box_id)
  WHERE active = TRUE;

-- 6. v3_events
CREATE TABLE IF NOT EXISTS v3_events (
  id BIGSERIAL PRIMARY KEY,
  chain_id BIGINT NOT NULL,
  contract_address VARCHAR(42) NOT NULL,
  tx_hash VARCHAR(66) NOT NULL,
  log_index INTEGER NOT NULL,
  block_number BIGINT NOT NULL,
  block_hash VARCHAR(66) NOT NULL,
  event_name VARCHAR(64) NOT NULL,
  batch_id BIGINT,
  box_id VARCHAR(64),
  unit_hash VARCHAR(66),
  actor_address VARCHAR(42),
  target_address VARCHAR(42),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (chain_id, tx_hash, log_index)
);

CREATE INDEX IF NOT EXISTS idx_v3_events_block
  ON v3_events (chain_id, contract_address, block_number ASC, log_index ASC);

CREATE INDEX IF NOT EXISTS idx_v3_events_unit
  ON v3_events (chain_id, contract_address, unit_hash)
  WHERE unit_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_v3_events_box
  ON v3_events (chain_id, contract_address, box_id)
  WHERE box_id IS NOT NULL;

-- 7. v3_receive_sessions
CREATE TABLE IF NOT EXISTS v3_receive_sessions (
  session_id UUID PRIMARY KEY,
  chain_id BIGINT NOT NULL,
  contract_address VARCHAR(42) NOT NULL,
  tenant_id VARCHAR(64) NOT NULL,
  box_id VARCHAR(64) NOT NULL,
  receiver_address VARCHAR(42) NOT NULL,
  mode VARCHAR(16) NOT NULL CHECK (mode IN ('VERIFIED', 'SAMPLED', 'ACCEPT_ALL')),
  sampled_targets JSONB NOT NULL DEFAULT '[]'::jsonb,
  scanned_units JSONB NOT NULL DEFAULT '[]'::jsonb,
  expected_count INTEGER NOT NULL CHECK (expected_count >= 0),
  status VARCHAR(16) NOT NULL CHECK (status IN ('OPEN', 'SUBMITTING', 'COMPLETED', 'CANCELLED')),
  tx_hash VARCHAR(66),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_v3_receive_sessions_box
  ON v3_receive_sessions (chain_id, contract_address, box_id, status);

-- 8. v3_operations
CREATE TABLE IF NOT EXISTS v3_operations (
  id BIGSERIAL PRIMARY KEY,
  idempotency_key VARCHAR(160) UNIQUE NOT NULL,
  chain_id BIGINT NOT NULL,
  contract_address VARCHAR(42) NOT NULL,
  tenant_id VARCHAR(64) NOT NULL,
  op_type VARCHAR(32) NOT NULL,
  target_id VARCHAR(256) NOT NULL,
  payload_hash VARCHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('PENDING', 'SUBMITTED', 'MINED', 'FAILED')),
  tx_hash VARCHAR(66),
  relayer_nonce BIGINT,
  lease_expires_at TIMESTAMPTZ NOT NULL,
  response_payload JSONB,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_v3_one_inflight_op_per_target
  ON v3_operations (chain_id, contract_address, op_type, target_id)
  WHERE status IN ('PENDING', 'SUBMITTED');

CREATE INDEX IF NOT EXISTS idx_v3_operations_target_inflight
  ON v3_operations (chain_id, contract_address, target_id)
  WHERE status IN ('PENDING', 'SUBMITTED');

-- 9. v3_pos_signers, v3_signer_audit_log, v3_partner_receive_policies
CREATE TABLE IF NOT EXISTS v3_pos_signers (
  tenant_id VARCHAR(64) NOT NULL,
  signer_address VARCHAR(42) NOT NULL,
  encrypted_private_key TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  daily_limit INTEGER NOT NULL DEFAULT 50 CHECK (daily_limit > 0),
  status VARCHAR(16) NOT NULL CHECK (status IN ('ACTIVE', 'REVOKED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  rotated_at TIMESTAMPTZ,
  PRIMARY KEY (tenant_id, signer_address)
);

CREATE TABLE IF NOT EXISTS v3_signer_audit_log (
  id BIGSERIAL PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL,
  signer_address VARCHAR(42) NOT NULL,
  op_type VARCHAR(32) NOT NULL,
  target_id VARCHAR(256) NOT NULL,
  tx_hash VARCHAR(66),
  outcome VARCHAR(32) NOT NULL,
  client_ip_hash VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_v3_signer_audit_daily
  ON v3_signer_audit_log (tenant_id, signer_address, created_at DESC);

CREATE TABLE IF NOT EXISTS v3_partner_receive_policies (
  tenant_id VARCHAR(64) NOT NULL,
  partner_address VARCHAR(42) NOT NULL,
  allowed_modes TEXT[] NOT NULL DEFAULT ARRAY['VERIFIED']::TEXT[],
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, partner_address)
);

-- 10. v3_indexed_blocks (reorg detection)
CREATE TABLE IF NOT EXISTS v3_indexed_blocks (
  chain_id BIGINT NOT NULL,
  contract_address VARCHAR(42) NOT NULL,
  block_number BIGINT NOT NULL,
  block_hash VARCHAR(66) NOT NULL,
  parent_hash VARCHAR(66) NOT NULL,
  PRIMARY KEY (chain_id, contract_address, block_number)
);
