-- Migration 003: Safely drop legacy serial column if present
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns 
    WHERE table_name = 'units' AND column_name = 'serial'
  ) THEN
    ALTER TABLE units DROP COLUMN serial;
  END IF;
END $$;
