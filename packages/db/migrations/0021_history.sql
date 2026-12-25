-- Permanent history of every setup the engines found and what became of it, kept
-- for study. Written in batches, never read by a trading decision, never pruned.
--
-- setup_history: one row per setup (day, engine, ledger, stock, side, strategy, style).
-- history_events: every step in order, for one setup, one trade or one stock.
CREATE TABLE IF NOT EXISTS setup_history (
  key             TEXT PRIMARY KEY,
  day             DATE NOT NULL,
  engine          TEXT NOT NULL CHECK (engine IN ('equity','fno','us')),
  ledger          TEXT NOT NULL CHECK (ledger IN ('PAPER','LIVE')),
  symbol          TEXT NOT NULL,
  instrument_key  TEXT NOT NULL,
  side            TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  strategy_id     TEXT NOT NULL,
  style           TEXT NOT NULL,
  first_seen      TIMESTAMPTZ NOT NULL,
  last_seen       TIMESTAMPTZ NOT NULL,
  seen_count      INTEGER NOT NULL DEFAULT 1,
  -- When the levels below were taken: once the signal held, and again when it first passed every rule.
  anchor_at       TIMESTAMPTZ,
  entry           DOUBLE PRECISION NOT NULL,
  stop            DOUBLE PRECISION NOT NULL,
  target          DOUBLE PRECISION NOT NULL,
  reward_risk     DOUBLE PRECISION,
  quality         DOUBLE PRECISION,
  context         JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- The rules against it at anchor_at, numbers taken out so they can be counted; blockers is the latest full text.
  rules           JSONB NOT NULL DEFAULT '[]'::jsonb,
  blockers        JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- BRIEF (gone before it held), BLOCKED (a rule), PASSED (rules only), REFUSED (AI, Claude, a last check),
  -- ORDERED, UNFILLED, FAILED (broker), OPEN, CLOSED.
  status          TEXT NOT NULL CHECK (status IN ('BRIEF','BLOCKED','PASSED','REFUSED','ORDERED','UNFILLED','FAILED','OPEN','CLOSED')),
  gate            TEXT,
  reason          TEXT,
  position_id     TEXT,
  -- Not traded: what it would have made on the real bars, before charges.
  would_r         DOUBLE PRECISION,
  would_end       TEXT CHECK (would_end IN ('TARGET','STOP','EOD')),
  -- Traded: the real result, after charges.
  result_r        DOUBLE PRECISION,
  net_pnl         DOUBLE PRECISION,
  mfe_r           DOUBLE PRECISION,
  mae_r           DOUBLE PRECISION,
  exit_reason     TEXT,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_setup_history_day ON setup_history (day DESC, first_seen DESC);
CREATE INDEX IF NOT EXISTS idx_setup_history_symbol ON setup_history (symbol, day DESC);
CREATE INDEX IF NOT EXISTS idx_setup_history_position ON setup_history (position_id) WHERE position_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS history_events (
  uid             TEXT PRIMARY KEY,
  at              TIMESTAMPTZ NOT NULL,
  day             DATE NOT NULL,
  engine          TEXT NOT NULL CHECK (engine IN ('equity','fno','us')),
  ledger          TEXT CHECK (ledger IN ('PAPER','LIVE')),
  symbol          TEXT NOT NULL,
  setup_key       TEXT,
  position_id     TEXT,
  kind            TEXT NOT NULL,
  text            TEXT NOT NULL,
  data            JSONB
);
CREATE INDEX IF NOT EXISTS idx_history_events_setup ON history_events (setup_key, at) WHERE setup_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_history_events_position ON history_events (position_id, at) WHERE position_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_history_events_day ON history_events (day, engine, symbol, at);

-- What was already kept before this table: every closed trade and every graded refusal.
INSERT INTO setup_history (key, day, engine, ledger, symbol, instrument_key, side, strategy_id, style, first_seen, last_seen, anchor_at,
  entry, stop, target, quality, context, status, position_id, result_r, net_pnl, mfe_r, mae_r, exit_reason)
SELECT 'trade:' || position_id, (COALESCE(entry_time, recorded_at) AT TIME ZONE 'Asia/Kolkata')::date, engine,
  CASE WHEN ledger LIKE '%live' THEN 'LIVE' ELSE 'PAPER' END, COALESCE(metadata->>'underlying', symbol), instrument_key, side,
  COALESCE(strategy_id, 'manual'), style, COALESCE(entry_time, recorded_at), COALESCE(exit_time, recorded_at), COALESCE(entry_time, recorded_at),
  planned_entry, stop_loss, target, quality, jsonb_build_object('before_history', true, 'tags', metadata->'paperSkipped', 'ai', metadata->'ai'),
  'CLOSED', position_id, r_multiple, net_pnl, mfe_r, mae_r, exit_reason
FROM trade_log WHERE engine IN ('equity','fno')
ON CONFLICT (key) DO NOTHING;

INSERT INTO setup_history (key, day, engine, ledger, symbol, instrument_key, side, strategy_id, style, first_seen, last_seen, anchor_at,
  entry, stop, target, quality, context, status, position_id, result_r, net_pnl, mfe_r, mae_r, exit_reason)
SELECT 'trade:' || position_id, (entry_time AT TIME ZONE 'America/New_York')::date, 'us', mode, symbol, instrument_key, side,
  strategy_id, 'INTRADAY', entry_time, exit_time, entry_time, COALESCE(planned_entry, entry_price), stop_loss, target, quality,
  jsonb_build_object('before_history', true, 'tags', to_jsonb(tags)), 'CLOSED', position_id, r_multiple, net_pnl, mfe_r, mae_r, exit_reason
FROM us_trades
ON CONFLICT (key) DO NOTHING;

INSERT INTO setup_history (key, day, engine, ledger, symbol, instrument_key, side, strategy_id, style, first_seen, last_seen, anchor_at,
  entry, stop, target, context, status, gate, reason, would_r, would_end)
SELECT 'refused:' || id, (at AT TIME ZONE 'Asia/Kolkata')::date, engine, CASE broker WHEN 'UPSTOX' THEN 'LIVE' ELSE 'PAPER' END,
  symbol, instrument_key, side, strategy_id, 'INTRADAY', at, at, at, entry, stop, target, jsonb_build_object('before_history', true),
  CASE WHEN reason LIKE 'REVIEW%' THEN 'BLOCKED' ELSE 'REFUSED' END, CASE WHEN reason LIKE 'REVIEW%' THEN 'RULES' ELSE reason END,
  detail, outcome_r, outcome
FROM refused_entries
ON CONFLICT (key) DO NOTHING;
