// Core domain types for Varg. Weights are always kilograms, distances
// always metres — kg or death.
//
// The data types are derived from the zod schemas in lib/schema.ts, where
// each field is documented: one definition, so a type and the check that
// guards it at runtime cannot drift apart.
import type { z } from "zod";
import type {
  CategorySchema,
  ChatItemSchema,
  GuideSchema,
  MotionPropSchema,
  MotionSchema,
  CalendarEntrySchema,
  ChatSchema,
  MemorySchema,
  ThesisVersionSchema,
  WeeklyGoalSchema,
  GoalTargetSchema,
  GoalMeasureSchema,
  LibraryDocumentSchema,
  DocumentValueSchema,
  ChatMessageSchema,
  EmomStationSchema,
  EmomWarmupSchema,
  ExerciseSchema,
  FlowStepSchema,
  ForTimeStageSchema,
  HeartRateSchema,
  IntensitySchema,
  LevelSchema,
  MetricSchema,
  MusicProfileSchema,
  PersonalRecordSchema,
  PlanSchema,
  PRKindSchema,
  RideSegmentSchema,
  SavedProgramSchema,
  SessionEntrySchema,
  SessionSchema,
  SideSchema,
  TemplateGearSchema,
  TemplateSchema,
  ToolCallSchema,
  WorkoutSetSchema,
  SetTargetSchema,
  LoggedTargetSchema,
} from "./lib/schema";

/**
 * How an exercise is measured; this drives which inputs a set shows.
 * weight_reps (barbell), reps (bodyweight), time (holds), distance_time
 * (rucks, runs).
 */
export type Metric = z.infer<typeof MetricSchema>;
export type Category = z.infer<typeof CategorySchema>;
export type Exercise = z.infer<typeof ExerciseSchema>;
export type WorkoutSet = z.infer<typeof WorkoutSetSchema>;
export type SetTarget = z.infer<typeof SetTargetSchema>;
export type LoggedTarget = z.infer<typeof LoggedTargetSchema>;
export type SessionEntry = z.infer<typeof SessionEntrySchema>;
export type Session = z.infer<typeof SessionSchema>;
export type HeartRate = z.infer<typeof HeartRateSchema>;
export type PRKind = z.infer<typeof PRKindSchema>;
export type PersonalRecord = z.infer<typeof PersonalRecordSchema>;

/** Which way a record improves: a bigger number, or a smaller one. */
export type PRDirection = "higher" | "lower";

/**
 * The direction each PR kind improves in, declared exactly once and honoured
 * by every comparison in `lib/prs.ts`.
 *
 * `time` is a *hold*: every time-metric exercise in the app is a plank, a wall
 * sit or a dead hang, so longer wins. A for-time effort (a scored 400 m run)
 * is the opposite and must NOT reuse this kind — it would store the athlete's
 * worst attempt as the record. Give it a new kind here with direction "lower"
 * and map the metric to it in `prKindsFor`; the exhaustive Record and the
 * exhaustive switch make both halves compile errors if you forget.
 */
export const PR_DIRECTION: Record<PRKind, PRDirection> = {
  "1rm": "higher",
  weight: "higher",
  reps: "higher",
  time: "higher",
  distance: "higher",
};

/* -------------------------------- Templates ------------------------------- */

export type Level = z.infer<typeof LevelSchema>;
/** Music intensity: 1 low, 2 mid, 3 peak. */
export type Intensity = z.infer<typeof IntensitySchema>;
export type Side = z.infer<typeof SideSchema>;
export type MusicProfile = z.infer<typeof MusicProfileSchema>;
export type TemplateGear = z.infer<typeof TemplateGearSchema>;
export type EmomStation = z.infer<typeof EmomStationSchema>;
export type EmomWarmup = z.infer<typeof EmomWarmupSchema>;
export type FlowStep = z.infer<typeof FlowStepSchema>;
export type ForTimeStage = z.infer<typeof ForTimeStageSchema>;
export type RideSegment = z.infer<typeof RideSegmentSchema>;

/** How a workout runs: exactly one kind, which picks the player. */
export type Plan = z.infer<typeof PlanSchema>;
export type PlanKind = Plan["kind"];
export type IntervalPlan = Extract<Plan, { kind: "interval" }>;
export type EmomPlan = Extract<Plan, { kind: "emom" }>;
export type FlowPlan = Extract<Plan, { kind: "flow" }>;
export type ForTimePlan = Extract<Plan, { kind: "forTime" }>;
export type RidePlan = Extract<Plan, { kind: "ride" }>;
export type LoggedPlan = Extract<Plan, { kind: "logged" }>;

/** An animation Mímir authored, as data (exercise-motion.ts draws it). */
export type MotionData = z.infer<typeof MotionSchema>;
export type MotionProp = z.infer<typeof MotionPropSchema>;
/** The animation, cues and gear of an exercise Mímir created. */
export type Guide = z.infer<typeof GuideSchema>;

/** A workout: one of the owner's programs. */
export type Template = z.infer<typeof TemplateSchema>;

/* ---------------------------------- Mímir --------------------------------- */

/** A workout planned for a day. */
export type CalendarEntry = z.infer<typeof CalendarEntrySchema>;

/** A program the owner saved from Mímir. Its id is the template's (`mimir-…`). */
export type SavedProgram = z.infer<typeof SavedProgramSchema>;
export type ToolCall = z.infer<typeof ToolCallSchema>;
/** The API history, as OpenRouter's chat completions take it. */
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
/** What the owner sees in the chat. */
export type ChatItem = z.infer<typeof ChatItemSchema>;

/** A stored chat row: its id, its chat, its place in the order, and what it holds. */
export interface ChatEntry<T> {
  id: string;
  chatId: string;
  seq: number;
  body: T;
}

/** One conversation with Mímir. */
export type Chat = z.infer<typeof ChatSchema>;
/** A note about the owner that every chat with Mímir shares. */
export type Memory = z.infer<typeof MemorySchema>;
/** One version of the training thesis. */
export type ThesisVersion = z.infer<typeof ThesisVersionSchema>;
/** One version of the weekly goal, one of its counters, and what that counts. */
export type WeeklyGoal = z.infer<typeof WeeklyGoalSchema>;
export type GoalTarget = z.infer<typeof GoalTargetSchema>;
export type GoalMeasure = z.infer<typeof GoalMeasureSchema>;
/** A document in the library, and one value read off it. */
export type LibraryDocument = z.infer<typeof LibraryDocumentSchema>;
export type DocumentValue = z.infer<typeof DocumentValueSchema>;

/** Every chat with Mímir, and every row of each, flat (rows name their chat). */
export interface MimirChats {
  chats: Chat[];
  memories: Memory[];
  items: ChatEntry<ChatItem>[];
  messages: ChatEntry<ChatMessage>[];
}

/** Everything the app holds in memory; written through to the store. */
export interface AppData {
  version: number;
  exercises: Exercise[];
  sessions: Session[];
  prs: PersonalRecord[];
  /** Programs Mímir wrote with the owner (lib/programs.ts). */
  programs: SavedProgram[];
  /** The workout calendar (lib/calendar.ts). */
  calendar: CalendarEntry[];
  /** Every version of the training thesis, oldest first (lib/thesis.ts). */
  thesis: ThesisVersion[];
  /** Every version of the weekly goal (lib/goals.ts). */
  goals: WeeklyGoal[];
  /** The document library: blood tests, reports (lib/documents.ts). */
  documents: LibraryDocument[];
  /** The conversations with Mímir. */
  mimir: MimirChats;
}
