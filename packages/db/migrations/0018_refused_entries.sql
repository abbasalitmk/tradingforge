-- Entries that passed every rule and were then refused (Claude, consensus AI,
-- post-AI R:R re-check, sizing/funds), graded later on real bars. Read-mostly
-- study data: outcome columns are filled once, when the outcome is known.
CREATE TABLE IF NOT EXISTS refused_entries (
  id              BIGSERIAL PRIMARY KEY,
  at              TIMESTAMPTZ NOT NULL,
  engine          TEXT NOT NULL CHECK (engine IN ('equity','fno')),
  broker          TEXT NOT NULL CHECK (broker IN ('PAPER','UPSTOX')),
  symbol          TEXT NOT NULL,
  instrument_key  TEXT NOT NULL,
  side            TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  strategy_id     TEXT NOT NULL,
  entry           NUMERIC(14,4) NOT NULL,
  stop            NUMERIC(14,4) NOT NULL,
  target          NUMERIC(14,4) NOT NULL,
  reason          TEXT NOT NULL CHECK (reason IN ('CLAUDE','AI','RR','OTHER')),
  detail          TEXT NOT NULL,
  outcome_r       NUMERIC(8,2),
  outcome         TEXT CHECK (outcome IN ('TARGET','STOP','EOD')),
  settled_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_refused_entries_at ON refused_entries (at DESC);
