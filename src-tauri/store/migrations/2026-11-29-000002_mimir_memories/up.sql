-- Mímir's memories: short notes about the owner that every chat shares
-- (Spec: MIM-9).
CREATE TABLE mimir_memories (
  id TEXT PRIMARY KEY NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
