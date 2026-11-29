-- The training thesis (Spec: THS-1): every version kept, the newest is the
-- one followed. `edited_by` is "mimir" or "you".
CREATE TABLE thesis_versions (
  id TEXT PRIMARY KEY NOT NULL,
  written_at TEXT NOT NULL,
  edited_by TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  reason TEXT
);

-- The document library (Spec: DOC-1): blood tests, reports. The file's bytes
-- are in `blobs` (store "documents", key = id); this is what was read off it.
-- `values_json` is the measurements, [{name, value, unit, reference, flag}].
CREATE TABLE documents (
  id TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  document_date TEXT,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  note TEXT,
  filename TEXT NOT NULL,
  media_type TEXT NOT NULL,
  summary TEXT,
  values_json TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  model TEXT
);
