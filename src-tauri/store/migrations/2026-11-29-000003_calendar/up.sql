-- The workout calendar (Spec: CAL-1): a workout planned for a day. Mímir
-- plans; the owner can move, remove and add. `template_id` names a program.
CREATE TABLE calendar (
  id TEXT PRIMARY KEY NOT NULL,
  date TEXT NOT NULL,
  template_id TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);

-- A program made for one day (Spec: CAL-4): it lives on the calendar, never
-- in the Hunt's library.
ALTER TABLE programs ADD COLUMN one_off BOOLEAN NOT NULL DEFAULT 0;
