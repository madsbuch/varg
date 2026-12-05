/**
 * Persistence abstraction. The app keeps working state in memory
 * (AppData in React context) and writes through to a backend:
 *
 *  - the Rust store (SQLite through Diesel, src-tauri/store) in the app
 *  - localStorage when running as a plain web page (vite dev in a browser)
 *
 * Writes are derived by diffing successive AppData snapshots. Store
 * helpers update immutably, so reference equality identifies changes.
 */
import type {
  AppData,
  CalendarEntry,
  Chat,
  ChatEntry,
  Memory,
  ThesisVersion,
  WeeklyGoal,
  LibraryDocument,
  ChatItem,
  ChatMessage,
  Exercise,
  PersonalRecord,
  SavedProgram,
  Session,
} from "../types";

/** What a backend loaded, and every row it could not read (shown in red). */
export interface Loaded {
  data: AppData;
  problems: string[];
}

/**
 * Backends must implement every write non-destructively: upsert what is
 * there, delete only what disappeared. A backend that empties a table
 * before refilling it loses the difference whenever the refill rejects,
 * and a backend need not offer a transaction around the pair.
 */
export interface Persistence {
  load(): Promise<Loaded>;
  saveExercise(ex: Exercise): Promise<void>;
  deleteExercise(id: string): Promise<void>;
  saveSession(session: Session): Promise<void>;
  deleteSession(id: string): Promise<void>;
  replacePRs(prs: PersonalRecord[]): Promise<void>;
  saveProgram(p: SavedProgram): Promise<void>;
  deleteProgram(id: string): Promise<void>;
  saveCalendarEntry(entry: CalendarEntry): Promise<void>;
  deleteCalendarEntry(id: string): Promise<void>;
  saveMemory(memory: Memory): Promise<void>;
  saveThesisVersion(version: ThesisVersion): Promise<void>;
  deleteThesisVersion(id: string): Promise<void>;
  saveGoal(goal: WeeklyGoal): Promise<void>;
  deleteGoal(id: string): Promise<void>;
  saveDocument(document: LibraryDocument): Promise<void>;
  deleteDocument(id: string): Promise<void>;
  deleteMemory(id: string): Promise<void>;
  saveChat(chat: Chat): Promise<void>;
  /** A chat with all its rows, in one go. */
  deleteChat(id: string): Promise<void>;
  saveChatItem(row: ChatEntry<ChatItem>): Promise<void>;
  deleteChatItem(id: string): Promise<void>;
  saveChatMessage(row: ChatEntry<ChatMessage>): Promise<void>;
  deleteChatMessage(id: string): Promise<void>;
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function createPersistence(): Promise<Persistence> {
  if (isTauri()) {
    const { RustPersistence } = await import("./rust");
    return RustPersistence.open();
  }
  const { LocalStoragePersistence } = await import("./local");
  return new LocalStoragePersistence();
}

interface HasId {
  id: string;
}

async function diffById<T extends HasId>(
  prev: T[],
  next: T[],
  save: (item: T) => Promise<void>,
  remove: (id: string) => Promise<void>,
): Promise<void> {
  if (prev === next) return;
  const prevById = new Map(prev.map((x) => [x.id, x]));
  const nextIds = new Set(next.map((x) => x.id));
  for (const p of prev) {
    if (!nextIds.has(p.id)) await remove(p.id);
  }
  for (const n of next) {
    if (prevById.get(n.id) !== n) await save(n);
  }
}

/**
 * PRs are the one list reference equality cannot speak for: recomputePRs
 * rebuilds the whole array on every session edit, so `prev.prs !== next.prs`
 * is true after every logged rep even when not a single record moved.
 * They are flat records, so comparing them by value is cheap and exact.
 */
function samePRs(prev: PersonalRecord[], next: PersonalRecord[]): boolean {
  if (prev.length !== next.length) return false;
  const prevById = new Map(prev.map((p) => [p.id, p]));
  return next.every((n) => {
    const p = prevById.get(n.id);
    if (!p) return false;
    return (
      p.exerciseId === n.exerciseId &&
      p.kind === n.kind &&
      p.value === n.value &&
      p.reps === n.reps &&
      p.date === n.date &&
      p.sessionId === n.sessionId &&
      p.note === n.note &&
      p.manual === n.manual
    );
  });
}

/**
 * Write everything that changed between two snapshots.
 *
 * Rejects on the first failed write. The caller must NOT advance its
 * diff baseline until this resolves — anything already written is
 * idempotent, so the whole diff is safe to replay.
 */
export async function persistDiff(
  p: Persistence,
  prev: AppData,
  next: AppData,
): Promise<void> {
  if (prev === next) return;
  await diffById(prev.exercises, next.exercises, (e) => p.saveExercise(e), (id) => p.deleteExercise(id));
  await diffById(prev.sessions, next.sessions, (s) => p.saveSession(s), (id) => p.deleteSession(id));
  if (prev.prs !== next.prs && !samePRs(prev.prs, next.prs)) await p.replacePRs(next.prs);
  await diffById(prev.programs, next.programs, (x) => p.saveProgram(x), (id) => p.deleteProgram(id));
  // A chat first, so its rows never wait on it; a deleted chat takes its rows with it.
  await diffById(prev.calendar, next.calendar, (x) => p.saveCalendarEntry(x), (id) => p.deleteCalendarEntry(id));
  await diffById(prev.thesis, next.thesis, (x) => p.saveThesisVersion(x), (id) => p.deleteThesisVersion(id));
  await diffById(prev.goals, next.goals, (x) => p.saveGoal(x), (id) => p.deleteGoal(id));
  await diffById(prev.documents, next.documents, (x) => p.saveDocument(x), (id) => p.deleteDocument(id));
  await diffById(prev.mimir.memories, next.mimir.memories, (x) => p.saveMemory(x), (id) => p.deleteMemory(id));
  await diffById(prev.mimir.chats, next.mimir.chats, (x) => p.saveChat(x), (id) => p.deleteChat(id));
  await diffById(prev.mimir.items, next.mimir.items, (x) => p.saveChatItem(x), (id) => p.deleteChatItem(id));
  await diffById(prev.mimir.messages, next.mimir.messages, (x) => p.saveChatMessage(x), (id) => p.deleteChatMessage(id));
}
