/**
 * Reading stored training data with the schemas in lib/schema.ts: the Rust
 * store's snapshot, and the JSON blob the browser backend (and pre-SQLite
 * phones) keep. Row by row, so one unreadable row is a named problem and
 * the rest of the owner's history still loads.
 */
import { z } from "zod";
import type { AppData } from "../types";
import {
  ChatItemEntrySchema,
  CalendarEntrySchema,
  ChatSchema,
  MemorySchema,
  ThesisVersionSchema,
  WeeklyGoalSchema,
  LibraryDocumentSchema,
  ChatMessageEntrySchema,
  ExerciseSchema,
  parseAs,
  PersonalRecordSchema,
  SavedProgramSchema,
  SessionSchema,
  SnapshotSchema,
} from "../lib/schema";
import type { Loaded } from "./persistence";

/** Every row that reads, in order; every one that does not goes into `problems`. */
export function each<S extends z.ZodType>(rows: readonly unknown[], schema: S, path: string, problems: string[]): z.infer<S>[] {
  const out: z.infer<S>[] = [];
  rows.forEach((row, i) => {
    const r = parseAs(schema, row, `${path}[${i}]`);
    if (r.ok) out.push(r.value);
    else problems.push(...r.problems);
  });
  return out;
}

const emptyData = (): AppData => ({ version: 1, exercises: [], sessions: [], prs: [], programs: [], calendar: [], thesis: [], goals: [], documents: [], mimir: { chats: [], memories: [], items: [], messages: [] } });

/** What `store_load` sends: the snapshot, every row read on its own. */
export function readSnapshot(raw: unknown): Loaded {
  const snap = parseAs(SnapshotSchema, raw, "snapshot");
  if (!snap.ok) return { data: emptyData(), problems: snap.problems };
  const s = snap.value;
  const problems = [...s.problems];
  const data: AppData = {
    // The Rust store's migrations already did what the blob's versions do.
    version: 2,
    exercises: each(s.exercises, ExerciseSchema, "exercises", problems),
    sessions: each(s.sessions, SessionSchema, "sessions", problems),
    prs: each(s.prs, PersonalRecordSchema, "prs", problems),
    programs: each(s.programs, SavedProgramSchema, "programs", problems),
    calendar: each(s.calendar, CalendarEntrySchema, "calendar", problems),
    thesis: each(s.thesis, ThesisVersionSchema, "thesis", problems),
    goals: each(s.goals, WeeklyGoalSchema, "goals", problems),
    documents: each(s.documents, LibraryDocumentSchema, "documents", problems),
    mimir: {
      chats: each(s.mimirChats, ChatSchema, "mimirChats", problems),
      memories: each(s.mimirMemories, MemorySchema, "mimirMemories", problems),
      items: each(s.mimirItems, ChatItemEntrySchema, "mimirItems", problems),
      messages: each(s.mimirMessages, ChatMessageEntrySchema, "mimirMessages", problems),
    },
  };
  return { data, problems };
}

/**
 * The JSON blob (AppData as JSON.stringify writes it). Programs and the chat
 * are optional: blobs written before Mímir have neither.
 */
const DataBlobSchema = z.object({
  version: z.int().optional(),
  exercises: z.array(z.unknown()),
  sessions: z.array(z.unknown()),
  prs: z.array(z.unknown()),
  programs: z.array(z.unknown()).optional(),
  calendar: z.array(z.unknown()).optional(),
  thesis: z.array(z.unknown()).optional(),
  goals: z.array(z.unknown()).optional(),
  documents: z.array(z.unknown()).optional(),
  mimir: z
    .object({ chats: z.array(z.unknown()).optional(), memories: z.array(z.unknown()).optional(), items: z.array(z.unknown()), messages: z.array(z.unknown()) })
    .optional(),
});

/** The one conversation a blob held before chats: it becomes the first chat, as in the Rust migration. */
const FIRST_CHAT = "chat-first";
const OldRowSchema = z.strictObject({ id: z.string(), seq: z.number(), body: z.unknown() });
function intoFirstChat(rows: unknown[]): unknown[] {
  return rows.map((row) => {
    const old = parseAs(OldRowSchema, row);
    return old.ok ? { ...old.value, chatId: FIRST_CHAT } : row;
  });
}

export function readDataBlob(raw: unknown): Loaded {
  const blob = parseAs(DataBlobSchema, raw, "data");
  if (!blob.ok) return { data: emptyData(), problems: blob.problems };
  const b = blob.value;
  const problems: string[] = [];
  const data: AppData = {
    version: b.version ?? 1,
    exercises: each(b.exercises, ExerciseSchema, "exercises", problems),
    sessions: each(b.sessions, SessionSchema, "sessions", problems),
    prs: each(b.prs, PersonalRecordSchema, "prs", problems),
    programs: each(b.programs ?? [], SavedProgramSchema, "programs", problems),
    calendar: each(b.calendar ?? [], CalendarEntrySchema, "calendar", problems),
    thesis: each(b.thesis ?? [], ThesisVersionSchema, "thesis", problems),
    goals: each(b.goals ?? [], WeeklyGoalSchema, "goals", problems),
    documents: each(b.documents ?? [], LibraryDocumentSchema, "documents", problems),
    mimir: { chats: [], memories: [], items: [], messages: [] },
  };
  const m = b.mimir;
  if (m !== undefined) {
    const old = m.chats === undefined;
    const items = old ? intoFirstChat(m.items) : m.items;
    const messages = old ? intoFirstChat(m.messages) : m.messages;
    data.mimir = {
      chats: old
        ? items.length + messages.length > 0 ? [{ id: FIRST_CHAT, title: "", createdAt: new Date().toISOString(), answering: false }] : []
        : each(m.chats ?? [], ChatSchema, "mimir.chats", problems),
      memories: each(m.memories ?? [], MemorySchema, "mimir.memories", problems),
      items: each(items, ChatItemEntrySchema, "mimir.items", problems),
      messages: each(messages, ChatMessageEntrySchema, "mimir.messages", problems),
    };
  }
  return { data, problems };
}
