-- Jobs saved before the minimum offer fee existed carried 0 coins,
-- which made offers on them free. Raise them to the current rule:
-- 15 coins with no budget, at least 10 otherwise.
UPDATE "jobs"
SET "lead_fee_coins" = CASE WHEN COALESCE("budget_max", "budget_min", 0) <= 0 THEN 15 ELSE 10 END
WHERE "lead_fee_coins" < 10;
