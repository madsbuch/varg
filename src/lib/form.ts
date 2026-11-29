/**
 * Form: the owner's current performance, measured, never guessed
 * (.spec/form.json). Everything here is a pure function of what Garmin sent
 * (garmin.ts, garmin-days.ts) and what Varg recorded (the strap's recovery
 * after a workout), so Mímir's `get_form` and the Saga's Form read the same
 * numbers. Thresholds are named constants with why; a flag is a short label
 * with its numbers ("RHR +6"), never advice.
 */
// Spec: FRM-4
import type { Session } from "../types";
import type { GarminActivity, GarminFtp, GarminReadiness } from "./garmin";
import type { FitnessAge, GarminDay, GarminDetail, GarminZones } from "./garmin-days";
import { defaultZones } from "./garmin-days";

/** Days of history a baseline is the median of (today excluded). */
export const BASELINE_DAYS = 28;
/** A baseline needs at least this many measured days. */
const MIN_BASELINE = 7;
/** Resting heart rate this far over its baseline is incomplete recovery. */
export const RHR_FLAG_BPM = 5;
/** Sleep score under this is a flag. */
export const SLEEP_FLAG_SCORE = 60;
/** Acute load over 1.5× chronic is the spike that injures. */
export const LOAD_FLAG_RATIO = 1.5;
/** A ride steadier than this (NP / average power) is judged for drift. */
export const STEADY_VI = 1.1;
/** Decoupling at or under this on a steady effort is a sound aerobic base. */
export const DECOUPLING_OK = 5;
/** Efficiency and power are compared over this many recent days… */
export const RECENT_DAYS = 28;
/** …against the stretch this many days before them. */
export const BEFORE_DAYS = 56;
/** The power curve's durations, seconds. */
export const CURVE = [5, 60, 300, 1200, 3600] as const;

export interface Baseline {
  /** Today's (last night's) value. */
  now?: number | undefined;
  /** Median of the BASELINE_DAYS before today. */
  baseline?: number | undefined;
  /** now − baseline. */
  delta?: number | undefined;
  /** The last 30 days, oldest first, for the sparkline. */
  series: [string, number][];
}

export interface EffortPoint {
  date: string;
  name: string;
  type: string;
  minutes: number;
  output: "power" | "speed";
  /** W/bpm, or m/min per bpm. */
  ef: number;
  decoupling: number;
  vi?: number | undefined;
  hr: number;
  /** W, or m/min. */
  out: number;
  steady: boolean;
}

export interface Change {
  recent: number;
  before: number;
  /** % */
  change: number;
}

export interface Form {
  asOf: string;
  readiness: {
    restingHr: Baseline;
    hrv: Baseline & { weekly?: number | undefined; balancedLow?: number | undefined; balancedHigh?: number | undefined; status?: string | undefined };
    sleep: Baseline & { hours?: number | undefined; needHours?: number | undefined; avg7Hours?: number | undefined; deepMinutes?: number | undefined; remMinutes?: number | undefined };
    sleepHr: Baseline;
    respiration: Baseline;
    stress: Baseline;
    bodyBatteryAtWake?: number | undefined;
    /** Short labels with their numbers; empty when all is in range. */
    flags: string[];
  };
  engine: {
    vo2max: Baseline & { change90?: number | undefined };
    vo2maxCycling: Baseline & { change90?: number | undefined };
    ftp?: number | undefined;
    /** 95 % of the best 20 minutes in the recent days. */
    ftpEstimate?: number | undefined;
    wPerKg?: number | undefined;
    /** Best average power per duration: recent days and the whole year. */
    curve: { seconds: number; recent?: number | undefined; year?: number | undefined }[];
    rides: EffortPoint[];
    runs: EffortPoint[];
    rideEf?: Change | undefined;
    runEf?: Change | undefined;
    zones?: GarminZones | undefined;
  };
  recovery: {
    /** Varg's own: the strap's drop in the 60 s after a workout. */
    strap: { date: string; name: string; start: number; after60: number; drop: number }[];
    /** The watch's recovery heart rate per activity. */
    watch: { date: string; name: string; recoveryHr: number }[];
    /** Average strap drop over the recent days. */
    avgDrop?: number | undefined;
  };
  load: {
    /** Garmin training load, last 7 days. */
    acute: number;
    /** Weekly average of the last 28 days. */
    chronic: number;
    ratio?: number | undefined;
    /** Intensity minutes, last 7 days (vigorous count double, as Garmin counts). */
    intensityMinutes: number;
    /** Load per day, last 14 days, oldest first. */
    daily: [string, number][];
    /** Training effect labels of the last 28 days, counted. */
    focus: [string, number][];
  };
  body: {
    weight: Baseline & { change30?: number | undefined };
    bodyFat?: number | undefined;
    fitnessAge?: FitnessAge | undefined;
  };
  /** Garmin's last sync, ISO; undefined when Garmin is not connected. */
  lastSync?: string | undefined;
}

export interface FormInput {
  today: string;
  days: readonly GarminDay[];
  activities: readonly GarminActivity[];
  details: readonly GarminDetail[];
  sessions: readonly Session[];
  readiness?: GarminReadiness | undefined;
  ftp?: GarminFtp | undefined;
  zones?: readonly GarminZones[] | undefined;
  fitnessAge?: FitnessAge | undefined;
  lastSync?: string | undefined;
  /** `today` moved by n days. */
  addDays: (day: string, n: number) => string;
  /** The local day of a moment. */
  dayOf: (ms: number) => string;
}

const round = (v: number, d = 0) => Math.round(v * 10 ** d) / 10 ** d;

function median(xs: number[]): number | undefined {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

const mean = (xs: number[]): number | undefined => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);

/** A day field's value today, its baseline, and the last 30 days. */
export function baseline(days: readonly GarminDay[], today: string, from: string, pick: (d: GarminDay) => number | undefined, digits = 0): Baseline {
  const byDate = new Map(days.map((d) => [d.date, d]));
  const t = byDate.get(today);
  const now = t ? pick(t) : undefined;
  const before = days.filter((d) => d.date < today && d.date >= from).map(pick).filter((v): v is number => v !== undefined);
  const b = before.length >= MIN_BASELINE ? median(before) : undefined;
  const series = days
    .slice(-31)
    .flatMap((d): [string, number][] => { const v = pick(d); return v === undefined ? [] : [[d.date, round(v, digits)]]; });
  return {
    now: now === undefined ? undefined : round(now, digits),
    baseline: b === undefined ? undefined : round(b, digits),
    delta: now !== undefined && b !== undefined ? round(now - b, digits) : undefined,
    series,
  };
}

/** The latest value at or before `day`, and its change from the value `n` days earlier. */
function latestWithChange(days: readonly GarminDay[], from: string, pick: (d: GarminDay) => number | undefined): { now?: number | undefined; change?: number | undefined } {
  const has = days.filter((d) => pick(d) !== undefined);
  const last = has[has.length - 1];
  const raw = last ? pick(last) : undefined;
  const now = raw === undefined ? undefined : round(raw, 1);
  const then = [...has].reverse().find((d) => d.date <= from);
  const was = then ? pick(then) : undefined;
  return { now, change: now !== undefined && was !== undefined ? round(now - was, 1) : undefined };
}

/** Running, walking, hiking: their power and pace are not the bike's. */
const isOnFoot = (type: string) => /run|walk|hik/i.test(type);

/**
 * Mean efficiency of the steady efforts recently against the stretch
 * before, in the output of the newest (W per beat and pace per beat do not mix).
 */
function change(points: readonly EffortPoint[], recentFrom: string, beforeFrom: string): Change | undefined {
  const output = points[0]?.output;
  const same = points.filter((p) => p.steady && p.output === output);
  const recent = mean(same.filter((p) => p.date >= recentFrom).map((p) => p.ef));
  const before = mean(same.filter((p) => p.date < recentFrom && p.date >= beforeFrom).map((p) => p.ef));
  if (recent === undefined || before === undefined || before <= 0) return undefined;
  return { recent: round(recent, 2), before: round(before, 2), change: round(((recent - before) / before) * 100, 1) };
}

/** Everything measured, as of `today`. */
export function formOf(i: FormInput): Form {
  const { today, days, addDays, dayOf } = i;
  const from = addDays(today, -BASELINE_DAYS);
  const recentFrom = addDays(today, -RECENT_DAYS + 1);
  const beforeFrom = addDays(recentFrom, -BEFORE_DAYS);
  const byDate = new Map(days.map((d) => [d.date, d]));
  const t = byDate.get(today);

  // --- Readiness ---
  const restingHr = baseline(days, today, from, (d) => d.restingHr);
  if (restingHr.now === undefined && i.readiness?.date === today && i.readiness.restingHr !== undefined) {
    restingHr.now = i.readiness.restingHr;
    restingHr.delta = restingHr.baseline !== undefined ? restingHr.now - restingHr.baseline : undefined;
  }
  const hrvB = baseline(days, today, from, (d) => d.hrv);
  const hrv = {
    ...hrvB,
    weekly: t?.hrvWeekly,
    balancedLow: t?.hrvBalancedLow ?? [...days].reverse().find((d) => d.hrvBalancedLow !== undefined)?.hrvBalancedLow,
    balancedHigh: t?.hrvBalancedHigh ?? [...days].reverse().find((d) => d.hrvBalancedHigh !== undefined)?.hrvBalancedHigh,
    status: t?.hrvStatus,
  };
  const sleepB = baseline(days, today, from, (d) => d.sleepScore);
  const last7 = days.filter((d) => d.date > addDays(today, -7) && d.date <= today);
  const avg7 = mean(last7.map((d) => d.sleepSeconds).filter((v): v is number => v !== undefined));
  const sleep = {
    ...sleepB,
    hours: t?.sleepSeconds !== undefined ? round(t.sleepSeconds / 3600, 1) : undefined,
    needHours: t?.sleepNeedMinutes !== undefined ? round(t.sleepNeedMinutes / 60, 1) : undefined,
    avg7Hours: avg7 !== undefined ? round(avg7 / 3600, 1) : undefined,
    deepMinutes: t?.deepSeconds !== undefined ? round(t.deepSeconds / 60) : undefined,
    remMinutes: t?.remSeconds !== undefined ? round(t.remSeconds / 60) : undefined,
  };
  const sleepHr = baseline(days, today, from, (d) => d.sleepHr);
  const respiration = baseline(days, today, from, (d) => d.sleepRespiration ?? d.respiration, 1);
  const stress = baseline(days, today, from, (d) => d.stressAvg);
  const bodyBatteryAtWake = i.readiness?.date === today ? i.readiness.bodyBatteryAtWake : undefined;

  // --- Load ---
  const inDays = (a: GarminActivity, n: number) => dayOf(a.start) > addDays(today, -n) && dayOf(a.start) <= today;
  const loadOf = (n: number) => i.activities.filter((a) => inDays(a, n)).reduce((s, a) => s + (a.load ?? 0), 0);
  const acute = round(loadOf(7));
  const chronic = round(loadOf(28) / 4);
  const ratio = chronic > 0 ? round(acute / chronic, 2) : undefined;
  const intensityMinutes = last7.reduce((s, d) => s + (d.moderateMinutes ?? 0) + 2 * (d.vigorousMinutes ?? 0), 0);
  const daily: [string, number][] = Array.from({ length: 14 }, (_, k) => {
    const day = addDays(today, k - 13);
    return [day, round(i.activities.filter((a) => dayOf(a.start) === day).reduce((s, a) => s + (a.load ?? 0), 0))];
  });
  const focusCount = new Map<string, number>();
  for (const a of i.activities) if (inDays(a, 28) && a.teLabel !== undefined) focusCount.set(a.teLabel, (focusCount.get(a.teLabel) ?? 0) + 1);
  const focus = [...focusCount.entries()].sort((a, b) => b[1] - a[1]);

  // --- Engine ---
  const details = new Map(i.details.map((d) => [d.id, d]));
  const efforts = i.activities
    .flatMap((a): EffortPoint[] => {
      const s = details.get(a.id)?.stream;
      if (!s) return [];
      return [{
        date: dayOf(a.start), name: a.name, type: a.type, minutes: round(a.seconds / 60),
        output: s.output, ef: s.ef, decoupling: s.decoupling, vi: s.vi, hr: s.hr,
        out: round((s.first.out + s.second.out) / 2),
        steady: s.output === "speed" || (s.vi !== undefined && s.vi <= STEADY_VI),
      }];
    })
    .sort((a, b) => b.date.localeCompare(a.date));
  const rides = efforts.filter((e) => !isOnFoot(e.type) && e.output === "power");
  const runs = efforts.filter((e) => isOnFoot(e.type));
  const yearFrom = addDays(today, -365);
  const best = (seconds: number, since: string) => {
    let w: number | undefined;
    for (const a of i.activities) {
      if (dayOf(a.start) < since) continue;
      if (isOnFoot(a.type)) continue; // running power is not bike power
      const p = a.bestPower?.find(([s]) => s === seconds)?.[1];
      if (p !== undefined && (w === undefined || p > w)) w = p;
    }
    return w;
  };
  const curve = CURVE.map((seconds) => ({ seconds, recent: best(seconds, addDays(today, -42)), year: best(seconds, yearFrom) }));
  const best20 = curve.find((c) => c.seconds === 1200)?.recent;
  const ftpEstimate = best20 !== undefined ? round(best20 * 0.95) : undefined;
  const weight = baseline(days, today, from, (d) => d.weight, 1);
  const weightNow = [...days].reverse().find((d) => d.weight !== undefined)?.weight;
  const ftp = i.ftp?.watts;
  const vo2 = latestWithChange(days, addDays(today, -90), (d) => d.vo2max);
  const vo2c = latestWithChange(days, addDays(today, -90), (d) => d.vo2maxCycling);

  // --- Recovery ---
  const strap = i.sessions
    .flatMap((s) => {
      const r = s.heartRate?.recovery;
      if (!r || !s.finishedAt) return [];
      return [{ date: dayOf(new Date(s.date).getTime()), name: s.name, start: r.start, after60: r.after60, drop: r.start - r.after60 }];
    })
    .sort((a, b) => b.date.localeCompare(a.date));
  const watch = i.activities
    .flatMap((a) => {
      const r = details.get(a.id)?.recoveryHr;
      return r === undefined ? [] : [{ date: dayOf(a.start), name: a.name, recoveryHr: r }];
    })
    .sort((a, b) => b.date.localeCompare(a.date));
  const avgDrop = mean(strap.filter((s) => s.date >= recentFrom).map((s) => s.drop));

  // --- Flags: labels with their numbers ---
  const flags: string[] = [];
  if (restingHr.delta !== undefined && restingHr.delta >= RHR_FLAG_BPM) flags.push(`RHR +${restingHr.delta}`);
  if (hrv.now !== undefined && hrv.balancedLow !== undefined && hrv.now < hrv.balancedLow) flags.push(`HRV ${hrv.now} < ${hrv.balancedLow}`);
  if (sleep.now !== undefined && sleep.now < SLEEP_FLAG_SCORE) flags.push(`Sleep ${sleep.now}`);
  if (ratio !== undefined && ratio > LOAD_FLAG_RATIO) flags.push(`Load ×${ratio}`);

  return {
    asOf: today,
    readiness: { restingHr, hrv, sleep, sleepHr, respiration, stress, bodyBatteryAtWake, flags },
    engine: {
      vo2max: { ...baseline(days, today, from, (d) => d.vo2max, 1), now: vo2.now, change90: vo2.change },
      vo2maxCycling: { ...baseline(days, today, from, (d) => d.vo2maxCycling, 1), now: vo2c.now, change90: vo2c.change },
      ftp,
      ftpEstimate,
      wPerKg: ftp !== undefined && weightNow !== undefined ? round(ftp / weightNow, 2) : undefined,
      curve,
      rides,
      runs,
      rideEf: change(rides, recentFrom, beforeFrom),
      runEf: change(runs, recentFrom, beforeFrom),
      zones: i.zones ? defaultZones(i.zones) : undefined,
    },
    recovery: { strap, watch, avgDrop: avgDrop === undefined ? undefined : round(avgDrop) },
    load: { acute, chronic, ratio, intensityMinutes, daily, focus },
    body: {
      weight: { ...weight, now: weightNow, change30: latestWithChange(days, addDays(today, -30), (d) => d.weight).change },
      bodyFat: [...days].reverse().find((d) => d.bodyFat !== undefined)?.bodyFat,
      fitnessAge: i.fitnessAge,
    },
    lastSync: i.lastSync,
  };
}
