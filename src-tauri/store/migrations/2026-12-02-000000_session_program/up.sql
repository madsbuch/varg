-- The program exactly as a session started it (a Template as JSON), so a
-- finished session keeps what was done when Mímir later changes or deletes
-- the program. NULL on sessions logged before, and on ones no program started.
ALTER TABLE `sessions` ADD `program` text;
