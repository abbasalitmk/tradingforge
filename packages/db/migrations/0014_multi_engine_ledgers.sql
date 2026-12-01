-- Multi-Engine Isolation: 3 Independent Settings Stores + 6 Partitioned Ledgers
-- + Backward-Compatible SHA-256 audit_log Hash Chain Extension
--
-- 1. Creates dedicated typed settings tables:
--      settings_equity, settings_fno, settings_commodities
-- 2. Adds (engine, ledger) scoping across positions, trade_log, risk_days,
--      ledger_orders, ledger_rejections for the 6 isolated ledgers:
--      equity_paper, equity_live, fno_paper, fno_live, mcx_paper, mcx_live
-- 3. Replaces global idx_positions_one_open_per_instrument with
--      (ledger, instrument_key) so PAPER and LIVE can hold the same instrument
--      concurrently without conflict.
-- 4. Widens trade_log.segment CHECK to include 'MCX'.
-- 5. Drops unused 0001 tables (instruments, candles, signals, orders) and
--      repurposes risk_days with PK (ledger, trade_date).
-- 6. Extends audit_log with nullable ledger/engine columns while keeping
--      verify_audit_chain() 100% backward-compatible for all historical rows.

-- ─────────────────── 1. Three Independent Settings Stores ───────────────────

CREATE TABLE IF NOT EXISTS settings_equity (
  id                       SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  mode                     TEXT NOT NULL DEFAULT 'PAPER' CHECK (mode IN ('PAPER', 'LIVE')),
  is_running               BOOLEAN NOT NULL DEFAULT FALSE,
  status                   TEXT NOT NULL DEFAULT 'STOPPED'
                           CHECK (status IN ('STOPPED', 'RUNNING', 'PAUSED', 'HALTED_DRAWDOWN')),
  armed_until_ms           BIGINT,
  armed_by                 TEXT,
  paper_capital_paise      BIGINT NOT NULL DEFAULT 50000000,
  live_capital_limit_paise BIGINT NOT NULL DEFAULT 10000000,
  risk_per_trade_pct       DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  daily_loss_limit_pct     DOUBLE PRECISION NOT NULL DEFAULT 3.0,
  max_trades_per_day       INTEGER NOT NULL DEFAULT 10,
  max_concurrent_positions INTEGER NOT NULL DEFAULT 4,
  cooldown_after_loss_min  INTEGER NOT NULL DEFAULT 15,
  max_spread_pct           DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  max_slippage_pct         DOUBLE PRECISION NOT NULL DEFAULT 0.3,
  order_type               TEXT NOT NULL DEFAULT 'MARKETABLE_LIMIT'
                           CHECK (order_type IN ('MARKETABLE_LIMIT', 'MARKET')),
  limit_tick_buffer        INTEGER NOT NULL DEFAULT 2,
  session_config           JSONB NOT NULL DEFAULT '{}'::jsonb,
  watchlist                JSONB NOT NULL DEFAULT '[]'::jsonb,
  strategies               JSONB NOT NULL DEFAULT '{}'::jsonb,
  segment_config           JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings_fno (
  id                       SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  mode                     TEXT NOT NULL DEFAULT 'PAPER' CHECK (mode IN ('PAPER', 'LIVE')),
  is_running               BOOLEAN NOT NULL DEFAULT FALSE,
  status                   TEXT NOT NULL DEFAULT 'STOPPED'
                           CHECK (status IN ('STOPPED', 'RUNNING', 'PAUSED', 'HALTED_DRAWDOWN')),
  armed_until_ms           BIGINT,
  armed_by                 TEXT,
  paper_capital_paise      BIGINT NOT NULL DEFAULT 50000000,
  live_capital_limit_paise BIGINT NOT NULL DEFAULT 10000000,
  risk_per_trade_pct       DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  daily_loss_limit_pct     DOUBLE PRECISION NOT NULL DEFAULT 3.0,
  max_trades_per_day       INTEGER NOT NULL DEFAULT 8,
  max_concurrent_positions INTEGER NOT NULL DEFAULT 3,
  cooldown_after_loss_min  INTEGER NOT NULL DEFAULT 15,
  max_spread_pct           DOUBLE PRECISION NOT NULL DEFAULT 3.0,
  max_slippage_pct         DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  order_type               TEXT NOT NULL DEFAULT 'MARKETABLE_LIMIT'
                           CHECK (order_type IN ('MARKETABLE_LIMIT', 'MARKET')),
  limit_tick_buffer        INTEGER NOT NULL DEFAULT 2,
  session_config           JSONB NOT NULL DEFAULT '{}'::jsonb,
  watchlist                JSONB NOT NULL DEFAULT '["NIFTY","BANKNIFTY"]'::jsonb,
  strategies               JSONB NOT NULL DEFAULT '{}'::jsonb,
  segment_config           JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings_commodities (
  id                       SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  mode                     TEXT NOT NULL DEFAULT 'PAPER' CHECK (mode IN ('PAPER', 'LIVE')),
  is_running               BOOLEAN NOT NULL DEFAULT FALSE,
  status                   TEXT NOT NULL DEFAULT 'STOPPED'
                           CHECK (status IN ('STOPPED', 'RUNNING', 'PAUSED', 'HALTED_DRAWDOWN')),
  armed_until_ms           BIGINT,
  armed_by                 TEXT,
  paper_capital_paise      BIGINT NOT NULL DEFAULT 10000000,
  live_capital_limit_paise BIGINT NOT NULL DEFAULT 10000000,
  risk_per_trade_pct       DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  daily_loss_limit_pct     DOUBLE PRECISION NOT NULL DEFAULT 2.5,
  max_trades_per_day       INTEGER NOT NULL DEFAULT 6,
  max_concurrent_positions INTEGER NOT NULL DEFAULT 3,
  cooldown_after_loss_min  INTEGER NOT NULL DEFAULT 60,
  max_spread_pct           DOUBLE PRECISION NOT NULL DEFAULT 1.5,
  max_slippage_pct         DOUBLE PRECISION NOT NULL DEFAULT 0.3,
  order_type               TEXT NOT NULL DEFAULT 'MARKETABLE_LIMIT'
                           CHECK (order_type IN ('MARKETABLE_LIMIT', 'MARKET')),
  limit_tick_buffer        INTEGER NOT NULL DEFAULT 2,
  session_config           JSONB NOT NULL DEFAULT '{}'::jsonb,
  watchlist                JSONB NOT NULL DEFAULT '["GOLDM","SILVERM","CRUDEOILM","NATGASMINI"]'::jsonb,
  strategies               JSONB NOT NULL DEFAULT '{}'::jsonb,
  segment_config           JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO settings_equity (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
INSERT INTO settings_fno (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
INSERT INTO settings_commodities (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ─────────────────── 2. Six-Ledger Partitioning on positions ────────────────

ALTER TABLE positions DROP CONSTRAINT IF EXISTS positions_signal_id_fkey;

ALTER TABLE positions ADD COLUMN IF NOT EXISTS engine TEXT;
ALTER TABLE positions ADD COLUMN IF NOT EXISTS ledger TEXT;

UPDATE positions
SET
  engine = CASE
    WHEN COALESCE(snapshot->>'segment', 'EQ') = 'MCX' THEN 'commodities'
    WHEN COALESCE(snapshot->>'segment', 'EQ') = 'FO' THEN 'fno'
    ELSE 'equity'
  END,
  ledger = CASE
    WHEN COALESCE(snapshot->>'segment', 'EQ') = 'MCX' AND broker = 'UPSTOX' THEN 'mcx_live'
    WHEN COALESCE(snapshot->>'segment', 'EQ') = 'MCX' THEN 'mcx_paper'
    WHEN COALESCE(snapshot->>'segment', 'EQ') = 'FO' AND broker = 'UPSTOX' THEN 'fno_live'
    WHEN COALESCE(snapshot->>'segment', 'EQ') = 'FO' THEN 'fno_paper'
    WHEN broker = 'UPSTOX' THEN 'equity_live'
    ELSE 'equity_paper'
  END
WHERE engine IS NULL OR ledger IS NULL;

ALTER TABLE positions ALTER COLUMN engine SET DEFAULT 'equity';
ALTER TABLE positions ALTER COLUMN ledger SET DEFAULT 'equity_paper';
ALTER TABLE positions ALTER COLUMN engine SET NOT NULL;
ALTER TABLE positions ALTER COLUMN ledger SET NOT NULL;

ALTER TABLE positions DROP CONSTRAINT IF EXISTS chk_positions_engine;
ALTER TABLE positions ADD CONSTRAINT chk_positions_engine
  CHECK (engine IN ('equity', 'fno', 'commodities'));

ALTER TABLE positions DROP CONSTRAINT IF EXISTS chk_positions_ledger;
ALTER TABLE positions ADD CONSTRAINT chk_positions_ledger
  CHECK (ledger IN ('equity_paper', 'equity_live', 'fno_paper', 'fno_live', 'mcx_paper', 'mcx_live'));

-- Drop global single-tenant uniqueness so PAPER and LIVE can hold the same symbol simultaneously.
DROP INDEX IF EXISTS idx_positions_one_open_per_instrument;
CREATE UNIQUE INDEX IF NOT EXISTS idx_positions_one_open_per_ledger_instrument
  ON positions (ledger, instrument_key)
  WHERE state NOT IN ('CLOSED', 'REJECTED', 'CANCELLED');

CREATE INDEX IF NOT EXISTS idx_positions_ledger_state
  ON positions (ledger, state)
  WHERE state NOT IN ('CLOSED', 'REJECTED', 'CANCELLED');

CREATE INDEX IF NOT EXISTS idx_positions_ledger_opened
  ON positions (ledger, opened_at DESC);

-- ─────────────────── 3. Six-Ledger Partitioning on trade_log ────────────────

ALTER TABLE trade_log DROP CONSTRAINT IF EXISTS trade_log_segment_check;
ALTER TABLE trade_log ADD CONSTRAINT trade_log_segment_check
  CHECK (segment IN ('EQ', 'FO', 'MCX'));

ALTER TABLE trade_log ADD COLUMN IF NOT EXISTS engine TEXT;
ALTER TABLE trade_log ADD COLUMN IF NOT EXISTS ledger TEXT;
ALTER TABLE trade_log ADD COLUMN IF NOT EXISTS charges_breakdown JSONB;
ALTER TABLE trade_log ADD COLUMN IF NOT EXISTS qty_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1;

UPDATE trade_log
SET
  engine = CASE
    WHEN segment = 'MCX' THEN 'commodities'
    WHEN segment = 'FO' THEN 'fno'
    ELSE 'equity'
  END,
  ledger = CASE
    WHEN segment = 'MCX' AND mode = 'LIVE' THEN 'mcx_live'
    WHEN segment = 'MCX' THEN 'mcx_paper'
    WHEN segment = 'FO' AND mode = 'LIVE' THEN 'fno_live'
    WHEN segment = 'FO' THEN 'fno_paper'
    WHEN mode = 'LIVE' THEN 'equity_live'
    ELSE 'equity_paper'
  END
WHERE engine IS NULL OR ledger IS NULL;

ALTER TABLE trade_log ALTER COLUMN engine SET DEFAULT 'equity';
ALTER TABLE trade_log ALTER COLUMN ledger SET DEFAULT 'equity_paper';
ALTER TABLE trade_log ALTER COLUMN engine SET NOT NULL;
ALTER TABLE trade_log ALTER COLUMN ledger SET NOT NULL;

ALTER TABLE trade_log DROP CONSTRAINT IF EXISTS chk_trade_log_engine;
ALTER TABLE trade_log ADD CONSTRAINT chk_trade_log_engine
  CHECK (engine IN ('equity', 'fno', 'commodities'));

ALTER TABLE trade_log DROP CONSTRAINT IF EXISTS chk_trade_log_ledger;
ALTER TABLE trade_log ADD CONSTRAINT chk_trade_log_ledger
  CHECK (ledger IN ('equity_paper', 'equity_live', 'fno_paper', 'fno_live', 'mcx_paper', 'mcx_live'));

CREATE INDEX IF NOT EXISTS idx_trade_log_ledger_exit
  ON trade_log (ledger, exit_time DESC);

CREATE INDEX IF NOT EXISTS idx_trade_log_ledger_strategy
  ON trade_log (ledger, strategy_id, exit_time DESC);

-- ─────────────────── 4. Ledger Orders, Rejections & Repurposed risk_days ────

DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS signals;
DROP TABLE IF EXISTS candles;
DROP TABLE IF EXISTS instruments;
DROP TABLE IF EXISTS risk_days;

CREATE TABLE IF NOT EXISTS risk_days (
  ledger             TEXT NOT NULL
                     CHECK (ledger IN ('equity_paper', 'equity_live', 'fno_paper', 'fno_live', 'mcx_paper', 'mcx_live')),
  trade_date         DATE NOT NULL,
  realised_pnl_paise BIGINT NOT NULL DEFAULT 0,
  charges_paise      BIGINT NOT NULL DEFAULT 0,
  orders_count       INTEGER NOT NULL DEFAULT 0,
  trades_count       INTEGER NOT NULL DEFAULT 0,
  consecutive_losses INTEGER NOT NULL DEFAULT 0,
  cooldown_until_ms  BIGINT,
  halted             BOOLEAN NOT NULL DEFAULT FALSE,
  halt_reason        TEXT,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ledger, trade_date)
);

CREATE TABLE IF NOT EXISTS ledger_orders (
  id               TEXT PRIMARY KEY,
  ledger           TEXT NOT NULL
                   CHECK (ledger IN ('equity_paper', 'equity_live', 'fno_paper', 'fno_live', 'mcx_paper', 'mcx_live')),
  engine           TEXT NOT NULL CHECK (engine IN ('equity', 'fno', 'commodities')),
  position_id      TEXT,
  strategy_id      TEXT NOT NULL,
  broker_order_id  TEXT,
  instrument_key   TEXT NOT NULL,
  symbol           TEXT NOT NULL,
  side             TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  order_type       TEXT NOT NULL,
  product          TEXT NOT NULL,
  quantity         INTEGER NOT NULL,
  qty_multiplier   DOUBLE PRECISION NOT NULL DEFAULT 1,
  price_paise      BIGINT NOT NULL DEFAULT 0,
  fill_price_paise BIGINT,
  status           TEXT NOT NULL,
  tag              TEXT,
  charges_paise    BIGINT NOT NULL DEFAULT 0,
  detail           TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ledger_orders_ledger_created
  ON ledger_orders (ledger, created_at DESC);

CREATE TABLE IF NOT EXISTS ledger_rejections (
  id          BIGSERIAL PRIMARY KEY,
  ledger      TEXT NOT NULL
              CHECK (ledger IN ('equity_paper', 'equity_live', 'fno_paper', 'fno_live', 'mcx_paper', 'mcx_live')),
  engine      TEXT NOT NULL CHECK (engine IN ('equity', 'fno', 'commodities')),
  strategy_id TEXT,
  symbol      TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  detail      TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ledger_rejections_ledger_created
  ON ledger_rejections (ledger, created_at DESC);

-- ─────────────────── 5. Backward-Compatible audit_log Extension ─────────────
-- Metadata-only nullable columns: existing rows stay NULL, COALESCE emits '',
-- so SHA-256 preimages remain byte-for-byte identical for all historical rows.

ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS ledger TEXT
  CHECK (ledger IS NULL OR ledger IN ('equity_paper', 'equity_live', 'fno_paper', 'fno_live', 'mcx_paper', 'mcx_live'));
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS engine TEXT
  CHECK (engine IS NULL OR engine IN ('equity', 'fno', 'commodities', 'system'));

CREATE INDEX IF NOT EXISTS idx_audit_ledger ON audit_log (ledger, at DESC) WHERE ledger IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_audit_engine ON audit_log (engine, at DESC) WHERE engine IS NOT NULL;

CREATE OR REPLACE FUNCTION audit_log_chain() RETURNS TRIGGER AS $$
DECLARE
  last_hash TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('audit_log_chain'));
  NEW.seq := nextval(pg_get_serial_sequence('audit_log', 'seq'));
  SELECT hash INTO last_hash FROM audit_log ORDER BY seq DESC LIMIT 1;
  NEW.prev_hash := COALESCE(last_hash, repeat('0', 64));
  NEW.hash := encode(
    sha256(
      convert_to(
        NEW.prev_hash ||
        COALESCE(NEW.at::text, '') || NEW.kind || NEW.actor || NEW.mode ||
        COALESCE(NEW.position_id, '') || COALESCE(NEW.signal_id, '') ||
        NEW.payload::text ||
        COALESCE(NEW.ledger, '') || COALESCE(NEW.engine, ''),
        'UTF8'
      )
    ),
    'hex'
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION verify_audit_chain()
RETURNS TABLE(ok BOOLEAN, checked BIGINT, broken_at BIGINT) AS $$
DECLARE
  r          RECORD;
  expected   TEXT := repeat('0', 64);
  recomputed TEXT;
  n          BIGINT := 0;
BEGIN
  FOR r IN SELECT * FROM audit_log ORDER BY seq ASC LOOP
    recomputed := encode(
      sha256(
        convert_to(
          expected ||
          COALESCE(r.at::text, '') || r.kind || r.actor || r.mode ||
          COALESCE(r.position_id, '') || COALESCE(r.signal_id, '') ||
          r.payload::text ||
          COALESCE(r.ledger, '') || COALESCE(r.engine, ''),
          'UTF8'
        )
      ),
      'hex'
    );
    n := n + 1;
    IF r.prev_hash <> expected OR r.hash <> recomputed THEN
      RETURN QUERY SELECT FALSE, n, r.seq;
      RETURN;
    END IF;
    expected := r.hash;
  END LOOP;
  RETURN QUERY SELECT TRUE, n, NULL::BIGINT;
END;
$$ LANGUAGE plpgsql;
