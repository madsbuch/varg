-- Each conversation with Mímir is a chat of its own (Spec: counsel.CHT-1).
-- `title` is empty until Mímir names the chat; the app then shows its first
-- message. `answering` is set while an answer is being written: still set at
-- launch means the answer was cut off (Spec: counsel.AGT-6).
CREATE TABLE mimir_chats (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  answering BOOLEAN NOT NULL DEFAULT 0
);

-- The one conversation there was becomes the first chat.
ALTER TABLE mimir_items ADD COLUMN chat_id TEXT NOT NULL DEFAULT 'chat-first';
ALTER TABLE mimir_messages ADD COLUMN chat_id TEXT NOT NULL DEFAULT 'chat-first';
INSERT INTO mimir_chats (id, title, created_at, answering)
SELECT 'chat-first', '', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 0
WHERE EXISTS (SELECT 1 FROM mimir_items) OR EXISTS (SELECT 1 FROM mimir_messages);
