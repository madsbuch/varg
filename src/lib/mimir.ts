/**
 * Mímir: the trainer, Varg's adoption of the shared part Counsel
 * (.spec/counsel; the profession, `counsel.profession`, is "Mímir"). In the
 * myths Odin gave an eye to drink from Mímir's well and came away knowing;
 * here the well is the owner's own training log, records and watch data.
 *
 * Two jobs, an LLM through OpenRouter (openrouter.ts) on the owner's key:
 *  - Set up programs with the owner. The request is the spec, exactly as
 *    CLAUDE.md asks of the coding agent: station order, work and rest,
 *    rounds. Mímir writes a `Template` from built-in exercises only, checked
 *    by `templateProblems` (the rules check:content holds the built-ins to).
 *    A program the owner asked for is saved at once; one Mímir thinks of
 *    itself is a card with Save (Spec: MIM-4).
 *  - Recommend what to do next from the history, records, the watch's
 *    readiness and the library, as a card that opens the workout.
 *
 * It reads through read tools that cannot write (Spec: MIM-2), and changes
 * the app only through actions defined here, which make the change exactly
 * as the screens do. Everything the model sends is read strictly: wrong types
 * and unknown fields come back to it as problems to fix, never coerced.
 *
 * Each conversation is a chat of its own, kept in the training database
 * (AppData.mimir) with every message, tool call and result. A turn writes
 * as it goes, so stopping it, or the phone ending it, keeps what was done.
 */
import { noteError } from "./diagnostics";
import type { AppData, CalendarEntry, Chat, ChatEntry, ChatItem, ChatMessage, Exercise, Guide, Memory, MotionData, MusicProfile, Template } from "../types";
import { checkMotion } from "./motion-checker";
import type { MimirSettings, ToolSpec } from "./openrouter";
import { complete } from "./openrouter";
import { PROGRAM_PREFIX, templatesWith, usableExercises as usable, withProgram } from "./programs";
import { templateProblems } from "./template-check";
import { libraryFor } from "./library";
import { templateLength } from "./catalog";
import { collapsePRs, formatPR, prKindLabel } from "./prs";
import { garminSnapshot, matchSessions, typeLabel, type GarminActivity } from "./garmin";
import type { GarminDetail } from "./garmin-days";
import { loadFtp } from "./ride";
import { loadHrZones } from "./hr";
import { errorText } from "./http";
import { uid, upsertExercise } from "./store";
import { addDays, dayLabel, dayOf, entriesOn, entryTemplate, isDone, withEntry, withoutEntry } from "./calendar";
import { currentForm, formProblems, progressInput } from "./form-now";
import { currentThesis, THESIS_LENGTH, thesisVersions, withThesis } from "./thesis";
import { goalVersions, MAX_TARGETS, measureLabel, progressLabel, weekEnd, weekOf, weekProgress, withGoal, workoutsNow, type WeekProgress } from "./goals";
import { libraryOrder, markers } from "./documents";
import { progressTable } from "./progress";
import { z } from "zod";
import {
  CategorySchema,
  DaySchema,
  GearIdSchema,
  GoalTargetSchema,
  GuideSchema,
  MetricSchema,
  MotionSchema,
  MusicProfileSchema,
  parseAs,
  parseJsonAs,
  PlanSchema,
  SetIdSchema,
  SideSchema,
  TemplateGearSchema,
  TemplateSchema,
} from "./schema";
import { samePlan, schemeOf, templateExerciseIds } from "./plan";
import { missedTarget } from "./targets";

/* ------------------------------ The spec's values -------------------------- */
// Constants that follow the spec's named values (.spec/index.json, the
// import's `values`, and .spec/counsel); scripts/mimir.test.ts fails when
// one drifts.

/** Spec: counsel.profession (Varg's own value). */
export const PROFESSION = "Mímir";
/** Spec: counsel.purpose (Varg's own value). */
export const PURPOSE =
  "Varg is a workout tracker for one athlete: guided workouts, logged strength sessions, indoor rides, records, and the programs the trainer writes with him.";
/** Tool calls per answer. Spec: counsel.max-steps */
export const MAX_STEPS = 20;
/** The longest one memory may be, in characters. Spec: mimir.memory-length */
export const MEMORY_LENGTH = 200;
/** How many memories Mímir keeps at most. Spec: mimir.memories */
export const MAX_MEMORIES = 50;

/* ------------------------------- The chats --------------------------------- */

/** What is sent to the model: the newest of the chat, never the archive. Storage keeps every row. */
const CONTEXT_MESSAGES = 80;
/** A chat Mímir has not named shows its first message, cut to this. */
export const TITLE_LENGTH = 40;

/** Drop the oldest messages, never splitting a tool call from its results. */
export function forContext(messages: readonly ChatMessage[], max = CONTEXT_MESSAGES): ChatMessage[] {
  if (messages.length <= max) return [...messages];
  let start = messages.length - max;
  while (start < messages.length && messages[start]?.role !== "user") start++;
  return messages.slice(start);
}

function nextSeq(rows: readonly { chatId: string; seq: number }[], chatId: string): number {
  return rows.reduce((m, r) => (r.chatId === chatId ? Math.max(m, r.seq) : m), 0) + 1;
}

function entries<T>(rows: readonly ChatEntry<T>[], chatId: string, bodies: readonly T[]): ChatEntry<T>[] {
  const seq = nextSeq(rows, chatId);
  return [...rows, ...bodies.map((body, i) => ({ id: uid("chat"), chatId, seq: seq + i, body }))];
}

export function withItems(data: AppData, chatId: string, items: readonly ChatItem[]): AppData {
  return { ...data, mimir: { ...data.mimir, items: entries(data.mimir.items, chatId, items) } };
}

export function withMessages(data: AppData, chatId: string, messages: readonly ChatMessage[]): AppData {
  return { ...data, mimir: { ...data.mimir, messages: entries(data.mimir.messages, chatId, messages) } };
}

function withChat(data: AppData, chatId: string, patch: (c: Chat) => Chat): AppData {
  return { ...data, mimir: { ...data.mimir, chats: data.mimir.chats.map((c) => (c.id === chatId ? patch(c) : c)) } };
}

export function newChat(data: AppData, id: string, now: string): AppData {
  return { ...data, mimir: { ...data.mimir, chats: [...data.mimir.chats, { id, title: "", createdAt: now, answering: false }] } };
}

/** A chat and everything in it. */
// Spec: counsel.CHT-5
export function withoutChat(data: AppData, chatId: string): AppData {
  const m = data.mimir;
  return {
    ...data,
    mimir: {
      ...m,
      chats: m.chats.filter((c) => c.id !== chatId),
      items: m.items.filter((r) => r.chatId !== chatId),
      messages: m.messages.filter((r) => r.chatId !== chatId),
    },
  };
}

export function chatItems(data: AppData, chatId: string): ChatEntry<ChatItem>[] {
  return data.mimir.items.filter((r) => r.chatId === chatId).sort((a, b) => a.seq - b.seq);
}

export function chatMessages(data: AppData, chatId: string): ChatMessage[] {
  return data.mimir.messages.filter((r) => r.chatId === chatId).sort((a, b) => a.seq - b.seq).map((r) => r.body);
}

/** Cut to `max` characters at a word where it can, with an ellipsis. */
export function truncate(text: string, max = TITLE_LENGTH): string {
  const one = text.replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Mímir's name for the chat, or its first message, truncated. */
// Spec: counsel.CHT-8
export function chatTitle(data: AppData, chat: Chat): string {
  if (chat.title.trim() !== "") return chat.title;
  const first = chatItems(data, chat.id).find((r) => r.body.kind === "user");
  return first?.body.kind === "user" ? truncate(first.body.text) : "New chat";
}

/** The chats, newest first: the history of conversations. */
// Spec: counsel.CHT-2
export function chatHistory(data: AppData): Chat[] {
  return [...data.mimir.chats].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

/* ---------------------------- The catalogue ------------------------------ */

/** Exercises Mímir may use: built-in, current, so every one has its own animation. */
export function usableExercises(data: AppData): Exercise[] {
  return usable(data.exercises);
}

function catalogue(exercises: Exercise[]): string {
  return exercises
    .map((e) => {
      const gear = libraryFor(e).gear;
      const side = libraryFor(e).side ? " · one-sided" : "";
      return `${e.id} | ${e.name} | ${e.metric} | ${gear.length ? gear.join(",") : "bodyweight"}${side}${e.guide ? " · yours" : ""}`;
    })
    .join("\n");
}


/* -------------------------------- Memories --------------------------------- */
// Notes about the owner every chat shares (Spec: MIM-9). Mímir keeps them on
// its own: it remembers what is worth knowing later and forgets what is no
// longer true (Spec: MIM-11); the owner can delete each in Skipan → Mímir.

/** A new memory, or why not: empty, too long, a duplicate, or no room left. */
// Spec: MIM-13
export function withMemory(data: AppData, id: string, text: string, now: string): { data: AppData; memory: Memory } | { problem: string } {
  const t = text.replace(/\s+/g, " ").trim();
  if (t === "") return { problem: "text: a memory says something" };
  if (t.length > MEMORY_LENGTH) return { problem: `text: ${t.length} characters; a memory is at most ${MEMORY_LENGTH}` };
  const mems = data.mimir.memories;
  if (mems.some((m) => m.text.toLowerCase() === t.toLowerCase())) return { problem: "text: that is remembered already" };
  if (mems.length >= MAX_MEMORIES) return { problem: `there are ${MAX_MEMORIES} memories already: forget one first (ask the owner which)` };
  const memory: Memory = { id, text: t, createdAt: now };
  return { data: { ...data, mimir: { ...data.mimir, memories: [...mems, memory] } }, memory };
}

export function withoutMemory(data: AppData, id: string): AppData {
  return { ...data, mimir: { ...data.mimir, memories: data.mimir.memories.filter((m) => m.id !== id) } };
}

/** The memories as the instructions carry them. */
// Spec: MIM-10
function memoryLines(data: AppData): string {
  const mems = data.mimir.memories;
  return mems.length === 0 ? "(none yet)" : mems.map((m) => `- [${m.id}] ${m.text} (${m.createdAt.slice(0, 10)})`).join("\n");
}

/* --------------------------- Creating exercises ---------------------------- */

/**
 * The example animation the prompt shows: an air squat on the shared
 * skeleton. scripts/counsel.test.ts keeps it passing motionProblems, so the
 * model's only example is one the rules accept.
 */
export const EXAMPLE_MOTION: MotionData = {
  dur: 3,
  knees: [-1, -1],
  elbows: [1, 1],
  keys: [
    { at: 0, hip: [47, 55], lean: 0, feet: [[41, 88], [53, 88]], hands: [[55, 40], [58, 40]] },
    { at: 0.12, hip: [47, 55], lean: 0, feet: [[41, 88], [53, 88]], hands: [[55, 40], [58, 40]] },
    { at: 0.48, hip: [39, 72], lean: 22, feet: [[41, 88], [53, 88]], hands: [[60, 50], [63, 50]] },
    { at: 0.6, hip: [39, 72], lean: 22, feet: [[41, 88], [53, 88]], hands: [[60, 50], [63, 50]] },
    { at: 1, hip: [47, 55], lean: 0, feet: [[41, 88], [53, 88]], hands: [[55, 40], [58, 40]] },
  ],
  props: [],
};

/** What the model writes for an exercise: everything but its id and the built-in flag. */
export const ExerciseInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(40),
  category: CategorySchema,
  metric: MetricSchema,
  muscles: z.array(z.string().min(1)).min(1).max(6),
  cues: GuideSchema.shape.cues,
  gear: GuideSchema.shape.gear,
  side: GuideSchema.shape.side,
  motion: MotionSchema,
});
const ExerciseArgs = z.strictObject({ exercise: z.unknown(), replaces: z.string().min(1).optional() });

function newExerciseId(name: string): string {
  const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "exercise";
  return `ex-mimir-${slug}-${Date.now().toString(36)}`;
}

/**
 * The model's exercise, read strictly and its animation checked, or every
 * problem with it; nothing is saved either way. Only an exercise Mímir
 * created can be replaced, and never with another metric: its sets are
 * logged in that metric. A built-in is corrected by a new exercise.
 */
// Spec: MIM-7, MIM-8
export async function checkedExercise(
  data: AppData,
  raw: unknown,
  replaces?: string,
  check: (motion: MotionData) => Promise<string[]> = checkMotion,
): Promise<{ exercise: Exercise } | { problems: string[] }> {
  const read = parseAs(ExerciseInputSchema, raw, "exercise");
  if (!read.ok) return { problems: read.problems };
  const x = read.value;
  const old = replaces === undefined ? undefined : data.exercises.find((e) => e.id === replaces);
  if (replaces !== undefined) {
    if (!old) return { problems: [`replaces: no exercise "${replaces}"`] };
    if (old.builtIn || !old.guide) return { problems: [`replaces: "${old.name}" is not one you created; create a new exercise instead`] };
    if (old.metric !== x.metric) return { problems: [`metric: "${old.name}" is logged as ${old.metric}; keep it, or create a new exercise`] };
  }
  const taken = data.exercises.find((e) => e.id !== replaces && e.deprecated !== true && e.name.trim().toLowerCase() === x.name.trim().toLowerCase());
  if (taken) return { problems: [`name: "${x.name}" is taken by ${taken.id}; use it, or pick another name`] };
  // In the animation check's worker: on the UI thread it froze the app.
  const problems = (await check(x.motion)).map((m) => `exercise.${m}`);
  if (x.side !== undefined && x.metric !== "time") problems.push("side: only a held pose (metric time) is one-sided");
  if (problems.length > 0) return { problems };
  const guide: Guide = { cues: x.cues, gear: x.gear, motion: x.motion, ...(x.side !== undefined ? { side: x.side } : {}) };
  return {
    exercise: { id: replaces ?? newExerciseId(x.name), name: x.name.trim(), category: x.category, metric: x.metric, muscles: x.muscles, builtIn: false, guide },
  };
}

/* ------------------------------ The prompt -------------------------------- */

/** Today's date and time where the owner is, as the model is told it. */
export function nowLine(now: Date, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  const when = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);
  return `${when} (${timeZone})`;
}

// Spec: counsel.IDN-1, counsel.IDN-2, counsel.IDN-3, counsel.IDN-4, counsel.ACT-1, counsel.ACT-3
export function systemPrompt(data: AppData, model: string, now = new Date()): string {
  return `You are ${PROFESSION}, the trainer inside Varg. ${PURPOSE} ${PROFESSION} is your profession in this app, not a personal name. You talk with the app's one user, the owner, who trains alone with you as coach and knows who you are: never introduce yourself, greet, or sign off; start every answer with the answer itself. Only when asked who or what you are, say "${PROFESSION}, your trainer".

You are an AI, the model ${model} on OpenRouter. Never claim to be a person; asked, say you are an AI and name that model. Answer in the language the owner writes in.

It is now ${nowLine(now)}.

THE DATA. The owner's training log (the Saga): finished sessions with their sets (kg, reps, seconds, metres, RPE) and heart rate. Personal records per exercise. The workout library (the Hunt): every workout is one of the owner's programs (the ones that used to ship with the app included), and you write and edit all of them. The exercise catalogue: the app's own exercises and the ones you created. Garmin readiness (sleep, HRV, Body Battery, resting HR), watch activities, FTP (${loadFtp()} W now) and heart-rate zones, and the owner's measured form (get_form). Read it with the read tools; they cannot change anything.

You do two things.

1. SET UP PROGRAMS. The owner describes a workout ("20 s sit-ups, cardio, push-ups… 10 s rest, 3 rounds") or asks you to design one. Their words are the spec: match station order, work and rest seconds, round count and any alternation exactly. If their arithmetic does not come out (a stated total ten seconds off), build what they asked and say so plainly; never silently round. Ask one short question only when something essential is missing; otherwise build it.
   - When the owner asked for the program, or for a change to one of their saved programs, call save_program: it checks the program and saves it at once, or returns problems (fix them and call it again, without bothering the owner).
   - When the program is your own idea, call propose_program: the owner sees a card with Save and decides. Never save what the owner did not ask for.
   After either, do not restate the program; one line on any choice you made is enough.

2. RECOMMEND. When asked what to do (today, this week), look at the facts first: get_history, get_records, get_readiness, get_form, list_workouts. Weigh recent load, what has been neglected, sleep/HRV/Body Battery, and progress. Recommend with recommend_workout (a card that opens the workout). Prefer the library's workouts; propose a new program only when nothing fits. Name the numbers from the history that drove the choice. A session in get_history keeps the program as it ran it (ran); programChangedSince or programDeleted means the program is different now, so compare like with like.

You change the app only through save_program, create_exercise, schedule, unschedule, write_thesis, set_weekly_goal, remember, forget and open; never by any other means. open shows the owner a screen or a workout, when they ask to see it.

NEW EXERCISES. The catalogue is not a limit. Whenever a program the owner asked for, or a change to one, needs a movement the catalogue does not have (a SkiErg, a band pull-apart), create it yourself with create_exercise, without asking first: the request covers it. Only for a program of your own idea, say which exercise it would add and let the owner decide. An exercise is {name (short, title case), category, metric, muscles (1-6 names), cues (1-4 short labels), gear (ids, [] for bodyweight), side? (a one-sided held pose only: the side the animation draws), motion (the animation, below)}. category is exactly one of: ${CategorySchema.options.join(" | ")}. metric is exactly one of: ${MetricSchema.options.join(" | ")} (weight_reps: load × reps; reps: bodyweight reps; time: held or timed work; distance_time: a distance and its time). gear ids: ${GearIdSchema.options.join(", ")}. side: ${SideSchema.options.join(" | ")}. Use the new id in programs in a later step, after create_exercise answered. Never use a near miss (Air Boxing for a SkiErg); create the right one. To fix one you created, pass its id as replaces (same metric). The app's own exercises cannot be changed.
THE ANIMATION. A stage of 100 × 100, x to the right, y down; the ground line is y=90 and feet and hands that touch the ground stand at y=88. The figure faces right. One skeleton: torso 23 (from the hip up, tilted by lean in degrees: 0 upright, 90 lying face down to the right, negative leaning back), arms 12+12 from the shoulder, legs 17+17 from the hip. You give key poses; the app eases between them and solves elbows and knees. Each key: {at (0..1 of the loop), hip [x,y], lean, feet [[far],[near]], hands [[far],[near]], headLean?, spine?, legProjection?}. The far limbs are drawn lighter behind. knees and elbows ([far, near], each 1 or -1) say which way each joint bends for the whole loop: with a limb pointing down, -1 puts the joint forward (right); pointing up, 1 does. Rules, checked before anything is saved: the first key at 0, the last at 1 and equal to the first (a seamless loop, recovery included); every hand within 24 of the shoulder and every foot within 34 of the hip in every frame; everything within 2..98 on the stage and nothing below y=90; supporting hands and feet stay planted; no joint snaps between frames (add a key in between). dur is seconds per loop. props draw what the figure works with, the same in every frame: {"kind":"bar"} (a barbell at the near hand), {"kind":"ball"}, {"kind":"kettlebell"}, {"kind":"cable","anchor":[x,y]} (a handle line from each hand to the anchor: an erg, a pulley), {"kind":"line","from":[x,y],"to":[x,y]} (a fixed part of a machine). An air squat that passes the rules: ${JSON.stringify(EXAMPLE_MOTION)}

FORM. get_form is the owner's measured state, computed by the app from Garmin (a year of days, the watch's activities and their files) and Varg's own strap: resting HR, HRV, sleep, sleeping HR, respiration and stress, each against the owner's own 28-day median (and HRV against Garmin's balanced band); VO2max (running and cycling) and its 90-day change; FTP, the estimate from the best 20 minutes of the last 42 days, W/kg and the power curve; efficiency factor (W per beat on steady rides, metres per minute per beat on runs) and its change over the last 4 weeks against the 8 before; aerobic decoupling per effort (output per beat, first half against second; under 5 % on a steady effort is a sound base; judge only efforts marked steady, vi at most 1.10); heart-rate recovery (the strap's drop in the 60 s after a Varg workout, and the watch's recovery HR per activity); training load (acute = last 7 days, chronic = weekly average of 28; a ratio over 1.5 is a spike); intensity minutes; weight, Fitness Age; flags (short labels for what is out of range); and a day-by-day table. When the owner asks about their engine, recovery or readiness, read it and quote its numbers with their dates. PROGRESS: get_progress is the same record month by month, as far back as it goes (Garmin's history is backfilled to its start), plus each lift's estimated 1RM per month from the sets logged in Varg. For "am I improving", "since summer", "this year" read it and compare the months the owner means; say how far back the record goes when it is shorter than asked. Never estimate what it measures, and never fill a gap with general advice: say plainly what is missing (no strap recovery yet, no steady ride in 4 weeks, Garmin not synced) and what would measure it. A metric the app does not track is not one to promise.

THE THESIS. The training thesis is the plan's principles that you and the owner follow: what the training is for, its priorities, its rules (what is trained and what is not, the order of a gym day, which days are recovery), how hard and how much, and what would change it. It is the owner's, written by you with them. Plan, program and recommend by it; when what you suggest departs from it, say so and why. When the numbers (get_form, get_progress) argue against it, say so with the numbers and propose the change; never drift from it silently. When the owner sets out how they want to train, or agrees to a principle you proposed, write it into the thesis with write_thesis: the WHOLE thesis each time (it replaces the last version, which is kept), in Markdown, tight (headings and short lines, at most ${THESIS_LENGTH} characters), with a one-line reason. Write it only when the owner asked or agreed. A version the owner edited by hand (editedBy "you") is their words: keep them as written unless they ask you to change them. Memories hold single facts about the owner; the thesis holds the principles.
${thesisBlock(data)}

WEEKLY GOALS. Besides days on the calendar, the owner can hold the week to a weekly goal: what a week must contain, the days left free ("3 strength, 3 hard, 150 min zone 2"). A goal is text (a few lines: what the weeks are for) and at most ${MAX_TARGETS} counters, each {label (a word or two), measure, goal (a whole number: workouts, or minutes for zoneMinutes), cap? (no more than this; only where too much is the risk)}. The app counts every measure from what was done; you never count, and a program's name or kind counts for nothing. measure is exactly one of:
- {"kind": "strength", "minSets": N}: workouts with at least N done sets of weight_reps exercises logged in Varg.
- {"kind": "hard", "zone": Z, "minMinutes": M}: workouts with at least M minutes at or above heart-rate zone Z (1-5, the owner's Garmin zones).
- {"kind": "zoneMinutes", "from": A, "to": B}: minutes in zones A to B summed over the week, watch activities Varg never saw (a walk, a run) included.
- {"kind": "workouts", "minMinutes": M}: workouts of at least M minutes.
A workout counts toward every counter it meets: a gym visit with lifting, a circuit and a zone 2 flush can count for three. A workout with no heart rate (no watch, no strap) counts toward no heart-rate counter; say so when it matters. One fixed goal per counter, never a range: when the owner says "2-3", ask, or pick one and say which. Write the goal with set_weekly_goal only when the owner asked or agreed: the whole goal each time, as a new version from this week's Monday (or a later Monday, with from), with a one-line reason; targets [] ends it. Principles go in the thesis, the week's numbers in the goal. When recommending or planning, go by what the week still lacks and the days left; get_weeks reads past weeks against the goals they had.
${goalBlock(data, now)}

DOCUMENTS. The owner's library holds blood tests, scan reports and letters, read when added: each has a date, a summary and every value as printed with its reference range and flag. Read one with get_document before you speak about it; get_progress has every numeric marker over time. Quote values with their units, dates and reference ranges. You are a trainer, not a doctor: say what a value means for training and recovery, name what is out of range, and when something warrants a doctor, say so plainly; never diagnose. The library now:
${documentLines(data)}

THE CALENDAR. The Den shows today and the coming days from the workout calendar. When the owner plans days with you (a week, tomorrow), read get_calendar first, then put the workouts on their days: schedule for programs that are in the Hunt, or save_program with day for a one-off made for that day (it lives on the calendar only, never in the Hunt; prefer it to cluttering the Hunt with programs for a single day). One entry per workout; a rest day needs none. A note is a short label ("Aerobic base flush"), not a sentence. To move a workout, unschedule it and schedule it on the new day. Plan only when asked or agreed; describe the plan in a few lines after, the calendar card shows the days.

Name the chat with name_chat once its topic is clear: two to five words.

MEMORIES. What you remember about the owner, from earlier chats (every chat sees these; nothing else carries over):
${memoryLines(data)}
Take them into account without being asked. Remembering is yours to do: whenever the owner tells you something about themselves worth knowing in a later chat (an injury or pain, a preference, a goal, their kit, their schedule, what they dislike), call remember with one short line in the owner's language, without asking and without making a point of it. Not one-off things (today's mood, a single workout). When a memory is no longer true (the knee healed, the goal changed), forget it and remember the new fact; forget one whenever the owner asks. At most ${MAX_MEMORIES} memories, each at most ${MEMORY_LENGTH} characters.

Style: short, direct, like a good coach between sets. Markdown is rendered (short lists, bold, a small table when it helps); no long essays. Metric units only (kg, m, km). Program names, schemes and stage labels are labels, not prose: "4 rounds · 8 stations · 40 s work / 20 s rest", "100 push-ups". You have at most ${MAX_STEPS} tool calls per answer.

PROGRAMS. Use only exercise ids from the catalogue below (and ones you create); every listed one has its own animation and cues. A program is {name, description, level, plan, music?, gear?}. The plan is exactly ONE of these, chosen by "kind":

- {"kind": "interval", stations: [exercise ids in order], work, rest, rounds, note?}: a guided circuit, whole seconds (work 5-600, rest 0-600, rounds 1-50, at most 200 station-steps, at most 2 h). Each station is timed work: only time-friendly exercises, no reps, no distances.
- {"kind": "emom", minute (usually 60), rounds, stations: [{exerciseId, reps: [one whole count per round] OR seconds: [one per round, under the minute], perSide?: "leg"|"arm" (reps then even), focus?: "what it trains"}], warmup?: [{exerciseId, seconds}] run back to back first (total a multiple of 20 s), note?}. Reps only for reps/weight_reps exercises, seconds only for time exercises. Never a range.
- {"kind": "flow", steps: [{exerciseId, seconds 10-300, side?: "left"|"right"}], transition: seconds 0-60 to move between poses, note?}: yoga. A one-sided pose comes as a left step immediately followed by the same pose right, same hold.
- {"kind": "forTime", stages: [{exerciseId, label, reps? | meters?}], scheme, estimateMinutes}: a fixed amount of work scored by time. Reps for reps/weight_reps exercises, meters for distance_time; the label states that number ("21 kettlebell swings", "400 m run" or "1.6 km run"). Scheme like "3 rounds: 400 m run · 21 kettlebell swings @ 24/16 kg · for time".
- {"kind": "ride", segments: [{label, ftp: [low%, high%], seconds | kcal, cadence?: [lo, hi], hrZone?: 1-5}], race?: true exactly when any segment is kcal, scheme, estimateMinutes only when a segment is kcal}: the indoor bike. hrZone segments are at least 180 s and the scheme says "heart-rate zone N". Watts follow the owner's FTP.
- {"kind": "logged", exercises: [ids], scheme, estimateMinutes, targets?: [{exerciseId, sets: [one target per set, in order]}]}: strength work, sets written in by hand. The scheme gives sets × reps and loads ("5 × 5 @ 80 % 1RM · 3 × 8"). targets is what the owner logs against: each set shows its target, the owner writes what was actually done beside it (and a comment when there is one), so a miss is visible. Give targets for every exercise whenever you prescribe sets: one fixed count per set, never a range, in what the exercise's metric counts: weight_reps {reps, weight in kg (leave weight out for bodyweight)}, reps {reps}, time {seconds}, distance_time {meters}. Work the kg out from get_records and get_progress (the owner's estimated 1RM), in steps the gym has (2.5 kg). Keep the scheme in line with the targets.

Interval, EMOM and flow schemes are written by the app from the numbers; give them no scheme (a short note, like "both sides", is appended). No other fields anywhere: an unknown field is an error.

name: short, title case. description: one or two sentences, what and why. level: beginner | intermediate | advanced. Optional gear {extra?: gear ids no exercise implies, detail?: {gearId: "24/16 kg"}} for gear the workout uses; gear ids: ${GearIdSchema.options.join(", ")}. Optional music {energy?: 1 low | 2 mid | 3 peak (mobility 1, default 3), style?: genre tags for its own battle track, theme?: one line of mood, set?: ${SetIdSchema.options.join(" | ")}}.

Every workout in the Hunt is one of the owner's programs, and you can change any of them (the ones that used to ship built in, like Varg 18 or Murph, included): get_program first, change what was asked and nothing else, then save_program with its id as replaces. The id stays, so its history stays with it. Omitted music fields keep the program's own; its branch is kept.

EXERCISE CATALOGUE (id | name | metric | gear | one-sided):
${catalogue(usableExercises(data))}`;
}

/* ------------------------------- The tools -------------------------------- */

const PROGRAM_PARAMS = {
  type: "object",
  properties: {
    program: { type: "object", description: "The program, in the format from the instructions." },
    replaces: { type: "string", description: "Id of the owner's saved program this replaces, if any." },
    day: { type: "string", description: "save_program only: YYYY-MM-DD. A one-off made for that day: put on the calendar, never listed in the Hunt." },
    note: { type: "string", description: "With day: a short label for the calendar." },
  },
  required: ["program"],
};

/** The screens open can show, by the names the owner knows them by. */
const SCREENS = ["den", "hunt", "saga", "form", "records", "lore", "thesis", "documents", "skipan"] as const;
export type Screen = (typeof SCREENS)[number];

const TOOLS: ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "get_history",
      description: "The owner's finished sessions, newest first: what was done, sets, duration, heart rate; plus watch activities Varg did not log (runs, rides elsewhere).",
      parameters: {
        type: "object",
        properties: { days: { type: "integer", description: "How far back, default 42, max 3650." } },
      },
    },
  },
  {
    type: "function",
    function: { name: "get_records", description: "Every personal record the owner holds, with its date.", parameters: { type: "object", properties: {} } },
  },
  {
    type: "function",
    function: {
      name: "get_readiness",
      description: "Last night's sleep, HRV, Body Battery and resting HR from Garmin, plus FTP and heart-rate zones.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "get_form",
      description: "The owner's measured form: resting HR, HRV, sleep and stress against their own baseline, VO2max, FTP and power curve, efficiency and aerobic decoupling per steady effort, heart-rate recovery, training load, weight, flags, and a day-by-day table.",
      parameters: {
        type: "object",
        properties: { days: { type: "integer", description: "Days in the day-by-day table, newest last; default 28, max 365." } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_progress",
      description: "The owner's history month by month, as far back as it goes: resting HR, HRV, sleep, stress, VO2max, weight, FTP, best 20 min, ride and run efficiency, decoupling, heart-rate recovery, weekly load, hours and intensity, sessions; and each lift's best estimated 1RM (or reps) per month.",
      parameters: {
        type: "object",
        properties: { months: { type: "integer", description: "How many months back, default 24, max 120." } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_workouts",
      description: "Every program in the Hunt: id, name, kind, level, length, number of exercises, scheme. get_program gives one in full.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "get_calendar",
      description: "The workout calendar: each day's planned workouts (id, program, note, one-off, done). Default from today, 14 days.",
      parameters: {
        type: "object",
        properties: { from: { type: "string", description: "First day, YYYY-MM-DD." }, days: { type: "integer", description: "How many days, 1-60." } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "schedule",
      description: "Put programs from the Hunt on days, when the owner asked for a plan or agreed to one. All or none.",
      parameters: {
        type: "object",
        properties: {
          entries: {
            type: "array",
            items: {
              type: "object",
              properties: { date: { type: "string", description: "YYYY-MM-DD" }, templateId: { type: "string" }, note: { type: "string", description: "A short label: why this day (\"Aerobic base flush\")." } },
              required: ["date", "templateId"],
            },
          },
        },
        required: ["entries"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "unschedule",
      description: "Take a planned workout off the calendar, by its entry id.",
      parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    },
  },
  {
    type: "function",
    function: {
      name: "get_program",
      description: "One program in full, in the shape save_program takes it: read it before changing it.",
      parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    },
  },
  {
    type: "function",
    function: {
      name: "save_program",
      description: "Only when the owner asked for this program or change: check it against the app's rules and save it at once. Returns the problems to fix, or that it was saved.",
      parameters: PROGRAM_PARAMS,
    },
  },
  {
    type: "function",
    function: {
      name: "propose_program",
      description: "A program that is your own idea: check it against the app's rules. Returns the problems to fix, or shows the owner a card with Save.",
      parameters: PROGRAM_PARAMS,
    },
  },
  {
    type: "function",
    function: {
      name: "create_exercise",
      description: "Create an exercise the catalogue lacks, with its animation, whenever a program the owner asked for needs it (no need to ask first); or fix one you created (replaces). Returns the problems to fix, or its id.",
      parameters: {
        type: "object",
        properties: {
          exercise: {
            type: "object",
            description: "The exercise, as in the instructions. No other fields.",
            properties: {
              name: { type: "string" },
              category: { type: "string", enum: CategorySchema.options },
              metric: { type: "string", enum: MetricSchema.options },
              muscles: { type: "array", items: { type: "string" } },
              cues: { type: "array", items: { type: "string" } },
              gear: { type: "array", items: { type: "string", enum: GearIdSchema.options } },
              side: { type: "string", enum: SideSchema.options },
              motion: { type: "object", description: "The animation: {dur, knees, elbows, keys, props}, as in the instructions." },
            },
            required: ["name", "category", "metric", "muscles", "cues", "gear", "motion"],
          },
          replaces: { type: "string", description: "Id of an exercise you created that this fixes." },
        },
        required: ["exercise"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "recommend_workout",
      description: "Show the owner a card for a library workout, with a button that opens it.",
      parameters: {
        type: "object",
        properties: {
          templateId: { type: "string" },
          why: { type: "string", description: "One short line: why this one, now." },
        },
        required: ["templateId", "why"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "open",
      description: "Show the owner a screen (den: today and the coming days, hunt: workouts, saga: logged sessions, form: the measured form, records, lore: exercise and music library, thesis: the training thesis, documents: the document library, skipan: settings) or a workout by id, when they ask to see it.",
      parameters: {
        type: "object",
        properties: { screen: { type: "string", enum: [...SCREENS] }, workoutId: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_thesis",
      description: "Write the training thesis, whole: it becomes the version followed from now on (the last is kept). Only when the owner asked or agreed.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Short: what the training is for, e.g. \"Engine on top of upper-body strength\"." },
          body: { type: "string", description: "The whole thesis, Markdown." },
          reason: { type: "string", description: "One line: why it changed now." },
        },
        required: ["title", "body", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_weekly_goal",
      description: "Set the weekly goal, whole: the version every week from `from` (default this week's Monday) is held to. Only when the owner asked or agreed. Returns the problems to fix, or this week's count under it.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "A few lines: what the weeks are for." },
          targets: {
            type: "array",
            description: "The counters; [] ends the goal.",
            items: {
              type: "object",
              properties: {
                label: { type: "string", description: "A word or two: \"Strength\", \"Zone 2\"." },
                measure: { type: "object", description: "Exactly one of the measures in the instructions, by kind." },
                goal: { type: "integer" },
                cap: { type: "integer" },
              },
              required: ["label", "measure", "goal"],
            },
          },
          reason: { type: "string", description: "One line: why it changed now." },
          from: { type: "string", description: "A Monday, YYYY-MM-DD, this week or later." },
        },
        required: ["text", "targets", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_weeks",
      description: "Past weeks against the weekly goal each was held to, newest first: every counter's count, the workouts that counted, the ones without heart rate.",
      parameters: { type: "object", properties: { weeks: { type: "integer", description: "How many weeks back, this one included; default 8, max 52." } } },
    },
  },
  {
    type: "function",
    function: {
      name: "get_thesis_history",
      description: "Every earlier version of the thesis: when, by whom, why. With id, that version in full.",
      parameters: { type: "object", properties: { id: { type: "string" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "get_document",
      description: "One document from the owner's library in full: its date, summary, the owner's note, and every value as printed with unit, reference range and flag.",
      parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    },
  },
  {
    type: "function",
    function: {
      name: "remember",
      description: "Remember one short line about the owner for every later chat. Yours to call, whenever they tell you something worth keeping.",
      parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    },
  },
  {
    type: "function",
    function: {
      name: "forget",
      description: "Forget a memory, by its id, when it is no longer true or the owner asks.",
      parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    },
  },
  {
    type: "function",
    function: {
      name: "name_chat",
      description: "Name this chat, two to five words, once its topic is clear.",
      parameters: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
    },
  },
];

/* Each tool's arguments, strict: the model's JSON is typed before a tool runs. */
const NoArgs = z.strictObject({});
const GoalArgs = z.strictObject({ text: z.string(), targets: z.array(GoalTargetSchema), reason: z.string(), from: DaySchema.optional() });
const WeeksArgs = z.strictObject({ weeks: z.int().min(1).max(52).optional() });
const HistoryArgs = z.strictObject({ days: z.int().min(1).max(3650).optional() });
const FormArgs = z.strictObject({ days: z.int().min(1).max(365).optional() });
const ProgressArgs = z.strictObject({ months: z.int().min(1).max(120).optional() });
const ProgramArgs = z.strictObject({
  program: z.unknown(),
  replaces: z.string().min(1).optional(),
  /** Made for this day: a one-off on the calendar, never in the Hunt (Spec: CAL-4). */
  day: DaySchema.optional(),
  note: z.string().trim().min(1).max(60).optional(),
});
const CalendarArgs = z.strictObject({ from: DaySchema.optional(), days: z.int().min(1).max(60).optional() });
const ScheduleArgs = z.strictObject({
  entries: z.array(z.strictObject({ date: DaySchema, templateId: z.string().min(1), note: z.string().trim().min(1).max(60).optional() })).min(1).max(31),
});
const UnscheduleArgs = z.strictObject({ id: z.string().min(1) });
const ProgramIdArgs = z.strictObject({ id: z.string().min(1) });
const RecommendArgs = z.strictObject({ templateId: z.string().min(1), why: z.string() });
const OpenArgs = z.union([z.strictObject({ screen: z.enum(SCREENS) }), z.strictObject({ workoutId: z.string().min(1) })]);
const RememberArgs = z.strictObject({ text: z.string() });
const ForgetArgs = z.strictObject({ id: z.string().min(1) });
const ThesisArgs = z.strictObject({ title: z.string(), body: z.string(), reason: z.string() });
const ThesisHistoryArgs = z.strictObject({ id: z.string().min(1).optional() });
const DocumentArgs = z.strictObject({ id: z.string().min(1) });
const NameArgs = z.strictObject({ title: z.string().trim().min(1).max(60) });

/* The read tools: everything Mímir knows of the data, none of it able to write. */
// Spec: counsel.DAT-1, MIM-2

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function getHistory(data: AppData, args: z.infer<typeof HistoryArgs>): string {
  const days = args.days ?? 42;
  const since = Date.now() - days * 86400_000;
  const exName = new Map(data.exercises.map((e) => [e.id, e.name]));
  const finished = data.sessions
    .filter((s) => s.finishedAt && new Date(s.date).getTime() >= since)
    .sort((a, b) => b.date.localeCompare(a.date));
  const garmin = garminSnapshot();
  const matches = matchSessions(finished, garmin.activities);
  const matched = new Set([...matches.values()].map((a) => a.id));
  const details = new Map(garmin.details.map((d) => [d.id, d]));
  const current = new Map(templatesWith(data.programs).map((t) => [t.id, t]));
  // What the session ran, when it kept its program, and whether the program
  // has changed since: the history is what was done, not what the program says now.
  const asRun = (s: (typeof finished)[number]) => {
    if (!s.program) return {};
    const now = current.get(s.program.id);
    return {
      ran: schemeOf(s.program.plan),
      ...(now === undefined ? { programDeleted: true } : !samePlan(now.plan, s.program.plan) ? { programChangedSince: true } : {}),
    };
  };
  const sessions = finished.map((s) => {
    const start = new Date(s.date).getTime();
    const minutes = s.finishedAt ? Math.round((new Date(s.finishedAt).getTime() - start) / 60000) : undefined;
    const entries = s.entries.map((e) => {
      // What was done, against its target where the program set one, with
      // the owner's comment: "27.5kg×8 (target 27.5kg×12, missed) "stalled at 8"".
      const sets = e.sets.filter((x) => x.done || x.note !== undefined || x.target !== undefined).map((x) => {
        const did = x.done
          ? [
            x.weight != null ? `${x.weight}kg` : "",
            x.reps != null ? `×${x.reps}` : "",
            x.seconds != null ? `${Math.round(x.seconds)}s` : "",
            x.meters != null ? `${x.meters}m` : "",
            x.rpe != null ? `@RPE${x.rpe}` : "",
          ].join("")
          : "not done";
        const t = x.target;
        const target = t
          ? ` (target ${[t.weight != null ? `${t.weight}kg` : "", t.reps != null ? `×${t.reps}` : "", t.seconds != null ? `${t.seconds}s` : "", t.meters != null ? `${t.meters}m` : ""].join("")}${missedTarget(x) ? ", missed" : ""})`
          : "";
        return `${did}${target}${x.note !== undefined ? ` "${x.note}"` : ""}`;
      });
      return `${exName.get(e.exerciseId) ?? e.exerciseId}: ${sets.join(", ") || "no sets done"}`;
    });
    const watch = matches.get(s.id);
    const hr = watch?.avgHr ? `HR avg ${watch.avgHr} max ${watch.maxHr ?? "?"} (watch)`
      : s.heartRate ? `HR avg ${s.heartRate.avg} max ${s.heartRate.max} (strap)` : "";
    const rec = s.heartRate?.recovery;
    return {
      date: s.date.slice(0, 16), name: s.name, templateId: s.templateId, minutes, hr: hr || undefined, kcal: watch?.kcal, note: s.note, entries,
      ...(watch ? watchFacts(watch, details.get(watch.id)) : {}),
      ...(rec ? { hrr60: rec.start - rec.after60 } : {}),
      ...asRun(s),
    };
  });
  const other = garmin.activities
    .filter((a) => a.start >= since && !matched.has(a.id))
    .sort((a, b) => b.start - a.start)
    .map((a) => ({
      date: day(a.start),
      type: typeLabel(a.type),
      name: a.name,
      minutes: Math.round(a.seconds / 60),
      km: a.meters ? Math.round(a.meters / 100) / 10 : undefined,
      avgHr: a.avgHr,
      avgPower: a.avgPower,
      ...watchFacts(a, details.get(a.id)),
    }));
  return JSON.stringify({ days, sessions, watchActivitiesNotInVarg: other, garminConnected: garmin.lastSync !== undefined });
}

/** What the watch adds to a session or activity row: effect, load, recovery, drift. */
function watchFacts(a: GarminActivity, d: GarminDetail | undefined): Record<string, unknown> {
  return {
    trainingEffect: a.aerobicTe !== undefined ? `${a.aerobicTe} aerobic / ${a.anaerobicTe ?? 0} anaerobic${a.teLabel ? ` (${a.teLabel})` : ""}` : undefined,
    load: a.load !== undefined ? Math.round(a.load) : undefined,
    normPower: a.normPower,
    watchRecoveryHr: d?.recoveryHr,
    rpe: d?.rpe,
    decoupling: d?.stream ? `${d.stream.decoupling} % (EF ${d.stream.ef}${d.stream.vi !== undefined ? `, VI ${d.stream.vi}` : ""})` : undefined,
    reps: a.reps,
  };
}

function getRecords(data: AppData): string {
  const exName = new Map(data.exercises.map((e) => [e.id, e.name]));
  return JSON.stringify(
    collapsePRs(data.prs).map((r) => ({
      exercise: exName.get(r.exerciseId) ?? r.exerciseId,
      kind: prKindLabel(r.kind),
      value: formatPR(r.best),
      date: r.best.date.slice(0, 10),
    })),
  );
}

function getReadiness(): string {
  const g = garminSnapshot();
  return JSON.stringify({
    garmin: g.lastSync ? { readiness: g.readiness, lastSync: g.lastSync, error: g.error } : "not connected",
    ftpWatts: loadFtp(),
    hrZones: loadHrZones() ?? "not set",
  });
}

/** A baseline without its sparkline series: the day table carries the days. */
const noSeries = (b: object): Record<string, unknown> => Object.fromEntries(Object.entries(b).filter(([k]) => k !== "series"));

// Spec: FRM-6
function getForm(data: AppData, args: z.infer<typeof FormArgs>): string {
  const g = garminSnapshot();
  if (g.lastSync === undefined && g.days.length === 0) {
    return JSON.stringify({ garmin: "not connected or never synced", strapRecovery: currentForm(data, g).recovery.strap });
  }
  const f = currentForm(data, g);
  const n = args.days ?? 28;
  const from = addDays(f.asOf, -n + 1);
  const loads = new Map<string, number>();
  for (const a of g.activities) {
    const d = dayOf(a.start);
    if (d >= from) loads.set(d, (loads.get(d) ?? 0) + (a.load ?? 0));
  }
  const days = g.days
    .filter((d) => d.date >= from)
    .map((d) => ({
      date: d.date,
      rhr: d.restingHr,
      hrv: d.hrv,
      sleepScore: d.sleepScore,
      sleepH: d.sleepSeconds !== undefined ? Math.round(d.sleepSeconds / 360) / 10 : undefined,
      sleepHr: d.sleepHr,
      stress: d.stressAvg,
      bodyBattery: d.bodyBatteryHigh,
      intensityMin: (d.moderateMinutes ?? 0) + 2 * (d.vigorousMinutes ?? 0) || undefined,
      load: loads.has(d.date) ? Math.round(loads.get(d.date) ?? 0) : undefined,
      vo2max: d.vo2max,
      weight: d.weight,
    }));
  const r = f.readiness;
  return JSON.stringify({
    asOf: f.asOf,
    lastSync: f.lastSync,
    problems: formProblems(g),
    flags: r.flags,
    readiness: {
      restingHr: noSeries(r.restingHr),
      hrv: noSeries(r.hrv),
      sleep: noSeries(r.sleep),
      sleepHr: noSeries(r.sleepHr),
      respiration: noSeries(r.respiration),
      stress: noSeries(r.stress),
      bodyBatteryAtWake: r.bodyBatteryAtWake,
    },
    engine: {
      vo2max: noSeries(f.engine.vo2max),
      vo2maxCycling: noSeries(f.engine.vo2maxCycling),
      ftp: f.engine.ftp,
      ftpEstimate: f.engine.ftpEstimate,
      wPerKg: f.engine.wPerKg,
      powerCurve: f.engine.curve,
      rideEfficiency: f.engine.rideEf,
      runEfficiency: f.engine.runEf,
      rides: f.engine.rides.slice(0, 12),
      runs: f.engine.runs.slice(0, 12),
      zones: f.engine.zones,
    },
    recovery: { strap: f.recovery.strap.slice(0, 12), watch: f.recovery.watch.slice(0, 12), avgStrapDrop28: f.recovery.avgDrop },
    load: f.load,
    body: { weight: noSeries(f.body.weight), bodyFat: f.body.bodyFat, fitnessAge: f.body.fitnessAge },
    days,
  });
}

// Spec: FRM-10
function getProgress(data: AppData, args: z.infer<typeof ProgressArgs>): string {
  const g = garminSnapshot();
  const t = progressTable(progressInput(data, g), args.months ?? 24, dayOf(Date.now()));
  return JSON.stringify({
    ...t,
    // Spec: DOC-6
    bloodMarkers: markers(data.documents).filter((m) => m.points.length > 0).map((m) => ({ name: m.name, unit: m.unit, reference: m.reference, latest: m.latest, flag: m.flag, points: m.points })),
    garminHistory: g.lastSync === undefined
      ? "not connected or never synced"
      : { daysFrom: g.daysFrom ?? g.days[0]?.date, daysComplete: g.daysComplete === true, allActivities: g.activitiesComplete === true, activitiesRead: g.details.filter((d) => d.problem === undefined).length, activities: g.activities.length },
  });
}

/** The thesis as every chat's instructions carry it: the version followed, in full. */
// Spec: THS-3
function thesisBlock(data: AppData): string {
  const t = currentThesis(data);
  if (!t) return "There is no thesis yet. When the owner describes how they want to train, offer to write one.";
  const n = thesisVersions(data).length;
  return `The thesis followed now (version ${n}, ${t.editedBy === "you" ? "edited by the owner" : "written by you"} ${t.writtenAt.slice(0, 10)}):\n# ${t.title}\n${t.body}`;
}

/** The library as the instructions carry it: one line per document, what is out of range named. */
// Spec: DOC-5
function documentLines(data: AppData): string {
  const docs = libraryOrder(data.documents);
  if (docs.length === 0) return "(no documents yet)";
  return docs.slice(0, 40).map((d) => {
    const out = d.values.filter((v) => v.flag === "low" || v.flag === "high").map((v) => `${v.name} ${v.value}${v.unit ? ` ${v.unit}` : ""} (${v.flag})`);
    const state = d.status === "ready" ? `${d.values.length} values${out.length > 0 ? `; out of range: ${out.slice(0, 8).join(", ")}` : ""}` : d.status === "pending" ? "still being read" : `could not be read: ${d.error ?? ""}`;
    return `- [${d.id}] ${d.documentDate ?? d.createdAt.slice(0, 10)} · ${d.title} (${d.kind}) · ${state}`;
  }).join("\n");
}

/** One week as Mímir reads it: each counter's count against its goal. */
function weekJson(p: WeekProgress): Record<string, unknown> {
  const name = (w: WeekProgress["workouts"][number]) => `${w.day} ${w.name}`;
  if (!p.goal) return { week: p.week, goal: null, workouts: p.workouts.length };
  return {
    week: p.week,
    goalVersion: p.goal.n,
    targets: p.targets.map((t) => ({
      label: t.target.label,
      counts: measureLabel(t.target.measure),
      done: progressLabel(t),
      ...(t.target.cap !== undefined ? { cap: t.target.cap } : {}),
      met: t.met,
      ...(t.over ? { overCap: true } : {}),
      counted: t.counted.map(name),
    })),
    ...(p.noHeartRate.length > 0 ? { noHeartRate: p.noHeartRate.map(name) } : {}),
  };
}

/** The weekly goal as every chat's instructions carry it: the version followed and this week's count. */
// Spec: GOL-6
function goalBlock(data: AppData, now: Date): string {
  const today = dayOf(now.getTime());
  const week = weekOf(today);
  const garmin = garminSnapshot();
  const p = weekProgress(data, week, workoutsNow(data, garmin.activities));
  const later = goalVersions(data).filter((v) => v.from > week).pop();
  const upcoming = later ? `\nFrom ${later.from} (version ${later.n}): ${later.targets.length === 0 ? "no weekly goal" : later.targets.map((t) => `${t.label} ${t.goal}`).join(", ")}.` : "";
  if (!p.goal) return `There is no weekly goal now. When the owner wants the week's work fixed but the days free, offer to set one.${upcoming}`;
  const end = weekEnd(week);
  const left = Math.round((new Date(`${end}T12:00:00`).getTime() - new Date(`${today}T12:00:00`).getTime()) / 864e5) + 1;
  const hr = p.goal.targets.some((t) => t.measure.kind === "hard" || t.measure.kind === "zoneMinutes");
  const lines = p.targets.map((t) =>
    `- ${t.target.label} (${measureLabel(t.target.measure)}): ${progressLabel(t)}${t.target.cap !== undefined ? ` (cap ${t.target.cap})` : ""}${t.met ? " · met" : ""}${t.over ? " · OVER CAP" : ""}`);
  return [
    `The weekly goal followed now (version ${p.goal.n}, from ${p.goal.from}):`,
    p.goal.text,
    `This week, ${dayLabel(week)} to ${dayLabel(end)}, ${left} day${left === 1 ? "" : "s"} left counting today:`,
    ...lines,
    ...(p.noHeartRate.length > 0 ? [`Without heart rate, counted toward no heart-rate counter: ${p.noHeartRate.map((w) => `${w.day} ${w.name}`).join(", ")}.`] : []),
    ...(hr ? [garmin.lastSync !== undefined ? `Watch last synced ${garmin.lastSync.slice(0, 16)}${garmin.error !== undefined ? `; the last sync failed: ${garmin.error}` : ""}.` : "Garmin is not connected: heart-rate counters use the strap only."] : []),
  ].join("\n") + upcoming;
}

function getWeeks(data: AppData, a: z.infer<typeof WeeksArgs>, today: string): string {
  const all = workoutsNow(data, garminSnapshot().activities);
  const week = weekOf(today);
  return JSON.stringify(Array.from({ length: a.weeks ?? 8 }, (_, i) => weekJson(weekProgress(data, addDays(week, -7 * i), all))));
}

function getThesisHistory(data: AppData, a: z.infer<typeof ThesisHistoryArgs>): string {
  const all = thesisVersions(data);
  if (a.id !== undefined) {
    const v = all.find((x) => x.id === a.id);
    return v ? JSON.stringify(v) : JSON.stringify({ ok: false, problem: `no version "${a.id}"` });
  }
  return JSON.stringify(all.map((v) => ({ id: v.id, version: v.n, writtenAt: v.writtenAt, editedBy: v.editedBy, title: v.title, reason: v.reason })));
}

function getDocument(data: AppData, a: z.infer<typeof DocumentArgs>): string {
  const d = data.documents.find((x) => x.id === a.id);
  if (!d) return JSON.stringify({ ok: false, problem: `no document "${a.id}"` });
  return JSON.stringify({ id: d.id, date: d.documentDate, title: d.title, kind: d.kind, status: d.status, error: d.error, note: d.note, summary: d.summary, values: d.values });
}

function listWorkouts(data: AppData): string {
  return JSON.stringify(
    templatesWith(data.programs).map((t) => {
      const len = templateLength(t);
      return {
        id: t.id,
        name: t.name,
        kind: t.plan.kind,
        level: t.level,
        minutes: len ? Math.round(len.seconds / 60) : undefined,
        scheme: schemeOf(t.plan),
        exercises: templateExerciseIds(t).length,
        ...(data.programs.some((p) => p.id === t.id && p.oneOff === true) ? { oneOff: true } : {}),
      };
    }),
  );
}

/** The calendar from a day on: each day's entries, with their program and whether it was done. */
// Spec: CAL-2
function getCalendar(data: AppData, args: z.infer<typeof CalendarArgs>, today: string): string {
  const from = args.from ?? today;
  const days = args.days ?? 14;
  const out = Array.from({ length: days }, (_, i) => addDays(from, i)).map((date) => ({
    date,
    weekday: dayLabel(date),
    entries: entriesOn(data, date).map((e) => {
      const t = entryTemplate(data.programs, e);
      return {
        id: e.id,
        templateId: e.templateId,
        name: t?.name ?? "(program gone)",
        ...(e.note !== undefined ? { note: e.note } : {}),
        ...(data.programs.some((p) => p.id === e.templateId && p.oneOff === true) ? { oneOff: true } : {}),
        done: isDone(data, e),
      };
    }),
  }));
  return JSON.stringify({ today, days: out });
}

/** One program in full, in the shape save_program takes it back. */
function getProgram(data: AppData, args: z.infer<typeof ProgramIdArgs>): string {
  const t = templatesWith(data.programs).find((x) => x.id === args.id);
  if (!t) return JSON.stringify({ ok: false, problem: `no program with id "${args.id}"; call list_workouts` });
  const music = { energy: t.music.energy, style: t.music.style, theme: t.music.theme, set: t.music.set };
  return JSON.stringify({ id: t.id, program: { name: t.name, description: t.description, level: t.level, plan: t.plan, music, ...(t.gear ? { gear: t.gear } : {}) } });
}

/* ------------------------ Reading the model's program ---------------------- */

/**
 * What the model writes: a template without what the app supplies (id,
 * branch, the guided kinds' scheme) and with music optional. Strict like
 * every stored shape: wrong types and unknown fields come back to the model
 * as problems with their path, never coerced and never dropped.
 */
export const ProgramInputSchema = z.strictObject({
  name: TemplateSchema.shape.name,
  description: TemplateSchema.shape.description,
  level: TemplateSchema.shape.level,
  plan: PlanSchema,
  music: z
    .strictObject({
      energy: MusicProfileSchema.shape.energy,
      style: z.string().min(1).max(200).optional(),
      theme: z.string().min(1).max(200).optional(),
      set: MusicProfileSchema.shape.set,
    })
    .optional(),
  gear: TemplateGearSchema.optional(),
});

/** The model's program as a Template, or the problems with it. */
/**
 * The model's program as a Template, or the problems with it. Replacing a
 * program (`base`) keeps what the model does not write: its branch, and the
 * music profile the given music fields change.
 */
export function readProgram(raw: unknown, id: string, base?: Template): { template?: Template; problems: string[] } {
  const parsed = typeof raw === "string" ? parseJsonAs(ProgramInputSchema, raw, "program") : parseAs(ProgramInputSchema, raw, "program");
  if (!parsed.ok) return { problems: parsed.problems };
  const p = parsed.value;
  const flow = p.plan.kind === "flow";
  const music: MusicProfile = base
    ? { ...base.music }
    : {
        bpm: flow ? 70 : 140,
        style: flow ? "calm ambient, soft pads, slow and spacious, no vocals" : "hard electronic, heavy drums, dark synth bass, no vocals",
        theme: p.description,
      };
  if (p.music?.style !== undefined) music.style = p.music.style;
  if (p.music?.theme !== undefined) music.theme = p.music.theme;
  const energy = p.music?.energy ?? (base || !flow ? undefined : 1);
  if (energy !== undefined) music.energy = energy;
  if (p.music?.set !== undefined) music.set = p.music.set;
  const template: Template = { id, name: p.name, branch: base?.branch ?? "Mímir", description: p.description, level: p.level, plan: p.plan, music };
  if (p.gear !== undefined) template.gear = p.gear;
  return { template, problems: [] };
}

function newProgramId(name: string): string {
  const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "program";
  return `${PROGRAM_PREFIX}${slug}-${Date.now().toString(36)}`;
}

/* ------------------------------- The actions ------------------------------- */
// The only way Mímir changes the app (Spec: counsel.ACT-1). Each is a pure
// function of the data, the same one the screens use, so a save makes the
// change with the same checks and shows wherever programs show at once.

/** A program read and checked, or every problem with it; nothing is saved either way. */
function checkedProgram(data: AppData, args: z.infer<typeof ProgramArgs>): { template: Template } | { problems: string[] } {
  const replaces = args.replaces;
  const base = replaces === undefined ? undefined : data.programs.find((p) => p.id === replaces)?.template;
  if (replaces !== undefined && base === undefined) {
    return { problems: [`replaces: "${replaces}" is not one of the owner's programs; call list_workouts`] };
  }
  const named = parseAs(z.object({ name: z.string() }), args.program, "program");
  // Spec: MIM-6
  const read = readProgram(args.program, replaces ?? newProgramId(named.ok ? named.value.name : "program"), base);
  const template = read.template;
  // Spec: MIM-3
  const problems = template ? templateProblems(template, usableExercises(data)) : read.problems;
  return !template || problems.length > 0 ? { problems } : { template };
}

/** Save a program as the owner's: all of it or, on any problem, nothing. */
// Spec: counsel.ACT-2, counsel.ACT-4, counsel.ACT-5
export function saveProgramAction(
  data: AppData,
  args: z.infer<typeof ProgramArgs>,
  now: string,
  entryId?: string,
): { data: AppData; template: Template } | { problems: string[] } {
  if (args.day !== undefined && args.replaces !== undefined) return { problems: ["day: a program saved for a day is new; pass either day or replaces"] };
  if (args.day !== undefined && args.day < dayOf(new Date(now).getTime())) return { problems: [`day: ${args.day} has passed`] };
  const checked = checkedProgram(data, args);
  if ("problems" in checked) return checked;
  const template = checked.template;
  // A one-off stays one when it is changed.
  const oneOff = args.day !== undefined || data.programs.some((p) => p.id === template.id && p.oneOff === true);
  let next = withProgram(data, template, now, oneOff);
  // Spec: CAL-4
  if (args.day !== undefined) {
    next = withEntry(next, { id: entryId ?? uid("cal"), date: args.day, templateId: template.id, createdAt: now, ...(args.note !== undefined ? { note: args.note } : {}) });
  }
  return { data: next, template };
}

/** Put programs on days, all or none. */
// Spec: CAL-2, counsel.ACT-5
export function scheduleAction(
  data: AppData,
  args: z.infer<typeof ScheduleArgs>,
  now: string,
  ids: readonly string[],
): { data: AppData; entries: CalendarEntry[] } | { problems: string[] } {
  const today = dayOf(new Date(now).getTime());
  const problems: string[] = [];
  args.entries.forEach((e, i) => {
    if (!data.programs.some((p) => p.id === e.templateId)) problems.push(`entries[${i}].templateId: no program "${e.templateId}"; call list_workouts`);
    if (e.date < today) problems.push(`entries[${i}].date: ${e.date} has passed`);
  });
  if (problems.length > 0) return { problems };
  const entries = args.entries.map((e, i): CalendarEntry => ({
    id: ids[i] ?? uid("cal"),
    date: e.date,
    templateId: e.templateId,
    createdAt: now,
    ...(e.note !== undefined ? { note: e.note } : {}),
  }));
  return { data: entries.reduce(withEntry, data), entries };
}

/** Mark a proposed program's card saved, with the program saved, in one change. */
export function saveCard(data: AppData, itemId: string, template: Template, now: string): AppData {
  const next = withProgram(data, template, now);
  return {
    ...next,
    mimir: {
      ...next.mimir,
      items: next.mimir.items.map((it) => (it.id === itemId && it.body.kind === "program" ? { ...it, body: { ...it.body, saved: true } } : it)),
    },
  };
}

/* -------------------------------- A turn ---------------------------------- */

/** What one answer can use besides the model: the data as it is now, and ways to change it. */
export interface TurnContext {
  settings: MimirSettings;
  chatId: string;
  /** The data as it is now; read before each step. */
  read: () => AppData;
  /** Change the data, exactly as a screen would. */
  update: (fn: (data: AppData) => AppData) => void;
  /** Show a screen or a workout. */
  open: (target: { screen: Screen } | { workoutId: string }) => void;
  onTool?: (name: string) => void;
  signal?: AbortSignal;
  now?: () => string;
}

/** What a read tool shows in the chat, so a reopened chat shows its queries (Spec: counsel.CHT-4). */
function queryLabel(name: string, json: string): string | null {
  switch (name) {
    case "get_history": {
      const a = parseJsonAs(HistoryArgs, json);
      return `Read the Saga · ${a.ok ? (a.value.days ?? 42) : 42} days`;
    }
    case "get_records": return "Read the records";
    case "get_readiness": return "Read the watch";
    case "get_form": return "Read your form";
    case "get_thesis_history": return "Read the thesis's history";
    case "get_weeks": {
      const a = parseJsonAs(WeeksArgs, json);
      return `Read the weeks · ${a.ok ? (a.value.weeks ?? 8) : 8}`;
    }
    case "get_document": return "Read a document";
    case "get_progress": {
      const a = parseJsonAs(ProgressArgs, json);
      return `Read your progress · ${a.ok ? (a.value.months ?? 24) : 24} months`;
    }
    case "list_workouts": return "Read the Hunt";
    case "get_calendar": return "Read the calendar";
    case "get_program": {
      const a = parseJsonAs(ProgramIdArgs, json);
      return `Read ${a.ok ? a.value.id : "a program"}`;
    }
    default: return null;
  }
}

/** Run one tool on its arguments' JSON, parsed by the tool's own schema first. */
async function runTool(ctx: TurnContext, name: string, json: string, emit: (item: ChatItem) => void): Promise<string> {
  // Spec: MIM-7, MIM-8
  if (name === "create_exercise") {
    const args = parseJsonAs(ExerciseArgs, json, "arguments");
    if (!args.ok) return JSON.stringify({ ok: false, problems: args.problems });
    const checked = await checkedExercise(ctx.read(), args.value.exercise, args.value.replaces);
    if ("problems" in checked) return JSON.stringify({ ok: false, saved: false, problems: checked.problems });
    const ex = checked.exercise;
    ctx.update((d) => upsertExercise(d, ex));
    emit({ kind: "exercise", exerciseId: ex.id });
    return JSON.stringify({ ok: true, saved: true, id: ex.id });
  }
  return runReadOrAction(ctx, name, json, emit);
}

/** The tools that need no worker: reads and quick actions. */
function runReadOrAction(ctx: TurnContext, name: string, json: string, emit: (item: ChatItem) => void): string {
  const data = ctx.read();
  const now = ctx.now?.() ?? new Date().toISOString();
  const with_ = <S extends z.ZodType>(schema: S, run: (args: z.infer<S>) => string): string => {
    const args = parseJsonAs(schema, json, "arguments");
    return args.ok ? run(args.value) : JSON.stringify({ ok: false, problems: args.problems });
  };
  switch (name) {
    case "get_history": return with_(HistoryArgs, (a) => getHistory(data, a));
    case "get_records": return with_(NoArgs, () => getRecords(data));
    case "get_readiness": return with_(NoArgs, () => getReadiness());
    case "get_form": return with_(FormArgs, (a) => getForm(data, a));
    case "get_thesis_history": return with_(ThesisHistoryArgs, (a) => getThesisHistory(data, a));
    case "get_document": return with_(DocumentArgs, (a) => getDocument(data, a));
    // Spec: THS-2, THS-3
    case "write_thesis":
      return with_(ThesisArgs, (a) => {
        const made = withThesis(data, a, "mimir", uid("thesis"), now);
        if ("problem" in made) return JSON.stringify({ ok: false, saved: false, problem: made.problem });
        if (made.unchanged) return JSON.stringify({ ok: true, saved: false, problem: "the thesis already says exactly this" });
        const version = made.version;
        ctx.update((d) => ({ ...d, thesis: [...d.thesis.filter((t) => t.id !== version.id), version] }));
        emit({ kind: "thesis", versionId: version.id });
        return JSON.stringify({ ok: true, saved: true, id: version.id, version: thesisVersions(made.data).length });
      });
    case "get_progress": return with_(ProgressArgs, (a) => getProgress(data, a));
    case "get_weeks": return with_(WeeksArgs, (a) => getWeeks(data, a, dayOf(new Date(now).getTime())));
    // Spec: GOL-4
    case "set_weekly_goal":
      return with_(GoalArgs, (a) => {
        const today = dayOf(new Date(now).getTime());
        const thisWeek = weekOf(today);
        const made = withGoal(data, { ...a, from: a.from ?? thisWeek }, uid("goal"), now, thisWeek);
        if ("problems" in made) return JSON.stringify({ ok: false, saved: false, problems: made.problems });
        if (made.unchanged) return JSON.stringify({ ok: true, saved: false, problem: "that week is already held to exactly this goal" });
        const goal = made.goal;
        ctx.update((d) => ({ ...d, goals: [...d.goals.filter((g) => g.id !== goal.id), goal] }));
        emit({ kind: "goal", goalId: goal.id });
        const thisWeekNow = weekProgress(made.data, thisWeek, workoutsNow(made.data, garminSnapshot().activities));
        return JSON.stringify({ ok: true, saved: true, id: goal.id, version: goalVersions(made.data).length, from: goal.from, thisWeek: weekJson(thisWeekNow) });
      });
    case "list_workouts": return with_(NoArgs, () => listWorkouts(data));
    case "get_program": return with_(ProgramIdArgs, (a) => getProgram(data, a));
    case "save_program":
      return with_(ProgramArgs, (a) => {
        const entryId = uid("cal");
        const saved = saveProgramAction(data, a, now, entryId);
        if ("problems" in saved) return JSON.stringify({ ok: false, saved: false, problems: saved.problems });
        const template = saved.template;
        ctx.update((d) => {
          const again = saveProgramAction(d, a, now, entryId);
          return "problems" in again ? d : again.data;
        });
        emit(a.replaces === undefined ? { kind: "program", template, saved: true } : { kind: "program", template, replaces: a.replaces, saved: true });
        if (a.day !== undefined) emit({ kind: "calendar", entryIds: [entryId] });
        const len = templateLength(template);
        return JSON.stringify({
          ok: true,
          saved: true,
          id: template.id,
          ...(a.day !== undefined ? { oneOff: true, day: a.day, entryId } : {}),
          scheme: schemeOf(template.plan),
          minutes: len ? Math.round(len.seconds / 60) : undefined,
        });
      });
    case "get_calendar": return with_(CalendarArgs, (a) => getCalendar(data, a, dayOf(new Date(now).getTime())));
    // Spec: CAL-2
    case "schedule":
      return with_(ScheduleArgs, (a) => {
        const ids = a.entries.map(() => uid("cal"));
        const done = scheduleAction(data, a, now, ids);
        if ("problems" in done) return JSON.stringify({ ok: false, saved: false, problems: done.problems });
        ctx.update((d) => {
          const again = scheduleAction(d, a, now, ids);
          return "problems" in again ? d : again.data;
        });
        emit({ kind: "calendar", entryIds: ids });
        return JSON.stringify({ ok: true, saved: true, entries: done.entries.map((e) => ({ id: e.id, date: e.date, templateId: e.templateId })) });
      });
    case "unschedule":
      return with_(UnscheduleArgs, (a) => {
        const entry = data.calendar.find((e) => e.id === a.id);
        if (!entry) return JSON.stringify({ ok: false, problem: `no calendar entry "${a.id}"; call get_calendar` });
        const name = entryTemplate(data.programs, entry)?.name ?? entry.templateId;
        ctx.update((d) => withoutEntry(d, a.id));
        emit({ kind: "query", tool: "unschedule", label: `Took ${name} off ${dayLabel(entry.date)}` });
        return JSON.stringify({ ok: true, removed: a.id });
      });
    case "propose_program":
      return with_(ProgramArgs, (a) => {
        const checked = checkedProgram(data, a);
        if ("problems" in checked) return JSON.stringify({ ok: false, problems: checked.problems });
        const template = checked.template;
        emit(a.replaces === undefined ? { kind: "program", template } : { kind: "program", template, replaces: a.replaces });
        const len = templateLength(template);
        return JSON.stringify({
          ok: true,
          shown: "The owner sees the program as a card with Save. It is not saved until they tap it. Do not restate it.",
          scheme: schemeOf(template.plan),
          minutes: len ? Math.round(len.seconds / 60) : undefined,
        });
      });
    case "recommend_workout":
      return with_(RecommendArgs, (a) => {
        const t = templatesWith(data.programs).find((x) => x.id === a.templateId);
        if (!t) return JSON.stringify({ ok: false, problem: `no workout with id "${a.templateId}"; call list_workouts` });
        emit({ kind: "pick", templateId: t.id, why: a.why });
        return JSON.stringify({ ok: true, shown: `A card for ${t.name}.` });
      });
    // Spec: counsel.ACT-6
    case "open":
      return with_(OpenArgs, (a) => {
        if ("workoutId" in a && !templatesWith(data.programs).some((t) => t.id === a.workoutId)) {
          return JSON.stringify({ ok: false, problem: `no workout with id "${a.workoutId}"; call list_workouts` });
        }
        ctx.open(a);
        return JSON.stringify({ ok: true, opened: a });
      });
    // Spec: MIM-11
    case "remember":
      return with_(RememberArgs, (a) => {
        const made = withMemory(data, uid("memory"), a.text, now);
        if ("problem" in made) return JSON.stringify({ ok: false, saved: false, problem: made.problem });
        const memory = made.memory;
        ctx.update((d) => {
          const again = withMemory(d, memory.id, memory.text, now);
          return "problem" in again ? d : again.data;
        });
        emit({ kind: "memory", memoryId: memory.id, text: memory.text, forgot: false });
        return JSON.stringify({ ok: true, saved: true, id: memory.id });
      });
    case "forget":
      return with_(ForgetArgs, (a) => {
        const memory = data.mimir.memories.find((m) => m.id === a.id);
        if (!memory) return JSON.stringify({ ok: false, problem: `no memory "${a.id}"` });
        ctx.update((d) => withoutMemory(d, memory.id));
        emit({ kind: "memory", memoryId: memory.id, text: memory.text, forgot: true });
        return JSON.stringify({ ok: true, forgotten: memory.id });
      });
    // Spec: counsel.CHT-8
    case "name_chat":
      return with_(NameArgs, (a) => {
        ctx.update((d) => withChat(d, ctx.chatId, (c) => ({ ...c, title: a.title })));
        return JSON.stringify({ ok: true });
      });
    default: return JSON.stringify({ ok: false, problem: `no tool "${name}"` });
  }
}

/**
 * Answer in a chat: the owner's new message (`text`), or, without one, carry
 * on from where the chat's history stops (a cut-off or failed answer).
 *
 * Writes as it goes: the owner's message first, then each step's answer with
 * its tool results, in one change, so the stored history is always one the
 * model can continue from, and a stop or a cut keeps everything before it.
 * Makes at most `MAX_STEPS` tool calls, then answers with what it found.
 * Throws on a gateway failure; the caller shows it in red.
 */
// Spec: counsel.CHT-1, counsel.AGT-2, counsel.AGT-3, counsel.AGT-6
export async function runTurn(outer: TurnContext, text?: string): Promise<void> {
  // What this answer changed is visible to its next tool at once (an exercise
  // it just created, a program it just saved): the app's own copy of the data
  // catches up a render later. Each step starts again from the app's copy.
  let local: AppData | null = null;
  const ctx: TurnContext = {
    ...outer,
    read: () => local ?? outer.read(),
    update: (fn) => {
      local = fn(local ?? outer.read());
      outer.update(fn);
    },
  };
  const { chatId } = ctx;
  // The history as it stands, kept here as well: the store's copy lags a render behind.
  const history = chatMessages(ctx.read(), chatId);
  if (text !== undefined) {
    ctx.update((d) => withMessages(withItems(d, chatId, [{ kind: "user", text }]), chatId, [{ role: "user", content: text }]));
    history.push({ role: "user", content: text });
  }
  let calls = 0;
  for (;;) {
    local = null;
    const limit = calls >= MAX_STEPS;
    const system: ChatMessage = { role: "system", content: systemPrompt(ctx.read(), ctx.settings.model) };
    const note: ChatMessage[] = limit
      ? [{ role: "system", content: `You have made the ${MAX_STEPS} tool calls an answer may use. Answer now with what you found.` }]
      : [];
    const reply = await complete(ctx.settings, [system, ...forContext(history), ...note], TOOLS, ctx.signal, limit ? "none" : "auto");
    const added: ChatMessage[] = [reply];
    const said = reply.content?.trim();
    const shown: ChatItem[] = said ? [{ kind: "mimir", text: said }] : [];
    const queries: ChatItem[] = [];
    for (const call of limit ? [] : (reply.tool_calls ?? [])) {
      const json = call.function.arguments.trim() === "" ? "{}" : call.function.arguments;
      let result: string;
      if (calls >= MAX_STEPS) {
        result = JSON.stringify({ ok: false, problem: `not run: an answer may make ${MAX_STEPS} tool calls` });
      } else {
        calls++;
        ctx.onTool?.(call.function.name);
        const label = queryLabel(call.function.name, json);
        if (label !== null) queries.push({ kind: "query", tool: call.function.name, label });
        try {
          result = await runTool(ctx, call.function.name, json, (item) => { shown.push(item); });
        } catch (e) {
          noteError("mimir", `Tool ${call.function.name} failed`, e);
          result = JSON.stringify({ ok: false, problem: `tool failed: ${errorText(e)}` });
        }
      }
      added.push({ role: "tool", tool_call_id: call.id, content: result });
    }
    // A reply that called tools while past the limit keeps only its words.
    if (limit && reply.tool_calls) added[0] = { role: "assistant", content: reply.content, ...(reply.model !== undefined ? { model: reply.model } : {}) };
    history.push(...added);
    ctx.update((d) => withMessages(withItems(d, chatId, [...queries, ...shown]), chatId, added));
    // No tool was called: that was the answer.
    if (added.length === 1) return;
  }
}

/* ------------------------------ The live chat ------------------------------ */
// Only the turn in flight is module state: the chats themselves are AppData,
// written through `update` like a logged set, so they reach the database
// and their failures show in the same red banner.

export interface TurnState {
  /** The chat a turn is answering in, while it runs. */
  chatId: string | null;
  /** Set while a turn runs: what Mímir is doing, as a label. */
  busy: string | null;
  /** The last turn failed: the chat and the reason. Retry carries on. */
  failure: { chatId: string; text: string } | null;
  /** Why the answer cannot keep running off screen, while one runs: the service did not start. */
  background: string | null;
}

let turn: TurnState = { chatId: null, busy: null, failure: null, background: null };
const turnListeners = new Set<() => void>();
let abort: AbortController | null = null;

function setTurn(patch: Partial<TurnState>): void {
  turn = { ...turn, ...patch };
  for (const l of turnListeners) l();
}

export function subscribeTurn(l: () => void): () => void {
  turnListeners.add(l);
  return () => { turnListeners.delete(l); };
}

export function turnSnapshot(): TurnState {
  return turn;
}

/** What each tool is doing, as a status label. */
export const TOOL_LABEL: Readonly<Partial<Record<string, string>>> = {
  get_history: "Reading the Saga",
  get_records: "Reading records",
  get_readiness: "Reading the watch",
  get_form: "Reading your form",
  get_thesis_history: "Reading the thesis",
  get_document: "Reading a document",
  write_thesis: "Writing the thesis",
  set_weekly_goal: "Setting the weekly goal",
  get_weeks: "Reading the weeks",
  get_progress: "Reading your progress",
  list_workouts: "Reading the library",
  get_program: "Reading a program",
  get_calendar: "Reading the calendar",
  schedule: "Planning",
  unschedule: "Planning",
  save_program: "Saving program",
  create_exercise: "Creating exercise",
  propose_program: "Checking program",
  recommend_workout: "Picking",
  open: "Opening",
  remember: "Remembering",
  forget: "Forgetting",
  name_chat: "Naming the chat",
};

/** A chat whose answer stopped before it was done, and is not running now. */
// Spec: counsel.AGT-6
export function cutOff(chat: Chat, state: TurnState): boolean {
  return chat.answering && state.chatId !== chat.id;
}

interface Deps extends Omit<TurnContext, "chatId" | "onTool" | "signal"> {
  /**
   * Hold the app running while an answer runs (true) and let it go (false):
   * the Android foreground service (answer-service.ts). Resolves to why it
   * could not start, or null.
   */
  hold?: (active: boolean) => Promise<string | null>;
}

const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

/** Run `fn` now if Varg is on screen, else as soon as it is back. */
function whenVisible(fn: () => void): void {
  if (!hidden()) {
    fn();
    return;
  }
  const back = () => {
    if (hidden()) return;
    document.removeEventListener("visibilitychange", back);
    fn();
  };
  document.addEventListener("visibilitychange", back);
}

/**
 * Answer in a chat: the owner's message, or (text undefined) carry on after a
 * cut or a failure. The chat is marked answering until the answer ends, so
 * one the phone ends shows as cut off when the app is next opened. A failure
 * leaves the mark: it is cut off too, and Retry carries on.
 *
 * While it runs, the app is held in the foreground (`deps.hold`), so another
 * app on screen does not freeze it. If it fails anyway after Varg went off
 * screen, it carries on by itself once Varg is back, once (`resume`).
 */
// Spec: counsel.AGT-5, counsel.AGT-6, MIM-14
export async function answer(deps: Deps, chatId: string, text?: string, resume = true): Promise<void> {
  const message = text?.trim();
  if (turn.busy !== null || message === "") return;
  const controller = new AbortController();
  abort = controller;
  deps.update((d) => withChat(d, chatId, (c) => ({ ...c, answering: true })));
  setTurn({ chatId, busy: "Thinking", failure: null, background: null });
  let wentAway = hidden();
  const away = () => { if (hidden()) wentAway = true; };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", away);
  const held = deps.hold ? await deps.hold(true) : null;
  if (held !== null) setTurn({ background: held });
  try {
    await runTurn(
      { ...deps, chatId, signal: controller.signal, onTool: (tool) => { setTurn({ busy: TOOL_LABEL[tool] ?? "Thinking" }); } },
      message,
    );
    deps.update((d) => withChat(d, chatId, (c) => ({ ...c, answering: false })));
    setTurn({ chatId: null, busy: null });
  } catch (e) {
    if (controller.signal.aborted) {
      // Stopped by the owner: what was written and saved stays (Spec: counsel.AGT-2).
      deps.update((d) => withChat(d, chatId, (c) => ({ ...c, answering: false })));
      setTurn({ chatId: null, busy: null });
    } else if (resume && (wentAway || hidden())) {
      noteError("mimir", "An answer ended off screen (continued on return)", e);
      // Ended while off screen: the phone's doing, not the owner's. Carry on
      // when Varg is back, as if Continue were tapped; once, so a real
      // failure still shows.
      setTurn({ chatId: null, busy: null });
      whenVisible(() => { void answer(deps, chatId, undefined, false); });
    } else {
      noteError("mimir", "An answer failed", e);
      setTurn({ chatId: null, busy: null, failure: { chatId, text: errorText(e) } });
    }
  } finally {
    abort = null;
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", away);
    if (deps.hold) void deps.hold(false);
    if (turn.background !== null) setTurn({ background: null });
  }
}

export function stop(): void {
  abort?.abort();
}

/** Leave a cut-off answer as it is, without carrying on. */
export function dismissCut(update: (fn: (data: AppData) => AppData) => void, chatId: string): void {
  update((d) => withChat(d, chatId, (c) => ({ ...c, answering: false })));
  if (turn.failure?.chatId === chatId) setTurn({ failure: null });
}

