-- A set's target (what its program prescribed) next to what was done, and
-- the owner's comment on it. NULL where there is none: every set logged
-- before, and sets no program prescribed.
ALTER TABLE `workout_sets` ADD `target_weight` real;
ALTER TABLE `workout_sets` ADD `target_reps` integer;
ALTER TABLE `workout_sets` ADD `target_seconds` integer;
ALTER TABLE `workout_sets` ADD `target_meters` integer;
ALTER TABLE `workout_sets` ADD `note` text;
