-- Migration 001: Initial Schema Baseline
-- Contains full baseline schema for PharmaTree: scans, incidents, units (without serial),
-- unit_events, indexer_state, locks, quotas, sales, and seal_secrets.

CREATE TABLE IF NOT EXISTS scans (
  unit_id VARCHAR(64) PRIMARY KEY,
  scan_count INTEGER NOT NULL DEFAULT 1,
  first_scanned_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  last_scanned_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  source VARCHAR(64) DEFAULT 'web',
  ip_hash VARCHAR(64)
);

CREATE TABLE IF NOT EXISTS incidents (
  incident_id VARCHAR(64) PRIMARY KEY,
  unit_id VARCHAR(64) NOT NULL,
  raw_payload TEXT,
  tier_failed INTEGER NOT NULL,
  reason VARCHAR(64) NOT NULL,
  message TEXT,
  vendor_address VARCHAR(42),
  terminal_id VARCHAR(64),
  latitude NUMERIC(9,6),
  longitude NUMERIC(9,6),
  notes TEXT,
  status VARCHAR(32) DEFAULT 'QUARANTINED',
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  tenant_id VARCHAR(64) DEFAULT 'tenant-demo'
);

CREATE INDEX IF NOT EXISTS idx_incidents_tenant_created ON incidents (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS seal_secrets (
  chain_id BIGINT NOT NULL DEFAULT 11155111,
  contract_address VARCHAR(42) NOT NULL DEFAULT '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc',
  unit_id VARCHAR(64) NOT NULL,
  serial_hash VARCHAR(66) DEFAULT '',
  verifier VARCHAR(128) NOT NULL,
  scheme INTEGER NOT NULL DEFAULT 1,
  state VARCHAR(32) DEFAULT 'SEALED',
  failed_attempts INTEGER DEFAULT 0,
  locked_until TIMESTAMP WITH TIME ZONE,
  consumed_at TIMESTAMP WITH TIME ZONE,
  PRIMARY KEY (chain_id, contract_address, unit_id)
);

CREATE INDEX IF NOT EXISTS idx_seals_chain_contract_unit ON seal_secrets (chain_id, contract_address, unit_id);
CREATE INDEX IF NOT EXISTS idx_seals_chain_contract_serial ON seal_secrets (chain_id, contract_address, serial_hash);

CREATE TABLE IF NOT EXISTS units (
  unit_id VARCHAR(64) PRIMARY KEY,
  contract_address VARCHAR(42) DEFAULT '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc',
  parent_id VARCHAR(64),
  root_id VARCHAR(64),
  level INTEGER,
  manufacturer VARCHAR(42),
  current_owner VARCHAR(42),
  pending_receiver VARCHAR(42),
  status INTEGER,
  quantity NUMERIC,
  metadata TEXT,
  gtin VARCHAR(14),
  lot VARCHAR(32),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS unit_events (
  id SERIAL PRIMARY KEY,
  unit_id VARCHAR(64) NOT NULL,
  contract_address VARCHAR(42) DEFAULT '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc',
  event_name VARCHAR(64) NOT NULL,
  from_address VARCHAR(42),
  to_address VARCHAR(42),
  block_number BIGINT NOT NULL,
  tx_hash VARCHAR(66) NOT NULL,
  timestamp TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS indexer_state (
  key VARCHAR(128) PRIMARY KEY,
  value VARCHAR(256) NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS client_seal_locks (
  lock_key VARCHAR(128) PRIMARY KEY,
  failed_attempts INTEGER NOT NULL DEFAULT 1,
  locked_until TIMESTAMP WITH TIME ZONE,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS seal_attempts (
  chain_id BIGINT NOT NULL,
  contract_address VARCHAR(42) NOT NULL,
  unit_id VARCHAR(64) NOT NULL,
  client_hash VARCHAR(64) NOT NULL,
  failed INTEGER NOT NULL DEFAULT 1,
  locked_until TIMESTAMP WITH TIME ZONE,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  PRIMARY KEY (chain_id, contract_address, unit_id, client_hash)
);

CREATE INDEX IF NOT EXISTS idx_seal_attempts_lookup ON seal_attempts (chain_id, contract_address, unit_id, client_hash);

CREATE TABLE IF NOT EXISTS vendor_daily_quotas (
  quota_key VARCHAR(128) PRIMARY KEY,
  vendor_address VARCHAR(42) NOT NULL,
  tx_count INTEGER NOT NULL DEFAULT 1,
  day_date DATE NOT NULL DEFAULT CURRENT_DATE,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tenant_daily_quotas (
  quota_key VARCHAR(128) PRIMARY KEY,
  tenant_id VARCHAR(64) NOT NULL,
  tx_count INTEGER NOT NULL DEFAULT 1,
  day_date DATE NOT NULL DEFAULT CURRENT_DATE,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tenants (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(128) NOT NULL,
  api_key_hash VARCHAR(64) NOT NULL,
  tier VARCHAR(32) NOT NULL DEFAULT 'starter',
  daily_quota INTEGER NOT NULL DEFAULT 100,
  allowed_vendors TEXT[] DEFAULT ARRAY['*']::TEXT[],
  status VARCHAR(32) NOT NULL DEFAULT 'active',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS used_reset_nonces (
  chain_id BIGINT NOT NULL DEFAULT 11155111,
  contract_address VARCHAR(42) NOT NULL DEFAULT '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc',
  nonce VARCHAR(128) NOT NULL,
  unit_id VARCHAR(64) NOT NULL,
  consumed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  PRIMARY KEY (chain_id, contract_address, nonce)
);

CREATE TABLE IF NOT EXISTS scan_logs (
  unit_id VARCHAR(64) NOT NULL,
  ip_hash VARCHAR(64) NOT NULL,
  scan_date DATE DEFAULT CURRENT_DATE,
  PRIMARY KEY (unit_id, ip_hash, scan_date)
);

CREATE TABLE IF NOT EXISTS sales (
  id BIGSERIAL PRIMARY KEY,
  idempotency_key VARCHAR(128) UNIQUE NOT NULL,
  unit_id VARCHAR(64) NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  tx_hash VARCHAR(128),
  status VARCHAR(32) NOT NULL,
  chain_id BIGINT NOT NULL DEFAULT 11155111,
  contract_address VARCHAR(42) NOT NULL DEFAULT '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc',
  tenant_id VARCHAR(64) NOT NULL DEFAULT 'default',
  payload_hash VARCHAR(64) NOT NULL DEFAULT '',
  lease_expires_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW() + INTERVAL '90 seconds',
  relayer_nonce BIGINT,
  response_payload JSONB,
  error_message TEXT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS one_inflight_sale_per_unit 
ON sales (chain_id, contract_address, unit_id) 
WHERE status IN ('PENDING', 'SUBMITTED');
