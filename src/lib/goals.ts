/**
 * Weekly goals (.spec/goals.json): what a week of training must hold, not
 * which day holds it. "3 strength, 3 hard, 150 minutes of zone 2": a few
 * lines of why, and counters.
 *
 * The app counts; the model never does. A counter can only be one of a
 * closed list of measures (GoalMeasureSchema), and each is a pure function
 * of what was done: the sets logged in Varg, and the minutes in each
 * heart-rate zone from the watch (or the strap when the watch has none).
 * What a program is called, or what Mímir meant by it, counts for nothing:
 * an easy Varg 24 is not a hard workout, and a walk with the watch on is
 * zone 2 even though Varg never saw it. Mímir writes the goal; the Den and
 * Mímir read the same numbers.
 *
 * Every change is a new version, applying from a Monday: a past week is
 * held to the goal it had, as a session keeps the program it ran.
 */
// Spec: GOL-1, GOL-2, GOL-3
import type { AppData, Exercise, GoalMeasure, GoalTarget, HeartRate, Session, WeeklyGoal } from "../types";
import { addDays, dayOf } from "./calendar";
import { matchSessions, type GarminActivity } from "./garmin";
import { hrZoneOf, loadHrZones, type HrZones } from "./hr";
import { setHasData } from "./targets";

/** Counters in one goal: a week, not a spreadsheet. Spec: goals.max-targets */
export const MAX_TARGETS = 6;
/** The longest why. Spec: goals.text-length */
export const GOAL_TEXT_LENGTH = 1000;
/** A counter's label is a word or two: it is read on the Den. */
const LABEL_LENGTH = 24;

/* --------------------------------- Weeks ---------------------------------- */

/** The Monday of a local day's week. */
export function weekOf(day: string): string {
  const [y, m, d] = day.split("-").map((x) => Number.parseInt(x, 10));
  const date = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12);
  return addDays(day, -((date.getDay() + 6) % 7));
}

/** The Sunday a week ends on. */
export function weekEnd(week: string): string {
  return addDays(week, 6);
}

/* -------------------------------- Versions -------------------------------- */

/** Every version, oldest written first, numbered from 1. */
export function goalVersions(data: AppData): (WeeklyGoal & { n: number })[] {
  return [...data.goals]
    .sort((a, b) => a.writtenAt.localeCompare(b.writtenAt) || a.id.localeCompare(b.id))
    .map((g, i) => ({ ...g, n: i + 1 }));
}

/**
 * The version a week is held to: the newest written of those applying from
 * that week or before. One with no targets ends the goal; then none.
 */
// Spec: GOL-1
export function goalFor(data: AppData, week: string): (WeeklyGoal & { n: number }) | undefined {
  const g = goalVersions(data).filter((v) => v.from <= week).pop();
  return g !== undefined && g.targets.length > 0 ? g : undefined;
}

/* --------------------------------- Rules ---------------------------------- */

export interface GoalDraft {
  text: string;
  targets: GoalTarget[];
  /** The Monday it applies from. */
  from: string;
  reason?: string | undefined;
}

const whole = (n: number, lo: number, hi: number) => Number.isInteger(n) && n >= lo && n <= hi;

/** Why one measure cannot be counted as written, path first. */
function measureProblems(m: GoalMeasure, at: string): string[] {
  switch (m.kind) {
    case "strength":
      return whole(m.minSets, 1, 40) ? [] : [`${at}.minSets: 1-40 sets`];
    case "hard":
      return [
        ...(whole(m.zone, 1, 5) ? [] : [`${at}.zone: 1-5`]),
        ...(whole(m.minMinutes, 1, 180) ? [] : [`${at}.minMinutes: 1-180`]),
      ];
    case "zoneMinutes":
      return [
        ...(whole(m.from, 1, 5) ? [] : [`${at}.from: 1-5`]),
        ...(whole(m.to, 1, 5) ? [] : [`${at}.to: 1-5`]),
        ...(m.from > m.to ? [`${at}: from ${m.from} is above to ${m.to}`] : []),
      ];
    case "workouts":
      return whole(m.minMinutes, 1, 600) ? [] : [`${at}.minMinutes: 1-600`];
  }
}

/** The most a week can sensibly ask: 3 a day of anything counted, or 40 h of minutes. */
const maxOf = (m: GoalMeasure) => (m.kind === "zoneMinutes" ? 2400 : 21);

/**
 * Every reason a goal cannot be kept as written, each with its path, for
 * the model to fix. `thisWeek` is the current Monday: a past week keeps
 * the goal it had.
 */
// Spec: GOL-2, GOL-4
export function goalProblems(draft: GoalDraft, thisWeek: string): string[] {
  const problems: string[] = [];
  const text = draft.text.trim();
  if (text === "") problems.push("text: say in a few lines what the weeks are for");
  if (text.length > GOAL_TEXT_LENGTH) problems.push(`text: ${text.length} characters; at most ${GOAL_TEXT_LENGTH}`);
  if (weekOf(draft.from) !== draft.from) problems.push(`from: ${draft.from} is not a Monday`);
  else if (draft.from < thisWeek) problems.push(`from: ${draft.from} has passed; a goal applies from this week (${thisWeek}) or a later Monday`);
  if (draft.targets.length > MAX_TARGETS) problems.push(`targets: ${draft.targets.length}; at most ${MAX_TARGETS}`);
  const seen = new Set<string>();
  draft.targets.forEach((t, i) => {
    const at = `targets[${i}]`;
    const label = t.label.trim();
    if (label === "" || label.length > LABEL_LENGTH) problems.push(`${at}.label: 1-${LABEL_LENGTH} characters, a word or two`);
    if (seen.has(label.toLowerCase())) problems.push(`${at}.label: "${label}" is used twice`);
    seen.add(label.toLowerCase());
    problems.push(...measureProblems(t.measure, `${at}.measure`));
    const max = maxOf(t.measure);
    if (!whole(t.goal, 1, max)) problems.push(`${at}.goal: a whole number, 1-${max}`);
    if (t.cap !== undefined && !(whole(t.cap, 1, max) && t.cap >= t.goal)) problems.push(`${at}.cap: a whole number from goal (${t.goal}) to ${max}`);
  });
  return problems;
}

const sameGoal = (a: Pick<WeeklyGoal, "text" | "targets">, b: Pick<WeeklyGoal, "text" | "targets">) =>
  a.text === b.text && JSON.stringify(a.targets) === JSON.stringify(b.targets);

/**
 * The data with a new version of the weekly goal, or why not. Nothing
 * changes when the week it applies from is already held to exactly this.
 */
// Spec: GOL-1, GOL-4
export function withGoal(
  data: AppData,
  draft: GoalDraft,
  id: string,
  now: string,
  thisWeek: string,
): { data: AppData; goal: WeeklyGoal; unchanged: boolean } | { problems: string[] } {
  const problems = goalProblems(draft, thisWeek);
  if (problems.length > 0) return { problems };
  const targets: GoalTarget[] = draft.targets.map((t) => ({
    label: t.label.trim(),
    measure: t.measure,
    goal: t.goal,
    ...(t.cap !== undefined ? { cap: t.cap } : {}),
  }));
  const text = draft.text.trim();
  const before = goalVersions(data).filter((v) => v.from <= draft.from).pop();
  if (before?.from === draft.from && sameGoal(before, { text, targets })) return { data, goal: before, unchanged: true };
  const reason = draft.reason?.trim();
  const goal: WeeklyGoal = { id, from: draft.from, writtenAt: now, text, targets, ...(reason ? { reason } : {}) };
  return { data: { ...data, goals: [...data.goals, goal] }, goal, unchanged: false };
}

/* -------------------------------- Counting -------------------------------- */

/**
 * One workout as the goals see it: a finished Varg session (with the watch
 * activity it overlaps, if any), or a watch activity Varg never saw.
 */
export interface Workout {
  /** The session's id, or "garmin-<id>". */
  key: string;
  day: string;
  name: string;
  minutes: number;
  /** Seconds in heart-rate zones 1-5; undefined when nothing measured it. */
  zones?: number[];
  zoneSource?: "watch" | "strap";
  /** Logged, done sets of weight × reps exercises. */
  weightedSets: number;
}

export interface WorkoutInput {
  sessions: readonly Session[];
  exercises: readonly Exercise[];
  activities: readonly GarminActivity[];
  /** The owner's zones, for the strap's recording. */
  zones: HrZones | null;
}

/** Five zones, whatever length Garmin sent. */
const five = (z: readonly number[]) => [0, 1, 2, 3, 4].map((i) => z[i] ?? 0);

/** Seconds per zone from the strap's trace; undefined without zones or readings. */
export function strapZones(hr: HeartRate, zones: HrZones | null): number[] | undefined {
  if (!zones) return undefined;
  const out = [0, 0, 0, 0, 0];
  let any = false;
  for (const bpm of hr.trace) {
    if (bpm <= 0) continue;
    any = true;
    const z = hrZoneOf(bpm, zones);
    if (z >= 1) out[z - 1] = (out[z - 1] ?? 0) + hr.every;
  }
  return any ? out : undefined;
}

/**
 * Every workout, oldest first. The watch is the source of truth for heart
 * rate (CLAUDE.md, Heart rate): a session it overlaps takes its zones, and
 * the strap's recording only fills in when there is none. Each activity
 * counts once: matched to a session, or on its own.
 */
// Spec: GOL-3
export function workoutsOf(i: WorkoutInput): Workout[] {
  const finished = i.sessions.filter((s) => s.finishedAt !== undefined);
  const matches = matchSessions([...finished], [...i.activities]);
  const matched = new Set([...matches.values()].map((a) => a.id));
  const weighted = new Set(i.exercises.filter((e) => e.metric === "weight_reps").map((e) => e.id));
  const sessions = finished.map((s): Workout => {
    const start = new Date(s.date).getTime();
    const end = new Date(s.finishedAt ?? s.date).getTime();
    const watch = matches.get(s.id)?.hrZones;
    const strap = watch === undefined && s.heartRate ? strapZones(s.heartRate, i.zones) : undefined;
    const measured: Pick<Workout, "zones" | "zoneSource"> = watch !== undefined ? { zones: five(watch), zoneSource: "watch" } : strap !== undefined ? { zones: strap, zoneSource: "strap" } : {};
    return {
      key: s.id,
      day: dayOf(start),
      name: s.name,
      minutes: Math.max(0, Math.round((end - start) / 60000)),
      ...measured,
      weightedSets: s.entries
        .filter((e) => weighted.has(e.exerciseId))
        .reduce((n, e) => n + e.sets.filter((x) => x.done && setHasData(x)).length, 0),
    };
  });
  const watchOnly = i.activities.filter((a) => !matched.has(a.id)).map((a): Workout => {
    const measured: Pick<Workout, "zones" | "zoneSource"> = a.hrZones !== undefined ? { zones: five(a.hrZones), zoneSource: "watch" } : {};
    return { key: `garmin-${a.id}`, day: dayOf(a.start), name: a.name, minutes: Math.round(a.seconds / 60), ...measured, weightedSets: 0 };
  });
  return [...sessions, ...watchOnly].sort((a, b) => a.day.localeCompare(b.day) || a.key.localeCompare(b.key));
}

/** The workouts as the app holds them now: the sessions, the watch's cache, the zones in Skipan. */
export function workoutsNow(data: AppData, activities: readonly GarminActivity[]): Workout[] {
  return workoutsOf({ sessions: data.sessions, exercises: data.exercises, activities, zones: loadHrZones() });
}

/** Seconds in zones `from` to `to` (1-5). */
const inZones = (w: Workout, from: number, to: number) => (w.zones ?? []).slice(from - 1, to).reduce((a, b) => a + b, 0);

/** The measure needs heart rate: a workout without it cannot count. */
export function needsHeartRate(m: GoalMeasure): boolean {
  return m.kind === "hard" || m.kind === "zoneMinutes";
}

/** What one workout adds to a measure: 1 or 0 workouts, or minutes. */
export function contribution(m: GoalMeasure, w: Workout): number {
  switch (m.kind) {
    case "strength": return w.weightedSets >= m.minSets ? 1 : 0;
    case "hard": return inZones(w, m.zone, 5) >= m.minMinutes * 60 ? 1 : 0;
    case "zoneMinutes": return inZones(w, m.from, m.to) / 60;
    case "workouts": return w.minutes >= m.minMinutes ? 1 : 0;
  }
}

export interface TargetProgress {
  target: GoalTarget;
  /** Workouts counted, or whole minutes. */
  value: number;
  met: boolean;
  over: boolean;
  /** The workouts that added to it. */
  counted: Workout[];
}

export interface WeekProgress {
  week: string;
  goal: (WeeklyGoal & { n: number }) | undefined;
  targets: TargetProgress[];
  workouts: Workout[];
  /** Workouts with no heart rate, when a counter needs it: they count toward none of those. */
  noHeartRate: Workout[];
}

/** One week against the goal it is held to. */
// Spec: GOL-3
export function weekProgress(data: AppData, week: string, all: readonly Workout[]): WeekProgress {
  const goal = goalFor(data, week);
  const workouts = all.filter((w) => weekOf(w.day) === week);
  const targets = (goal?.targets ?? []).map((target): TargetProgress => {
    const counted = workouts.filter((w) => contribution(target.measure, w) > 0);
    const sum = counted.reduce((n, w) => n + contribution(target.measure, w), 0);
    const value = Math.floor(sum + 1e-9);
    return { target, value, met: value >= target.goal, over: target.cap !== undefined && value > target.cap, counted };
  });
  const hr = goal?.targets.some((t) => needsHeartRate(t.measure)) === true;
  return { week, goal, targets, workouts, noHeartRate: hr ? workouts.filter((w) => w.zones === undefined) : [] };
}

/* --------------------------------- Labels --------------------------------- */

/** "3 / 3", "95 / 150 min". */
export function progressLabel(p: TargetProgress): string {
  const unit = p.target.measure.kind === "zoneMinutes" ? " min" : "";
  return `${p.value} / ${p.target.goal}${unit}`;
}

/** What a measure counts, in a line: for Mímir, and under a counter. */
export function measureLabel(m: GoalMeasure): string {
  switch (m.kind) {
    case "strength": return `workouts with ${m.minSets}+ weighted sets`;
    case "hard": return `workouts with ${m.minMinutes}+ min in zone ${m.zone}${m.zone < 5 ? "+" : ""}`;
    case "zoneMinutes": return `minutes in zone ${m.from}${m.to !== m.from ? `-${m.to}` : ""}`;
    case "workouts": return `workouts of ${m.minMinutes}+ min`;
  }
}
