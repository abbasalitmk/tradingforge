-- US stocks engine (Upstox /v2/us). Kept in its own tables so the Equity/F&O
-- position recovery, ledgers and trade_log segment checks are untouched.
-- Prices and P&L are USD; quantities may be fractional.

CREATE TABLE IF NOT EXISTS us_positions (
  id              TEXT PRIMARY KEY,
  broker          TEXT NOT NULL CHECK (broker IN ('PAPER','UPSTOX')),
  symbol          TEXT NOT NULL,
  instrument_key  TEXT NOT NULL,
  strategy_id     TEXT,
  state           TEXT NOT NULL,
  opened_at       TIMESTAMPTZ NOT NULL,
  closed_at       TIMESTAMPTZ,
  snapshot        JSONB NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_us_positions_open
  ON us_positions (broker, symbol)
  WHERE state NOT IN ('CLOSED','REJECTED','CANCELLED');

CREATE TABLE IF NOT EXISTS us_trades (
  position_id     TEXT PRIMARY KEY,
  broker          TEXT NOT NULL CHECK (broker IN ('PAPER','UPSTOX')),
  mode            TEXT NOT NULL CHECK (mode IN ('PAPER','LIVE')),
  strategy_id     TEXT NOT NULL,
  symbol          TEXT NOT NULL,
  instrument_key  TEXT NOT NULL,
  side            TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  quantity        NUMERIC(20,9) NOT NULL,
  entry_time      TIMESTAMPTZ NOT NULL,
  entry_price     NUMERIC(14,4) NOT NULL,
  planned_entry   NUMERIC(14,4),
  stop_loss       NUMERIC(14,4) NOT NULL,
  target          NUMERIC(14,4) NOT NULL,
  exit_time       TIMESTAMPTZ NOT NULL,
  exit_price      NUMERIC(14,4) NOT NULL,
  exit_reason     TEXT NOT NULL,
  charges         NUMERIC(14,4) NOT NULL DEFAULT 0,
  gross_pnl       NUMERIC(14,4) NOT NULL,
  net_pnl         NUMERIC(14,4) NOT NULL,
  r_multiple      NUMERIC(10,4),
  mae_r           NUMERIC(10,4),
  mfe_r           NUMERIC(10,4),
  quality         INTEGER,
  tags            TEXT[] NOT NULL DEFAULT '{}',
  metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_us_trades_broker_exit ON us_trades (broker, exit_time DESC);
CREATE INDEX IF NOT EXISTS idx_us_trades_strategy ON us_trades (strategy_id, broker);
