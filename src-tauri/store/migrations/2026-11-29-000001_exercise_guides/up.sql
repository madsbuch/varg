-- An exercise Mímir created carries its own animation, cues and gear
-- (Spec: MIM-7): a Guide as JSON, decoded strictly. Built-ins have theirs
-- in the app's code, so theirs is NULL.
ALTER TABLE exercises ADD COLUMN guide TEXT;
