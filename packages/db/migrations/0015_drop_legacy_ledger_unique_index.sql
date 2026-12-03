-- Clean up leftover unique index from any prior 3-engine schema on the same DB.
-- Without dropping this index, concurrent UPSTOX (LIVE) + Shadow PAPER positions on
-- the same instrument would collide on the default `ledger` column value.
-- Active uniqueness is strictly enforced by idx_positions_one_open_per_broker_instrument.

DROP INDEX IF EXISTS idx_positions_one_open_per_ledger_instrument;
