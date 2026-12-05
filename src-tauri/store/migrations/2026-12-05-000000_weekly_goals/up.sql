-- Weekly goals (Spec: GOL-1): every version kept. A week is held to the
-- newest version written for it or before it. `week_from` is the Monday it
-- applies from (YYYY-MM-DD); `targets` is the counters as JSON,
-- [{label, measure: {kind, ...}, goal, cap?}].
CREATE TABLE weekly_goals (
  id TEXT PRIMARY KEY NOT NULL,
  week_from TEXT NOT NULL,
  written_at TEXT NOT NULL,
  text TEXT NOT NULL,
  targets TEXT NOT NULL,
  reason TEXT
);
