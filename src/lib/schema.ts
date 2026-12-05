/**
 * Every shape Varg stores or sends, as a zod schema: the single source of
 * the app's data types (src/types.ts derives them from here) and of their
 * checks. JSON never enters the app untyped: whatever comes from the Rust
 * store, a setting, the network or the model is parsed with one of these
 * (`parseAs`) before any of it is used.
 *
 * Stored shapes are strict objects: an unknown field is an error, never
 * dropped quietly. Nothing coerces: "5" is not 5, 5.5 is not a whole number.
 *
 * The Rust store has the same shapes as serde types
 * (src-tauri/store/src/model.rs, deny_unknown_fields). The two are held
 * together by fixtures both test suites read: scripts/store.test.ts writes
 * what the app sends and every enum's values; the Rust tests decode them.
 */
import { z } from "zod";

/* --------------------------------- Enums --------------------------------- */

export const MetricSchema = z.enum(["weight_reps", "reps", "time", "distance_time"]);
export const CategorySchema = z.enum(["strength", "bodyweight", "cardio", "ruck", "core", "conditioning"]);
export const PRKindSchema = z.enum(["1rm", "weight", "reps", "time", "distance"]);
export const LevelSchema = z.enum(["beginner", "intermediate", "advanced"]);
export const IntensitySchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);
export const SideSchema = z.enum(["left", "right"]);
export const PerSideSchema = z.enum(["leg", "arm"]);
export const SetIdSchema = z.enum(["techno", "jazz-house", "anthems"]);
/** The kit, in the order a card lists it (labels in lib/gear.ts). */
export const GearIdSchema = z.enum([
  "spinBike", "airBike", "rower", "chestStrap", "barbell", "rack", "bench", "kettlebell",
  "carryPair", "sled", "wallBall", "medBall", "pullUpBar", "rings", "dipBars", "band",
  "bandOrPack", "box", "jumpRope", "ruck", "vest", "mat",
]);

const id = z.string().min(1);
const text = z.string();
const label = z.string().min(1);

/* ------------------------------ Animations ------------------------------- */
// An animation Mímir authors for an exercise it creates (exercise-motion.ts
// draws it; motion-check.ts holds it to the rules the built-ins' animations
// are tested against). On the 100×100 stage: contacts at y=88, ground at 90.

export const PointSchema = z.tuple([z.number(), z.number()]);
/** Which way a two-bone limb bends: one branch for the whole loop. */
export const BendSchema = z.union([z.literal(1), z.literal(-1)]);
/** One key pose at a moment of the loop. Feet and hands are [far, near]. */
export const MotionKeySchema = z.strictObject({
  at: z.number().min(0).max(1),
  hip: PointSchema,
  /** Torso lean in degrees: 0 upright, 90 lying forward. */
  lean: z.number().min(-180).max(180),
  feet: z.tuple([PointSchema, PointSchema]),
  hands: z.tuple([PointSchema, PointSchema]),
  headLean: z.number().min(-180).max(180).optional(),
  spine: z.number().min(-10).max(10).optional(),
  legProjection: z.number().min(0).max(1).optional(),
});
/** What the figure holds or works with, drawn the same way in every frame. */
export const MotionPropSchema = z.discriminatedUnion("kind", [
  /** A barbell across the near hand. */
  z.strictObject({ kind: z.literal("bar") }),
  /** A ball held at the near hand. */
  z.strictObject({ kind: z.literal("ball") }),
  /** A kettlebell hanging from the near hand. */
  z.strictObject({ kind: z.literal("kettlebell") }),
  /** A cable or handle line from each hand to a fixed anchor (an erg, a pulley). */
  z.strictObject({ kind: z.literal("cable"), anchor: PointSchema }),
  /** A fixed straight part of a machine or the scenery. */
  z.strictObject({ kind: z.literal("line"), from: PointSchema, to: PointSchema }),
]);
export const MotionSchema = z.strictObject({
  /** Seconds per loop. */
  dur: z.number().min(0.6).max(12),
  knees: z.tuple([BendSchema, BendSchema]),
  elbows: z.tuple([BendSchema, BendSchema]),
  /** In time order, from at 0 to at 1; the last pose is the first, so the loop is seamless. */
  keys: z.array(MotionKeySchema).min(2).max(16),
  props: z.array(MotionPropSchema).max(6),
});

/** What a built-in's library entry says, for an exercise Mímir created: its own animation and cues. */
export const GuideSchema = z.strictObject({
  cues: z.array(label).min(1).max(4),
  gear: z.array(GearIdSchema),
  /** A one-sided exercise: which side the animation draws. */
  side: SideSchema.optional(),
  motion: MotionSchema,
});

/* ----------------------------- Training data ----------------------------- */

export const ExerciseSchema = z.strictObject({
  id,
  name: label,
  category: CategorySchema,
  metric: MetricSchema,
  muscles: z.array(text),
  builtIn: z.boolean(),
  /** An exercise Mímir created: its animation, cues and gear (built-ins have theirs in library.ts). */
  guide: GuideSchema.optional(),
  /**
   * Superseded by a corrected built-in with a different id: kept so old
   * sessions and PRs resolve, never offered. Set by mergeBuiltIns on load,
   * never stored in the database (the browser backend's blob keeps it).
   */
  deprecated: z.boolean().optional(),
});

/** A single logged set. Weights in kg, distances in metres. */
/**
 * What one set is meant to be, as its program prescribes it: the count the
 * exercise's metric measures (reps, seconds or metres), with kg for a
 * weighted lift. One fixed count, never a range.
 */
export const SetTargetSchema = z.strictObject({
  weight: z.number().optional(),
  reps: z.int().optional(),
  seconds: z.int().optional(),
  meters: z.int().optional(),
});

export const WorkoutSetSchema = z.strictObject({
  id,
  weight: z.number().optional(),
  reps: z.int().optional(),
  seconds: z.number().optional(),
  meters: z.number().optional(),
  /** Rate of perceived exertion, 1-10. */
  rpe: z.number().optional(),
  /**
   * Performed work. In a logged session a set is done once it holds what
   * was actually lifted (there is no tick); the players log theirs undone,
   * so their prescribed amounts are never filed as records.
   */
  done: z.boolean(),
  /** What the program prescribed for this set; the fields above are what was done. */
  target: SetTargetSchema.optional(),
  /** The owner's comment on the set: "stalled at 9, left shoulder". */
  note: text.optional(),
});

export const SessionEntrySchema = z.strictObject({
  id,
  exerciseId: id,
  sets: z.array(WorkoutSetSchema),
  note: text.optional(),
});

/** A session's heart rate, from the strap (see lib/hr.ts). */
export const HeartRateSchema = z.strictObject({
  /** bpm, time-weighted. */
  avg: z.number(),
  max: z.number(),
  /** Seconds per trace value. */
  every: z.number(),
  /** Average bpm per `every` seconds from the start; 0 = no reading. */
  trace: z.array(z.number()),
  /**
   * Heart-rate recovery: the strap's bpm when the workout ended and 60 s
   * later (Spec: FRM-5). Missing when the strap had no fresh reading at
   * either moment or the finish screen was left before the minute was up.
   */
  recovery: z.strictObject({ start: z.number(), after60: z.number() }).optional(),
});

/** A personal record. Auto-detected from sessions or entered by hand. */
export const PersonalRecordSchema = z.strictObject({
  id,
  exerciseId: id,
  kind: PRKindSchema,
  /** Canonical unit: kg, reps, seconds, metres. */
  value: z.number(),
  reps: z.int().optional(),
  date: id,
  sessionId: text.optional(),
  note: text.optional(),
  manual: z.boolean(),
});

/* -------------------------------- Templates ------------------------------- */

/** What a workout's music should sound like. */
export const MusicProfileSchema = z.strictObject({
  bpm: z.int(),
  /** Genre and instrumentation tags. */
  style: text,
  /** Mood and story of the workout. */
  theme: text,
  /** Adaptive rides: the song set played unless the owner picks another. */
  set: SetIdSchema.optional(),
  /**
   * Played on a song set: the intensity of the main part. Warm-ups and
   * yoga play Low; default Peak (workout-music.ts).
   */
  energy: IntensitySchema.optional(),
});

/** Kit beyond what the exercises declare (`extra`) and its specifics (`detail`). */
export const TemplateGearSchema = z.strictObject({
  extra: z.array(GearIdSchema).optional(),
  detail: z.partialRecord(GearIdSchema, label).optional(),
});

/**
 * One EMOM station: it owns one whole minute. Exactly one of `reps` or
 * `seconds`, ONE NUMBER PER ROUND, never a range (template-check.ts).
 */
export const EmomStationSchema = z.strictObject({
  exerciseId: id,
  reps: z.array(z.int()).optional(),
  seconds: z.array(z.int()).optional(),
  /** Reps split over two sides: "16 reps · 8 per leg". */
  perSide: PerSideSchema.optional(),
  /** What the station trains, for the details sheet. */
  focus: text.optional(),
});

/** One timed warm-up exercise, run back to back before the first minute. */
export const EmomWarmupSchema = z.strictObject({ exerciseId: id, seconds: z.int() });

/** One timed pose. One-sided poses come as a left step then a right step. */
export const FlowStepSchema = z.strictObject({ exerciseId: id, seconds: z.int(), side: SideSchema.optional() });

/** One leg of a for-time workout; its label states what it logs ("100 pull-ups"). */
export const ForTimeStageSchema = z.strictObject({
  exerciseId: id,
  label,
  reps: z.int().optional(),
  meters: z.int().optional(),
});

/** One block of a ride: ends on `seconds` or `kcal`, exactly one. */
export const RideSegmentSchema = z.strictObject({
  label,
  /** Target power, % of FTP, low to high. */
  ftp: z.tuple([z.number(), z.number()]),
  seconds: z.int().optional(),
  kcal: z.int().optional(),
  /** Target cadence, rpm, low to high. */
  cadence: z.tuple([z.number(), z.number()]).optional(),
  /** Steer by this heart-rate zone (1-5) instead of watts. */
  hrZone: z.int().optional(),
  /** How hard the music drives in this block (adaptive rides). */
  intensity: IntensitySchema.optional(),
});

/**
 * How a workout runs: exactly one kind, which picks the player. The
 * exercises it uses are the ones its plan names (`planExerciseIds`), and
 * the guided kinds' scheme is computed from their numbers (`schemeOf`):
 * nothing is stored twice.
 */
/** One exercise's prescribed sets in a logged plan. */
export const LoggedTargetSchema = z.strictObject({ exerciseId: id, sets: z.array(SetTargetSchema) });

export const PlanSchema = z.discriminatedUnion("kind", [
  /** A guided circuit: every station timed, the same work and rest. */
  z.strictObject({
    kind: z.literal("interval"),
    stations: z.array(id),
    work: z.int(),
    rest: z.int(),
    rounds: z.int(),
    /** Appended to the computed scheme: "90 s a round". */
    note: label.optional(),
  }),
  /** Every minute on the minute, an optional warm-up first. */
  z.strictObject({
    kind: z.literal("emom"),
    /** Seconds each station owns; 60 for a true EMOM. */
    minute: z.int(),
    rounds: z.int(),
    stations: z.array(EmomStationSchema),
    warmup: z.array(EmomWarmupSchema).optional(),
    note: label.optional(),
  }),
  /** Yoga: every pose its own hold, a transition to move between them. */
  z.strictObject({
    kind: z.literal("flow"),
    steps: z.array(FlowStepSchema),
    /** Seconds to move into the next pose; the lead-in is the same. */
    transition: z.int(),
    note: label.optional(),
  }),
  /** A fixed amount of work against the stopwatch, one Done per stage. */
  z.strictObject({
    kind: z.literal("forTime"),
    stages: z.array(ForTimeStageSchema),
    scheme: label,
    /** Typical finishing time, for the library's length filter. */
    estimateMinutes: z.int(),
  }),
  /** The indoor bike, run against live bike data. */
  z.strictObject({
    kind: z.literal("ride"),
    segments: z.array(RideSegmentSchema),
    /** Scored by total time (any kcal block makes it one). */
    race: z.boolean().optional(),
    /** The bike console: no segments, no end. */
    free: z.boolean().optional(),
    scheme: label,
    /** Only when the length is not computable (kcal blocks, free ride). */
    estimateMinutes: z.int().optional(),
  }),
  /** Sets logged by hand: strength work. */
  z.strictObject({
    kind: z.literal("logged"),
    exercises: z.array(id),
    scheme: label,
    estimateMinutes: z.int(),
    /** Each exercise's sets as prescribed, in order: the session starts with them as targets. */
    targets: z.array(LoggedTargetSchema).optional(),
  }),
]);

/** A workout: a built-in (seed.ts) or one Mímir wrote. */
export const TemplateSchema = z.strictObject({
  id,
  name: label,
  /** The badge: "CrossFit Hero", "Mímir". */
  branch: label,
  description: text,
  level: LevelSchema,
  plan: PlanSchema,
  music: MusicProfileSchema,
  gear: TemplateGearSchema.optional(),
});

/* -------------------------------- Sessions -------------------------------- */

export const SessionSchema = z.strictObject({
  id,
  name: text,
  /** ISO timestamp of the start. */
  date: id,
  finishedAt: text.optional(),
  templateId: text.optional(),
  /**
   * The program exactly as it was started, kept with the session: Mímir may
   * change or delete the program later, and what was done stays what was
   * done. Missing on sessions logged before it was kept, and on ones no
   * program started.
   */
  program: TemplateSchema.optional(),
  entries: z.array(SessionEntrySchema),
  note: text.optional(),
  heartRate: HeartRateSchema.optional(),
});

/* --------------------------------- Mímir ---------------------------------- */

/** A program; `oneOff` when it was made for one day and lives on the calendar only (Spec: CAL-4). */
export const SavedProgramSchema = z.strictObject({ id, template: TemplateSchema, savedAt: id, oneOff: z.boolean().optional() });

/** A local day, YYYY-MM-DD. */
export const DaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "a day is YYYY-MM-DD");

/** A workout planned for a day (Spec: CAL-1): the program, and why it is there. */
export const CalendarEntrySchema = z.strictObject({
  id,
  date: DaySchema,
  templateId: id,
  note: label.optional(),
  createdAt: id,
});

export const ToolCallSchema = z.strictObject({
  id,
  type: z.literal("function"),
  function: z.strictObject({ name: id, arguments: text }),
});

/** The model's history, as OpenRouter's chat completions take it. */
export const ChatMessageSchema = z.discriminatedUnion("role", [
  z.strictObject({ role: z.literal("system"), content: text }),
  z.strictObject({ role: z.literal("user"), content: text }),
  z.strictObject({
    role: z.literal("assistant"),
    content: text.nullable(),
    tool_calls: z.array(ToolCallSchema).optional(),
    /** The OpenRouter model that wrote it; never sent back (Spec: counsel.CHT-6). */
    model: id.optional(),
  }),
  z.strictObject({ role: z.literal("tool"), tool_call_id: id, content: text }),
]);

/** What the owner sees in the chat. */
export const ChatItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("user"), text }),
  z.strictObject({ kind: z.literal("mimir"), text }),
  z.strictObject({ kind: z.literal("error"), text }),
  z.strictObject({ kind: z.literal("pick"), templateId: id, why: text }),
  /** An exercise Mímir created or changed (Spec: MIM-7). */
  z.strictObject({ kind: z.literal("exercise"), exerciseId: id }),
  /** Days Mímir put on the calendar (Spec: CAL-2). */
  z.strictObject({ kind: z.literal("calendar"), entryIds: z.array(id).min(1) }),
  /** A memory Mímir saved or forgot (Spec: MIM-11). */
  z.strictObject({ kind: z.literal("memory"), memoryId: id, text, forgot: z.boolean() }),
  /** A version of the training thesis Mímir wrote (Spec: THS-3). */
  z.strictObject({ kind: z.literal("thesis"), versionId: id }),
  /** A version of the weekly goal Mímir wrote (Spec: GOL-4). */
  z.strictObject({ kind: z.literal("goal"), goalId: id }),
  /** Something Mímir read, as a label (Spec: counsel.CHT-4). */
  z.strictObject({ kind: z.literal("query"), tool: id, label: text }),
  z.strictObject({
    kind: z.literal("program"),
    template: TemplateSchema,
    replaces: id.optional(),
    saved: z.boolean().optional(),
  }),
]);

/** A stored chat row: its id, its chat, its place in the order, what it holds. */
export function chatEntrySchema<T extends z.ZodType>(body: T) {
  return z.strictObject({ id, chatId: id, seq: z.int(), body });
}

/**
 * One conversation with Mímir (Spec: counsel.CHT-1). `title` is empty until
 * Mímir names it; `answering` is set while an answer is being written, so one
 * still set at launch was cut off.
 */
/** A note about the owner that every chat shares (Spec: MIM-9). */
export const MemorySchema = z.strictObject({ id, text: label, createdAt: id });

export const ChatSchema = z.strictObject({ id, title: text, createdAt: id, answering: z.boolean() });

/* --------------------------- Thesis and documents -------------------------- */

/** Who wrote a version: Mímir, or the owner by hand. */
export const AuthorSchema = z.enum(["mimir", "you"]);

/**
 * One version of the training thesis (Spec: THS-1): the principles the
 * training follows, in Markdown. Every edit is a new version; the newest
 * is the one followed.
 */
export const ThesisVersionSchema = z.strictObject({
  id,
  writtenAt: id,
  editedBy: AuthorSchema,
  title: label,
  body: text,
  /** Why it changed, in a line: what the owner said, what the data showed. */
  reason: text.optional(),
});

export const DocKindSchema = z.enum(["lab", "imaging", "report", "note", "other"]);
export const DocStatusSchema = z.enum(["pending", "ready", "error"]);
export const ValueFlagSchema = z.enum(["low", "high", "normal", "unknown"]);

/** One measurement read off a document, exactly as printed (Spec: DOC-2). */
export const DocumentValueSchema = z.strictObject({
  name: text,
  /** As printed: "5.4", "<5", "negative". */
  value: text,
  unit: text,
  /** The reference range as printed, "" when none. */
  reference: text,
  flag: ValueFlagSchema,
});

/**
 * A document in the library (Spec: DOC-1): a blood test, a report, a
 * letter. The file itself is a blob (store "documents", key = id); this is
 * what was read off it.
 */
export const LibraryDocumentSchema = z.strictObject({
  id,
  createdAt: id,
  /** The day the document is about (sample taken, report issued), YYYY-MM-DD. */
  documentDate: id.optional(),
  title: label,
  kind: DocKindSchema,
  /** What the owner typed when adding it. */
  note: text.optional(),
  filename: text,
  mediaType: text,
  summary: text.optional(),
  values: z.array(DocumentValueSchema),
  status: DocStatusSchema,
  error: text.optional(),
  /** The model that read it. */
  model: text.optional(),
});
/* ------------------------------ Weekly goals ------------------------------- */

/**
 * What a weekly target counts (Spec: GOL-2): a closed list, each a pure
 * function of what was done (lib/goals.ts), never of what a program is
 * called. Bounds are the goal rules' (goalProblems), not the stored shape's.
 */
export const GoalMeasureSchema = z.discriminatedUnion("kind", [
  /** Workouts with at least `minSets` logged sets of weight × reps exercises. */
  z.strictObject({ kind: z.literal("strength"), minSets: z.int() }),
  /** Workouts with at least `minMinutes` at or above heart-rate zone `zone`. */
  z.strictObject({ kind: z.literal("hard"), zone: z.int(), minMinutes: z.int() }),
  /** Minutes in heart-rate zones `from` to `to`, summed over the week. */
  z.strictObject({ kind: z.literal("zoneMinutes"), from: z.int(), to: z.int() }),
  /** Workouts of at least `minMinutes`. */
  z.strictObject({ kind: z.literal("workouts"), minMinutes: z.int() }),
]);

/** One counter of a weekly goal: "Strength 3", "Zone 2 150 min". */
export const GoalTargetSchema = z.strictObject({
  label,
  measure: GoalMeasureSchema,
  /** At least this many in the week (minutes for zoneMinutes). */
  goal: z.int(),
  /** No more than this many: where too much is the risk. */
  cap: z.int().optional(),
});

/**
 * One version of the weekly goal (Spec: GOL-1): what a week must hold,
 * from the week starting `from` (a Monday). Every change is a new version;
 * a week is held to the newest version written for it or before it.
 */
export const WeeklyGoalSchema = z.strictObject({
  id,
  from: DaySchema,
  writtenAt: id,
  /** The why, in a few lines: what the weeks are for. */
  text,
  /** No targets: no weekly goal from `from` on. */
  targets: z.array(GoalTargetSchema),
  reason: text.optional(),
});

export const ChatItemEntrySchema = chatEntrySchema(ChatItemSchema);
export const ChatMessageEntrySchema = chatEntrySchema(ChatMessageSchema);

/* ------------------------------ The database ------------------------------ */

/**
 * Everything the Rust store sends at launch (`store_load`). Rows it could
 * not read arrive as `problems`; the app shows them in red.
 */
export const SnapshotSchema = z.strictObject({
  exercises: z.array(z.unknown()),
  sessions: z.array(z.unknown()),
  prs: z.array(z.unknown()),
  programs: z.array(z.unknown()),
  calendar: z.array(z.unknown()),
  thesis: z.array(z.unknown()),
  goals: z.array(z.unknown()),
  documents: z.array(z.unknown()),
  mimirChats: z.array(z.unknown()),
  mimirMemories: z.array(z.unknown()),
  mimirItems: z.array(z.unknown()),
  mimirMessages: z.array(z.unknown()),
  problems: z.array(text),
});

/** One setting row, as `kv_all` sends it. */
export const KvRowSchema = z.tuple([text, text]);

/** A cached audio file's description (its bytes travel as base64 alongside). */
export const BlobInfoSchema = z.strictObject({ key: id, title: text, mime: text, createdAt: text });

/* ------------------------------- Reading ---------------------------------- */

export type Parsed<T> = { ok: true; value: T } | { ok: false; problems: string[] };

/** "plan.stations[2]: expected string" — a path a person (or the model) can act on. */
export function describeIssues(error: z.ZodError, root: string): string[] {
  return error.issues.map((i) => {
    const path = i.path.map((p) => (typeof p === "number" ? `[${p}]` : `.${String(p)}`)).join("");
    return `${root}${path}: ${i.message}`;
  });
}

/** Parse `value` as `schema`: the typed value, or every problem with its path. */
export function parseAs<S extends z.ZodType>(schema: S, value: unknown, root = "value"): Parsed<z.infer<S>> {
  const r = schema.safeParse(value);
  return r.success ? { ok: true, value: r.data } : { ok: false, problems: describeIssues(r.error, root) };
}

/** Text into a value, then the value into its type. The only door from JSON text into the app. */
export function parseJsonAs<S extends z.ZodType>(schema: S, text: string, root = "value"): Parsed<z.infer<S>> {
  let value: unknown;
  try {
    // The one door from text to a value (eslint.config.js allows it here only): straight into a schema.
    value = JSON.parse(text);
  } catch (e) {
    return { ok: false, problems: [`${root}: not JSON (${e instanceof Error ? e.message : "unreadable"})`] };
  }
  return parseAs(schema, value, root);
}

/** Parse, or throw with every problem: for values the app itself wrote, where a mismatch is a bug. */
export function mustParse<S extends z.ZodType>(schema: S, value: unknown, root = "value"): z.infer<S> {
  const r = parseAs(schema, value, root);
  if (!r.ok) throw new Error(r.problems.join("; "));
  return r.value;
}
