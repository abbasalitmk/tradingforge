-- Non-destructive two-engine isolation migration.
-- Allows PAPER (including shadow PAPER while LIVE) and UPSTOX (LIVE) to hold
-- an open position on the same instrument concurrently without DB collision,
-- while still strictly preventing duplicate open positions on the same broker.
-- Zero existing tables or rows are modified; audit_log hash chain stays untouched.

DROP INDEX IF EXISTS idx_positions_one_open_per_instrument;

CREATE UNIQUE INDEX IF NOT EXISTS idx_positions_one_open_per_broker_instrument
  ON positions (broker, instrument_key)
  WHERE state NOT IN ('CLOSED', 'REJECTED', 'CANCELLED');
