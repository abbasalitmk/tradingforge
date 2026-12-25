-- The US engine writes engine 'us' and ledger 'us_paper' / 'us_live', which 0017
-- never allowed here: every US audit row was refused. No row is changed.
ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_engine_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_engine_check
  CHECK (engine IS NULL OR engine IN ('equity','fno','us','commodities','system'));

ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_ledger_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_ledger_check
  CHECK (ledger IS NULL OR ledger IN
    ('equity_paper','equity_live','fno_paper','fno_live','us_paper','us_live','mcx_paper','mcx_live'));
