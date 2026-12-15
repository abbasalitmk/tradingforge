-- Ensure engine & ledger isolation columns exist on trade_log, positions, and audit_log
-- across fresh and existing databases, and backfill any rows that fell back to the
-- default 'equity_paper' ledger (e.g. LIVE equity trades or F&O trades written before
-- TradeMemory.record() and PositionStore.save() wrote engine/ledger explicitly).

ALTER TABLE trade_log
  ADD COLUMN IF NOT EXISTS engine TEXT NOT NULL DEFAULT 'equity',
  ADD COLUMN IF NOT EXISTS ledger TEXT NOT NULL DEFAULT 'equity_paper';

ALTER TABLE positions
  ADD COLUMN IF NOT EXISTS engine TEXT NOT NULL DEFAULT 'equity',
  ADD COLUMN IF NOT EXISTS ledger TEXT NOT NULL DEFAULT 'equity_paper';

ALTER TABLE audit_log
  ADD COLUMN IF NOT EXISTS engine TEXT,
  ADD COLUMN IF NOT EXISTS ledger TEXT;

-- Backfill trade_log engine & ledger from authoritative (segment, mode).
UPDATE trade_log
SET
  engine = CASE WHEN segment = 'FO' THEN 'fno' ELSE 'equity' END,
  ledger = CASE
    WHEN segment = 'FO' AND mode = 'LIVE' THEN 'fno_live'
    WHEN segment = 'FO' THEN 'fno_paper'
    WHEN mode = 'LIVE' THEN 'equity_live'
    ELSE 'equity_paper'
  END
WHERE
  engine IS DISTINCT FROM (CASE WHEN segment = 'FO' THEN 'fno' ELSE 'equity' END)
  OR ledger IS DISTINCT FROM (CASE
    WHEN segment = 'FO' AND mode = 'LIVE' THEN 'fno_live'
    WHEN segment = 'FO' THEN 'fno_paper'
    WHEN mode = 'LIVE' THEN 'equity_live'
    ELSE 'equity_paper'
  END);

-- Backfill positions engine & ledger from authoritative (snapshot.segment, broker/mode).
UPDATE positions
SET
  engine = CASE WHEN snapshot->>'segment' = 'FO' THEN 'fno' ELSE 'equity' END,
  ledger = CASE
    WHEN snapshot->>'segment' = 'FO' AND (broker = 'UPSTOX' OR mode = 'LIVE') THEN 'fno_live'
    WHEN snapshot->>'segment' = 'FO' THEN 'fno_paper'
    WHEN broker = 'UPSTOX' OR mode = 'LIVE' THEN 'equity_live'
    ELSE 'equity_paper'
  END
WHERE
  engine IS DISTINCT FROM (CASE WHEN snapshot->>'segment' = 'FO' THEN 'fno' ELSE 'equity' END)
  OR ledger IS DISTINCT FROM (CASE
    WHEN snapshot->>'segment' = 'FO' AND (broker = 'UPSTOX' OR mode = 'LIVE') THEN 'fno_live'
    WHEN snapshot->>'segment' = 'FO' THEN 'fno_paper'
    WHEN broker = 'UPSTOX' OR mode = 'LIVE' THEN 'equity_live'
    ELSE 'equity_paper'
  END);

CREATE INDEX IF NOT EXISTS idx_trade_log_ledger ON trade_log (ledger, exit_time DESC);
CREATE INDEX IF NOT EXISTS idx_positions_ledger ON positions (ledger, opened_at DESC);
