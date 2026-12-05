/**
 * The contract between the app and the Rust store (src-tauri/store): the
 * zod schemas (src/lib/schema.ts) and the serde types (model.rs) describe
 * the same JSON.
 *
 * - Every built-in template survives the schema unchanged, so a program
 *   saved as JSON comes back as exactly the program that was saved.
 * - What the app sends (every built-in as a program, every chat kind and
 *   role, a session, a record) is pinned in wire.json, and every enum's
 *   values in enums.json. The Rust tests decode both into the strict serde
 *   types (`wire_fixture_decodes_and_round_trips`, `enums_match_the_app`).
 *   A change to either side that the other would refuse fails one suite.
 *   Regenerate after a deliberate change: UPDATE_FIXTURES=1 bun test scripts/store.test.ts
 * - The snapshot reader keeps every readable row and names the rest.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { seedExercises } from "../src/lib/seed";
import { firstPrograms } from "../src/db/first-programs";
import {
  AuthorSchema,
  CategorySchema,
  DocKindSchema,
  DocStatusSchema,
  ValueFlagSchema,
  ChatItemSchema,
  ChatMessageSchema,
  GearIdSchema,
  LevelSchema,
  MetricSchema,
  parseAs,
  parseJsonAs,
  PerSideSchema,
  PlanSchema,
  GoalMeasureSchema,
  PRKindSchema,
  SetIdSchema,
  SideSchema,
  TemplateSchema,
} from "../src/lib/schema";
import { calendarWire, chatRowWire, chatWire, documentWire, goalWire, memoryWire, exerciseWire, programWire, prWire, sessionWire, thesisWire } from "../src/db/rust";
import { readDataBlob, readSnapshot } from "../src/db/read";
import type { CalendarEntry, Chat, ChatItem, ChatMessage, Exercise, LibraryDocument, Memory, Session, ThesisVersion, WeeklyGoal } from "../src/types";
import { must } from "./must";

/** A value as it comes back from JSON: undefined fields gone. */
const json = (v: unknown): unknown => {
  const parsed = parseJsonAs(z.unknown(), JSON.stringify(v), "value");
  if (!parsed.ok) throw new Error(parsed.problems.join("; "));
  return parsed.value;
};

const FIXTURES = join(import.meta.dir, "..", "src-tauri", "store", "tests", "fixtures");
function pinned(name: string, value: unknown): void {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const path = join(FIXTURES, name);
  if (process.env["UPDATE_FIXTURES"] === "1") writeFileSync(path, text);
  expect(readFileSync(path, "utf8")).toBe(text);
}

describe("templates as stored", () => {
  test("every built-in round-trips through the schema", () => {
    for (const t of firstPrograms()) {
      const back = parseAs(TemplateSchema, json(t), t.id);
      expect(back.ok ? [] : back.problems).toEqual([]);
      if (back.ok) expect(json(back.value)).toEqual(json(t));
    }
  });

  test("a coerced, unknown or extra value is refused, with its path", () => {
    const first = must(firstPrograms()[0]);
    const raw = json(first);
    const bad = typeof raw === "object" && raw !== null ? { ...raw, level: "expert", interval: { work: 20 } } : raw;
    const r = parseAs(TemplateSchema, bad, "t");
    expect(r.ok).toBe(false);
    const problems = r.ok ? [] : r.problems.join("\n");
    expect(problems).toContain("t.level");
    expect(problems).toContain("interval");
  });
});

const session: Session = {
  id: "s1",
  name: "Varg 18",
  date: "2026-11-17T08:00:00.000Z",
  finishedAt: "2026-11-17T08:18:00.000Z",
  templateId: "tpl-varg-18",
  program: must(firstPrograms().find((t) => t.id === "tpl-varg-18")),
  heartRate: { avg: 142, max: 171, every: 5, trace: [120, 150], recovery: { start: 168, after60: 131 } },
  entries: [{ id: "e1", exerciseId: "ex-push-up", sets: [{ id: "w1", reps: 20, done: true }, { id: "w2", weight: 60, reps: 5, rpe: 8, done: false }, { id: "w3", weight: 60, reps: 3, done: true, target: { weight: 60, reps: 5 }, note: "stalled at 3" }, { id: "w4", done: false, target: { seconds: 60 }, note: "no rack free" }] }],
};
const emomTpl = must(firstPrograms().find((t) => t.plan.kind === "emom"));
const items: ChatItem[] = [
  { kind: "user", text: "Build me a circuit" },
  { kind: "mimir", text: "Building it." },
  { kind: "error", text: "Stopped after 10 steps" },
  { kind: "pick", templateId: "tpl-varg-18", why: "Fresh legs." },
  { kind: "query", tool: "get_history", label: "Read the Saga · 42 days" },
  { kind: "exercise", exerciseId: "ex-mimir-skierg" },
  { kind: "memory", memoryId: "memory-1", text: "Left knee: no jumps", forgot: false },
  { kind: "thesis", versionId: "thesis-1" },
  { kind: "goal", goalId: "goal-1" },
  { kind: "program", template: { ...emomTpl, id: "mimir-x" }, saved: true },
  { kind: "program", template: { ...emomTpl, id: "mimir-y" }, replaces: "mimir-x" },
];
const messages: ChatMessage[] = [
  { role: "system", content: "You are Mímir." },
  { role: "user", content: "What should I train today?" },
  { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "get_history", arguments: "{}" } }], model: "anthropic/claude-sonnet-5.5" },
  { role: "tool", tool_call_id: "c1", content: "{\"days\":42}" },
  { role: "assistant", content: "Varg 18 today." },
];
// An exercise Mímir created: every kind of prop crosses the bridge.
const mimirExercise: Exercise = {
  id: "ex-mimir-skierg",
  name: "SkiErg",
  category: "cardio",
  metric: "time",
  muscles: ["lats"],
  builtIn: false,
  guide: {
    cues: ["Drive the handles down."],
    gear: ["rower"],
    side: "left",
    motion: {
      dur: 1.6,
      knees: [-1, -1],
      elbows: [1, -1],
      keys: [
        { at: 0, hip: [44, 55], lean: 0, feet: [[40, 88], [50, 88]], hands: [[54, 18], [57, 18]], headLean: 2.5, spine: -1, legProjection: 0.5 },
        { at: 1, hip: [44, 55], lean: 0, feet: [[40, 88], [50, 88]], hands: [[54, 18], [57, 18]], headLean: 2.5, spine: -1, legProjection: 0.5 },
      ],
      props: [{ kind: "bar" }, { kind: "ball" }, { kind: "kettlebell" }, { kind: "cable", anchor: [68, 10] }, { kind: "line", from: [68, 6], to: [68, 88] }],
    },
  },
};
const calendar: CalendarEntry[] = [
  { id: "cal-1", date: "2026-11-30", templateId: "tpl-ride-z2-40", note: "Aerobic base flush", createdAt: "2026-11-29T08:00:00.000Z" },
  { id: "cal-2", date: "2026-12-01", templateId: "mimir-tue", createdAt: "2026-11-29T08:00:00.000Z" },
];
const memories: Memory[] = [{ id: "memory-1", text: "Left knee: no jumps", createdAt: "2026-11-29T08:00:00.000Z" }];
const thesis: ThesisVersion[] = [
  { id: "thesis-1", writtenAt: "2026-11-29T08:00:00.000Z", editedBy: "mimir", title: "Engine first", body: "## Principles\n- Zone 2 is rest", reason: "Owner asked" },
  { id: "thesis-2", writtenAt: "2026-11-29T09:00:00.000Z", editedBy: "you", title: "Engine first", body: "## Principles\n- No leg lifting" },
];
// Every measure, a cap and none, a reason and none, and a version that ends the goal.
const goals: WeeklyGoal[] = [
  {
    id: "goal-1", from: "2026-11-30", writtenAt: "2026-12-05T08:00:00.000Z", text: "Volume, no leg strength.", reason: "Owner asked",
    targets: [
      { label: "Strength", measure: { kind: "strength", minSets: 6 }, goal: 3 },
      { label: "Hard", measure: { kind: "hard", zone: 4, minMinutes: 10 }, goal: 3, cap: 4 },
      { label: "Zone 2", measure: { kind: "zoneMinutes", from: 2, to: 2 }, goal: 150 },
      { label: "Workouts", measure: { kind: "workouts", minMinutes: 20 }, goal: 5 },
    ],
  },
  { id: "goal-2", from: "2026-12-07", writtenAt: "2026-12-05T09:00:00.000Z", text: "Holiday: no goal.", targets: [] },
];
const documents: LibraryDocument[] = [
  {
    id: "doc-1", createdAt: "2026-11-29T08:00:00.000Z", documentDate: "2026-11-20", title: "Blood panel", kind: "lab", note: "Annual check",
    filename: "panel.pdf", mediaType: "application/pdf", summary: "Ferritin low.", status: "ready", model: "a/m",
    values: [
      { name: "Ferritin", value: "18", unit: "µg/L", reference: "30-400", flag: "low" },
      { name: "CRP", value: "<5", unit: "mg/L", reference: "", flag: "unknown" },
    ],
  },
  { id: "doc-2", createdAt: "2026-11-29T09:00:00.000Z", title: "Untitled document", kind: "other", filename: "photo.jpg", mediaType: "image/jpeg", values: [], status: "error", error: "HTTP 500" },
];
const chats: Chat[] = [
  { id: "chat-a", title: "", createdAt: "2026-11-27T08:00:00.000Z", answering: false },
  { id: "chat-b", title: "Leg day", createdAt: "2026-11-28T08:00:00.000Z", answering: true },
];

// Every built-in as a program: every plan kind and every optional field
// the content uses crosses the bridge in the fixture.
const wire = json({
  exercises: [...seedExercises().map((e) => exerciseWire({ ...e, deprecated: true })), exerciseWire(mimirExercise)],
  sessions: [sessionWire(session)],
  prs: [prWire({ id: "p", exerciseId: "ex-push-up", kind: "1rm", value: 100.5, reps: 5, date: "2026-11-01", manual: true })],
  programs: [
    ...firstPrograms().map((t) => programWire({ id: t.id, template: t, savedAt: "2026-11-17" })),
    programWire({ id: "mimir-tue", template: { ...emomTpl, id: "mimir-tue" }, savedAt: "2026-11-29", oneOff: true }),
  ],
  calendar: calendar.map(calendarWire),
  thesis: thesis.map(thesisWire),
  goals: goals.map(goalWire),
  documents: documents.map(documentWire),
  mimirChats: chats.map(chatRowWire),
  mimirMemories: memories.map(memoryWire),
  mimirItems: items.map((body, i) => chatWire({ id: `i${i}`, chatId: i < 3 ? "chat-a" : "chat-b", seq: i + 1, body })),
  mimirMessages: messages.map((body, i) => chatWire({ id: `m${i}`, chatId: "chat-a", seq: i + 1, body })),
  problems: [],
});

describe("the bridge", () => {
  test("wire.json, which the Rust tests decode, is what the app sends", () => {
    pinned("wire.json", wire);
  });

  test("enums.json, which the Rust enums must match, lists every value", () => {
    pinned("enums.json", {
      metric: MetricSchema.options,
      category: CategorySchema.options,
      prKind: PRKindSchema.options,
      level: LevelSchema.options,
      intensity: [1, 2, 3],
      side: SideSchema.options,
      perSide: PerSideSchema.options,
      setId: SetIdSchema.options,
      gearId: GearIdSchema.options,
      planKind: PlanSchema.options.map((o) => o.shape.kind.value),
      goalMeasureKind: GoalMeasureSchema.options.map((o) => o.shape.kind.value),
      author: AuthorSchema.options,
      docKind: DocKindSchema.options,
      docStatus: DocStatusSchema.options,
      valueFlag: ValueFlagSchema.options,
    });
  });

  test("the app reads back what it sends", () => {
    const { data, problems } = readSnapshot(wire);
    expect(problems).toEqual([]);
    expect(json(data.sessions)).toEqual(json([session]));
    expect(data.exercises.length).toBe(seedExercises().length + 1);
    expect(data.exercises.find((e) => e.id === mimirExercise.id)).toEqual(mimirExercise);
    expect(data.programs.length).toBe(firstPrograms().length + 1);
    for (const it of items) expect(parseAs(ChatItemSchema, json(it)).ok).toBe(true);
    for (const m of messages) expect(parseAs(ChatMessageSchema, json(m)).ok).toBe(true);
    expect(data.mimir.chats).toEqual(chats);
    expect(data.mimir.memories).toEqual(memories);
    expect(data.calendar).toEqual(calendar);
    expect(data.thesis).toEqual(thesis);
    expect(data.goals).toEqual(goals);
    expect(data.documents).toEqual(documents);
    expect(data.programs.find((p) => p.id === "mimir-tue")?.oneOff).toBe(true);
    expect(data.mimir.items.map((r) => r.chatId)).toEqual(items.map((_, i) => (i < 3 ? "chat-a" : "chat-b")));
  });

  test("a blob from before chats puts its one conversation in the first chat", () => {
    const old = readDataBlob({
      exercises: [],
      sessions: [],
      prs: [],
      mimir: { items: [{ id: "i", seq: 1, body: { kind: "user", text: "hi" } }], messages: [{ id: "m", seq: 1, body: { role: "user", content: "hi" } }] },
    });
    expect(old.problems).toEqual([]);
    expect(old.data.mimir.chats.map((c) => c.id)).toEqual(["chat-first"]);
    expect(old.data.mimir.items[0]?.chatId).toBe("chat-first");
    expect(old.data.mimir.messages[0]?.chatId).toBe("chat-first");
  });

  test("an unreadable row is named; the rest loads", () => {
    const broken = json(wire);
    if (typeof broken !== "object" || broken === null || !("sessions" in broken) || !Array.isArray(broken.sessions)) throw new Error("fixture shape");
    broken.sessions.push({ id: "bad", name: "x", date: "d", entries: [{ id: "e", exerciseId: "x", sets: [{ id: "w", reps: "5", done: true }] }] });
    const { data, problems } = readSnapshot(broken);
    expect(data.sessions.length).toBe(1);
    expect(problems.length).toBe(1);
    expect(problems[0]).toStartWith("sessions[1].entries[0].sets[0].reps:");
  });
});
