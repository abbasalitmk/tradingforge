-- Claude review-only verdicts on setups a market-context rule blocked: never
-- traded, saved and graded like refusals so the blocks can be measured.
ALTER TABLE refused_entries DROP CONSTRAINT IF EXISTS refused_entries_reason_check;
ALTER TABLE refused_entries ADD CONSTRAINT refused_entries_reason_check
  CHECK (reason IN ('CLAUDE','AI','RR','OTHER','REVIEW_CONFIRM','REVIEW_OTHER'));
