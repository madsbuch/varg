/**
 * Progress: every metric Varg tracks as a dated series over all the
 * history it holds (.spec/form.json, FRM-9). The Form's charts and Mímir's
 * get_progress read these, never a copy: the record is the Garmin cache
 * (kept for good, backfilled to where Garmin's history starts) and Varg's
 * own sessions. Pure.
 */
// Spec: FRM-9
import type { Exercise, Session } from "../types";
import type { GarminActivity } from "./garmin";
import type { GarminDay, GarminDetail } from "./garmin-days";
import { estimate1RM } from "./units";
import { STEADY_VI } from "./form";

export type Point = [string, number];

/** How a metric is gathered: a value per day, per effort, or a sum per week. */
export type Gather = "daily" | "point" | "weekly";

export interface MetricDef {
  id: MetricId;
  label: string;
  unit: string;
  digits: number;
  /** Which way is progress, for the change's sign; "none" when neither. */
  better: "up" | "down" | "none";
  gather: Gather;
}

export type MetricId =
  | "restingHr" | "hrv" | "sleepScore" | "sleepHours" | "sleepHr" | "stress" | "vo2max" | "vo2maxCycling" | "weight" | "bodyFat"
  | "ftp" | "best20" | "rideEf" | "runEf" | "decoupling" | "hrr" | "watchRecovery" | "load" | "hours" | "intensity";

export const METRICS: readonly MetricDef[] = [
  { id: "restingHr", label: "Resting HR", unit: "bpm", digits: 0, better: "down", gather: "daily" },
  { id: "hrv", label: "HRV", unit: "ms", digits: 0, better: "up", gather: "daily" },
  { id: "sleepScore", label: "Sleep score", unit: "", digits: 0, better: "up", gather: "daily" },
  { id: "sleepHours", label: "Sleep", unit: "h", digits: 1, better: "none", gather: "daily" },
  { id: "sleepHr", label: "Sleeping HR", unit: "bpm", digits: 0, better: "down", gather: "daily" },
  { id: "stress", label: "Stress", unit: "", digits: 0, better: "down", gather: "daily" },
  { id: "vo2max", label: "VO2max", unit: "", digits: 1, better: "up", gather: "daily" },
  { id: "vo2maxCycling", label: "VO2max bike", unit: "", digits: 1, better: "up", gather: "daily" },
  { id: "weight", label: "Weight", unit: "kg", digits: 1, better: "none", gather: "daily" },
  { id: "bodyFat", label: "Body fat", unit: "%", digits: 1, better: "down", gather: "daily" },
  { id: "ftp", label: "FTP", unit: "W", digits: 0, better: "up", gather: "point" },
  { id: "best20", label: "Best 20 min", unit: "W", digits: 0, better: "up", gather: "point" },
  { id: "rideEf", label: "Ride EF", unit: "W/bpm", digits: 2, better: "up", gather: "point" },
  { id: "runEf", label: "Run EF", unit: "", digits: 2, better: "up", gather: "point" },
  { id: "decoupling", label: "Decoupling", unit: "%", digits: 1, better: "down", gather: "point" },
  { id: "hrr", label: "HRR 60 s", unit: "bpm", digits: 0, better: "up", gather: "point" },
  { id: "watchRecovery", label: "Watch recovery", unit: "bpm", digits: 0, better: "none", gather: "point" },
  { id: "load", label: "Load", unit: "/wk", digits: 0, better: "none", gather: "weekly" },
  { id: "hours", label: "Training", unit: "h/wk", digits: 1, better: "none", gather: "weekly" },
  { id: "intensity", label: "Intensity min", unit: "/wk", digits: 0, better: "none", gather: "weekly" },
];

export function metricDef(id: MetricId): MetricDef {
  const m = METRICS.find((x) => x.id === id);
  return m ?? { id, label: id, unit: "", digits: 0, better: "none", gather: "daily" };
}

export interface ProgressInput {
  days: readonly GarminDay[];
  activities: readonly GarminActivity[];
  details: readonly GarminDetail[];
  sessions: readonly Session[];
  exercises: readonly Exercise[];
  /** Pairs of Varg session id → the watch activity it overlaps (matchSessions). */
  matched: ReadonlyMap<string, GarminActivity>;
  dayOf: (ms: number) => string;
}

const onFoot = (type: string) => /run|walk|hik/i.test(type);
const sortPoints = (p: Point[]) => p.sort((a, b) => a[0].localeCompare(b[0]));

function daily(days: readonly GarminDay[], pick: (d: GarminDay) => number | undefined): Point[] {
  return days.flatMap((d): Point[] => { const v = pick(d); return v === undefined ? [] : [[d.date, v]]; });
}

/** The sums of `values` per Monday-week, every week between the first and the last (empty weeks are 0). */
function weekly(values: Point[], weekOf: (day: string) => string, addWeeks: (w: string) => string): Point[] {
  if (values.length === 0) return [];
  const sums = new Map<string, number>();
  for (const [d, v] of values) { const w = weekOf(d); sums.set(w, (sums.get(w) ?? 0) + v); }
  const weeks = [...sums.keys()].sort();
  const out: Point[] = [];
  const last = weeks[weeks.length - 1] ?? "";
  for (let w = weeks[0] ?? ""; w <= last; w = addWeeks(w)) out.push([w, sums.get(w) ?? 0]);
  return out;
}

/** One metric over all the history, oldest first. */
export function seriesOf(id: MetricId, i: ProgressInput): Point[] {
  const details = new Map(i.details.map((d) => [d.id, d]));
  const actDay = (a: GarminActivity) => i.dayOf(a.start);
  const addWeek = (w: string) => addDaysIso(w, 7);
  const efforts = (pick: (a: GarminActivity, d: GarminDetail) => number | undefined) =>
    sortPoints(i.activities.flatMap((a): Point[] => {
      const d = details.get(a.id);
      const v = d ? pick(a, d) : undefined;
      return v === undefined ? [] : [[actDay(a), v]];
    }));
  const steady = (d: GarminDetail) => d.stream !== undefined && (d.stream.output === "speed" || (d.stream.vi !== undefined && d.stream.vi <= STEADY_VI));
  switch (id) {
    case "restingHr": return daily(i.days, (d) => d.restingHr);
    case "hrv": return daily(i.days, (d) => d.hrv);
    case "sleepScore": return daily(i.days, (d) => d.sleepScore);
    case "sleepHours": return daily(i.days, (d) => (d.sleepSeconds === undefined ? undefined : d.sleepSeconds / 3600));
    case "sleepHr": return daily(i.days, (d) => d.sleepHr);
    case "stress": return daily(i.days, (d) => d.stressAvg);
    case "vo2max": return daily(i.days, (d) => d.vo2max);
    case "vo2maxCycling": return daily(i.days, (d) => d.vo2maxCycling);
    case "weight": return daily(i.days, (d) => d.weight);
    case "bodyFat": return daily(i.days, (d) => d.bodyFat);
    case "ftp": return efforts((a, d) => (onFoot(a.type) ? undefined : d.ftp));
    case "best20":
      return sortPoints(i.activities.flatMap((a): Point[] => {
        const w = onFoot(a.type) ? undefined : a.bestPower?.find(([s]) => s === 1200)?.[1];
        return w === undefined ? [] : [[actDay(a), w]];
      }));
    case "rideEf": return efforts((a, d) => (!onFoot(a.type) && d.stream?.output === "power" && steady(d) ? d.stream.ef : undefined));
    case "runEf": return efforts((a, d) => (onFoot(a.type) && d.stream?.output === "speed" ? d.stream.ef : undefined));
    case "decoupling": return efforts((_a, d) => (steady(d) ? d.stream?.decoupling : undefined));
    case "watchRecovery": return efforts((_a, d) => d.recoveryHr);
    case "hrr":
      return sortPoints(i.sessions.flatMap((s): Point[] => {
        const r = s.heartRate?.recovery;
        return r && s.finishedAt ? [[i.dayOf(new Date(s.date).getTime()), r.start - r.after60]] : [];
      }));
    case "load": return weekly(i.activities.flatMap((a): Point[] => (a.load === undefined ? [] : [[actDay(a), a.load]])), mondayOf, addWeek);
    case "intensity": return weekly(daily(i.days, (d) => ((d.moderateMinutes ?? 0) + 2 * (d.vigorousMinutes ?? 0)) || undefined), mondayOf, addWeek);
    case "hours": {
      // The watch's time, and Varg's for sessions the watch did not record: never both.
      const watch = i.activities.map((a): Point => [actDay(a), a.seconds / 3600]);
      const varg = i.sessions.flatMap((s): Point[] => {
        if (!s.finishedAt || i.matched.has(s.id)) return [];
        const h = (new Date(s.finishedAt).getTime() - new Date(s.date).getTime()) / 3600e3;
        return h > 0 && h < 12 ? [[i.dayOf(new Date(s.date).getTime()), h]] : [];
      });
      return weekly([...watch, ...varg], mondayOf, addWeek);
    }
  }
}

/* --------------------------------- Lifts ---------------------------------- */

export interface LiftSeries {
  exerciseId: string;
  name: string;
  /** "e1rm": Epley estimate of the best set, kg. "reps": most reps in a set. */
  kind: "e1rm" | "reps";
  points: Point[];
}

/**
 * Per exercise logged in Varg, its best per session: the estimated one-rep
 * max of the best weighted set, or the most reps of a bodyweight set. Only
 * sets marked done count; a set over 12 reps is no estimate of a max.
 */
export function liftSeries(i: Pick<ProgressInput, "sessions" | "exercises" | "dayOf">): LiftSeries[] {
  const byId = new Map(i.exercises.map((e) => [e.id, e]));
  const out = new Map<string, LiftSeries>();
  for (const s of i.sessions) {
    if (!s.finishedAt) continue;
    const day = i.dayOf(new Date(s.date).getTime());
    for (const e of s.entries) {
      const ex = byId.get(e.exerciseId);
      if (!ex || (ex.metric !== "weight_reps" && ex.metric !== "reps")) continue;
      const done = e.sets.filter((x) => x.done);
      const best = ex.metric === "weight_reps"
        ? Math.max(0, ...done.flatMap((x) => (x.weight !== undefined && x.reps !== undefined && x.reps <= 12 ? [estimate1RM(x.weight, x.reps)] : [])))
        : Math.max(0, ...done.flatMap((x) => (x.reps !== undefined ? [x.reps] : [])));
      if (best <= 0) continue;
      const key = ex.id;
      const series = out.get(key) ?? { exerciseId: ex.id, name: ex.name, kind: ex.metric === "weight_reps" ? "e1rm" : "reps", points: [] };
      const same = series.points.find((p) => p[0] === day);
      if (same) same[1] = Math.max(same[1], best);
      else series.points.push([day, Math.round(best * 10) / 10]);
      out.set(key, series);
    }
  }
  return [...out.values()].map((l) => ({ ...l, points: sortPoints(l.points) })).sort((a, b) => b.points.length - a.points.length || a.name.localeCompare(b.name));
}

/* ------------------------------- Aggregation ------------------------------- */

/** yyyy-MM-dd moved by n days, in UTC arithmetic (no time zone involved). */
export function addDaysIso(day: string, n: number): string {
  const t = Date.parse(`${day}T12:00:00Z`) + n * 864e5;
  return new Date(t).toISOString().slice(0, 10);
}

/** The Monday of a day's week. */
export function mondayOf(day: string): string {
  const dow = (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
  return addDaysIso(day, -dow);
}

/** Points grouped per week or month, averaged (or summed, or the best). */
export function bucket(points: readonly Point[], by: "week" | "month", agg: "mean" | "sum" | "max" = "mean"): Point[] {
  const groups = new Map<string, number[]>();
  for (const [d, v] of points) {
    const k = by === "week" ? mondayOf(d) : `${d.slice(0, 7)}-01`;
    const g = groups.get(k) ?? [];
    g.push(v);
    groups.set(k, g);
  }
  return [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, vs]): Point => [k, agg === "sum" ? vs.reduce((a, b) => a + b, 0) : agg === "max" ? Math.max(...vs) : vs.reduce((a, b) => a + b, 0) / vs.length]);
}

export interface Summary {
  first?: Point | undefined;
  last?: Point | undefined;
  min?: number | undefined;
  max?: number | undefined;
  /** Mean of the last quarter of the range against the first quarter's. */
  change?: number | undefined;
}

/** What a range of a series says: where it started and ended, its extremes, and the change. */
export function summarize(points: readonly Point[]): Summary {
  if (points.length === 0) return {};
  const values = points.map(([, v]) => v);
  const q = Math.max(1, Math.floor(points.length / 4));
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  return {
    first: points[0],
    last: points[points.length - 1],
    min: Math.min(...values),
    max: Math.max(...values),
    change: points.length >= 2 ? mean(values.slice(-q)) - mean(values.slice(0, q)) : undefined,
  };
}

/** The points since `from` (inclusive). */
export const since = (points: readonly Point[], from: string): Point[] => points.filter(([d]) => d >= from);

/* ------------------------------ For Mímir --------------------------------- */

/** How each metric becomes one number per month. */
const MONTHLY: Readonly<Record<MetricId, "mean" | "max" | "last">> = {
  restingHr: "mean", hrv: "mean", sleepScore: "mean", sleepHours: "mean", sleepHr: "mean", stress: "mean",
  vo2max: "last", vo2maxCycling: "last", weight: "mean", bodyFat: "mean",
  ftp: "max", best20: "max", rideEf: "mean", runEf: "mean", decoupling: "mean", hrr: "mean", watchRecovery: "mean",
  load: "mean", hours: "mean", intensity: "mean",
};

export interface ProgressTable {
  /** The first day anything was recorded. */
  since?: string | undefined;
  /** One row per month, oldest first: each metric's monthly value (weekly ones as the mean week). */
  months: ({ month: string; sessions: number } & Partial<Record<MetricId, number>>)[];
  /** Per lift, its best per month. */
  lifts: { exercise: string; kind: "e1rm" | "reps"; unit: string; months: Record<string, number> }[];
}

/**
 * Every metric, month by month, for the last `months` months (Spec: FRM-10).
 * Rounded to each metric's digits; a month without a value has none.
 */
// Spec: FRM-10
export function progressTable(i: ProgressInput, months: number, today: string): ProgressTable {
  const fromMonth = (() => {
    const [y, m] = today.split("-").map((x) => Number.parseInt(x, 10));
    const k = (y ?? 1970) * 12 + ((m ?? 1) - 1) - (months - 1);
    return `${Math.floor(k / 12)}-${((k % 12) + 1).toString().padStart(2, "0")}`;
  })();
  const rows = new Map<string, { month: string; sessions: number } & Partial<Record<MetricId, number>>>();
  const row = (month: string) => {
    const r = rows.get(month) ?? { month, sessions: 0 };
    rows.set(month, r);
    return r;
  };
  let first: string | undefined;
  for (const m of METRICS) {
    const pts = seriesOf(m.id, i);
    if (pts[0] && (first === undefined || pts[0][0] < first)) first = pts[0][0];
    const how = MONTHLY[m.id];
    const groups = new Map<string, number[]>();
    for (const [d, v] of pts) {
      const month = d.slice(0, 7);
      if (month < fromMonth) continue;
      const g = groups.get(month) ?? [];
      g.push(v);
      groups.set(month, g);
    }
    for (const [month, vs] of groups) {
      const v = how === "max" ? Math.max(...vs) : how === "last" ? (vs[vs.length - 1] ?? 0) : vs.reduce((a, b) => a + b, 0) / vs.length;
      row(month)[m.id] = Math.round(v * 10 ** m.digits) / 10 ** m.digits;
    }
  }
  for (const s of i.sessions) {
    if (!s.finishedAt) continue;
    const month = i.dayOf(new Date(s.date).getTime()).slice(0, 7);
    if (month >= fromMonth) row(month).sessions++;
  }
  const lifts = liftSeries(i).map((l) => {
    const best: Record<string, number> = {};
    for (const [d, v] of l.points) {
      const month = d.slice(0, 7);
      if (month < fromMonth) continue;
      best[month] = Math.max(best[month] ?? 0, v);
    }
    return { exercise: l.name, kind: l.kind, unit: l.kind === "e1rm" ? "kg" : "reps", months: best };
  }).filter((l) => Object.keys(l.months).length > 0);
  return { since: first, months: [...rows.values()].sort((a, b) => a.month.localeCompare(b.month)), lifts };
}
