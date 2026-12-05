/**
 * The training database in the app: the Rust store (src-tauri/store, SQLite
 * through Diesel), reached over Tauri commands (src-tauri/src/storage.rs).
 *
 * Both directions are strict. Writes send exactly the fields the Rust types
 * declare (Rust refuses any other); the snapshot that comes back is decoded
 * field by field, and anything the store could not read arrives as a
 * problem the app shows in red, never as a quietly missing row.
 */
import { invoke } from "@tauri-apps/api/core";
import type { CalendarEntry, Chat, ChatEntry, ChatItem, LibraryDocument, Memory, ThesisVersion, WeeklyGoal, GoalMeasure, ChatMessage, Exercise, PersonalRecord, SavedProgram, Session } from "../types";
import { readSnapshot } from "./read";
import { freshData, mergeBuiltIns, STORAGE_KEY } from "../lib/store";
import { kvGet } from "../lib/kv";
import type { Loaded, Persistence } from "./persistence";

/* ------------------------------- Writing --------------------------------- */
// Exactly the fields the Rust types declare: the app's objects carry more
// (an exercise's `deprecated` flag is derived, not stored).

export function exerciseWire(e: Exercise) {
  return e.guide
    ? { id: e.id, name: e.name, category: e.category, metric: e.metric, muscles: e.muscles, builtIn: e.builtIn, guide: e.guide }
    : { id: e.id, name: e.name, category: e.category, metric: e.metric, muscles: e.muscles, builtIn: e.builtIn };
}

export function sessionWire(s: Session) {
  return {
    id: s.id,
    name: s.name,
    date: s.date,
    finishedAt: s.finishedAt,
    templateId: s.templateId,
    program: s.program,
    note: s.note,
    heartRate: s.heartRate
      ? {
        avg: s.heartRate.avg,
        max: s.heartRate.max,
        every: s.heartRate.every,
        trace: s.heartRate.trace,
        recovery: s.heartRate.recovery ? { start: s.heartRate.recovery.start, after60: s.heartRate.recovery.after60 } : undefined,
      }
      : undefined,
    entries: s.entries.map((e) => ({
      id: e.id,
      exerciseId: e.exerciseId,
      note: e.note,
      sets: e.sets.map((w) => ({
        id: w.id, weight: w.weight, reps: w.reps, seconds: w.seconds, meters: w.meters, rpe: w.rpe, done: w.done,
        target: w.target ? { weight: w.target.weight, reps: w.target.reps, seconds: w.target.seconds, meters: w.target.meters } : undefined,
        note: w.note,
      })),
    })),
  };
}

export function prWire(p: PersonalRecord) {
  return {
    id: p.id,
    exerciseId: p.exerciseId,
    kind: p.kind,
    value: p.value,
    reps: p.reps,
    date: p.date,
    sessionId: p.sessionId,
    note: p.note,
    manual: p.manual,
  };
}

export function programWire(p: SavedProgram) {
  return { id: p.id, template: p.template, savedAt: p.savedAt, oneOff: p.oneOff === true };
}

export function calendarWire(e: CalendarEntry) {
  return e.note !== undefined
    ? { id: e.id, date: e.date, templateId: e.templateId, note: e.note, createdAt: e.createdAt }
    : { id: e.id, date: e.date, templateId: e.templateId, createdAt: e.createdAt };
}

export function chatWire<T>(row: ChatEntry<T>) {
  return { id: row.id, chatId: row.chatId, seq: row.seq, body: row.body };
}

export function memoryWire(m: Memory) {
  return { id: m.id, text: m.text, createdAt: m.createdAt };
}

export function thesisWire(t: ThesisVersion) {
  return { id: t.id, writtenAt: t.writtenAt, editedBy: t.editedBy, title: t.title, body: t.body, reason: t.reason };
}

function measureWire(m: GoalMeasure) {
  switch (m.kind) {
    case "strength": return { kind: m.kind, minSets: m.minSets };
    case "hard": return { kind: m.kind, zone: m.zone, minMinutes: m.minMinutes };
    case "zoneMinutes": return { kind: m.kind, from: m.from, to: m.to };
    case "workouts": return { kind: m.kind, minMinutes: m.minMinutes };
  }
}

export function goalWire(g: WeeklyGoal) {
  return {
    id: g.id,
    from: g.from,
    writtenAt: g.writtenAt,
    text: g.text,
    targets: g.targets.map((t) => ({ label: t.label, measure: measureWire(t.measure), goal: t.goal, cap: t.cap })),
    reason: g.reason,
  };
}

export function documentWire(d: LibraryDocument) {
  return {
    id: d.id,
    createdAt: d.createdAt,
    documentDate: d.documentDate,
    title: d.title,
    kind: d.kind,
    note: d.note,
    filename: d.filename,
    mediaType: d.mediaType,
    summary: d.summary,
    values: d.values.map((v) => ({ name: v.name, value: v.value, unit: v.unit, reference: v.reference, flag: v.flag })),
    status: d.status,
    error: d.error,
    model: d.model,
  };
}

export function chatRowWire(c: Chat) {
  return { id: c.id, title: c.title, createdAt: c.createdAt, answering: c.answering };
}

export class RustPersistence implements Persistence {
  static async open(): Promise<RustPersistence> {
    await invoke("store_open");
    return new RustPersistence();
  }

  async load(): Promise<Loaded> {
    const raw: unknown = await invoke("store_load");
    const loaded = readSnapshot(raw);
    if (loaded.data.exercises.length === 0 && loaded.problems.length === 0) {
      // A fresh database: seed it, importing the pre-SQLite JSON blob if
      // this phone still has one (it moved into the settings store).
      const legacy = kvGet(STORAGE_KEY);
      const initial = freshData(legacy);
      for (const ex of initial.exercises) await this.saveExercise(ex);
      for (const s of initial.sessions) await this.saveSession(s);
      await this.replacePRs(initial.prs);
      for (const p of initial.programs) await this.saveProgram(p);
      // Read back: the first programs came by migration, not from here.
      return readSnapshot(await invoke("store_load"));
    }
    // Built-ins shipped in an update are not in this phone's database yet.
    const known = new Set(loaded.data.exercises.map((e) => e.id));
    mergeBuiltIns(loaded.data);
    for (const ex of loaded.data.exercises) {
      if (!known.has(ex.id)) await this.saveExercise(ex);
    }
    return loaded;
  }

  async saveExercise(ex: Exercise): Promise<void> {
    await invoke("store_save_exercise", { exercise: exerciseWire(ex) });
  }

  async deleteExercise(id: string): Promise<void> {
    await invoke("store_delete_exercise", { id });
  }

  async saveSession(session: Session): Promise<void> {
    await invoke("store_save_session", { session: sessionWire(session) });
  }

  async deleteSession(id: string): Promise<void> {
    await invoke("store_delete_session", { id });
  }

  async replacePRs(prs: PersonalRecord[]): Promise<void> {
    await invoke("store_replace_prs", { prs: prs.map(prWire) });
  }

  async saveProgram(p: SavedProgram): Promise<void> {
    await invoke("store_save_program", { program: programWire(p) });
  }

  async deleteProgram(id: string): Promise<void> {
    await invoke("store_delete_program", { id });
  }

  async saveCalendarEntry(entry: CalendarEntry): Promise<void> {
    await invoke("store_save_calendar_entry", { entry: calendarWire(entry) });
  }

  async deleteCalendarEntry(id: string): Promise<void> {
    await invoke("store_delete_calendar_entry", { id });
  }

  async saveThesisVersion(version: ThesisVersion): Promise<void> {
    await invoke("store_save_thesis_version", { version: thesisWire(version) });
  }

  async deleteThesisVersion(id: string): Promise<void> {
    await invoke("store_delete_thesis_version", { id });
  }

  async saveGoal(goal: WeeklyGoal): Promise<void> {
    await invoke("store_save_goal", { goal: goalWire(goal) });
  }

  async deleteGoal(id: string): Promise<void> {
    await invoke("store_delete_goal", { id });
  }

  async saveDocument(document: LibraryDocument): Promise<void> {
    await invoke("store_save_document", { document: documentWire(document) });
  }

  async deleteDocument(id: string): Promise<void> {
    await invoke("store_delete_document", { id });
  }

  async saveMemory(memory: Memory): Promise<void> {
    await invoke("store_save_memory", { memory: memoryWire(memory) });
  }

  async deleteMemory(id: string): Promise<void> {
    await invoke("store_delete_memory", { id });
  }

  async saveChat(chat: Chat): Promise<void> {
    await invoke("store_save_chat", { chat: chatRowWire(chat) });
  }

  async deleteChat(id: string): Promise<void> {
    await invoke("store_delete_chat", { id });
  }

  async saveChatItem(row: ChatEntry<ChatItem>): Promise<void> {
    await invoke("store_save_chat_item", { row: chatWire(row) });
  }

  async deleteChatItem(id: string): Promise<void> {
    await invoke("store_delete_chat_item", { id });
  }

  async saveChatMessage(row: ChatEntry<ChatMessage>): Promise<void> {
    await invoke("store_save_chat_message", { row: chatWire(row) });
  }

  async deleteChatMessage(id: string): Promise<void> {
    await invoke("store_delete_chat_message", { id });
  }
}
