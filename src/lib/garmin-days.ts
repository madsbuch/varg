/**
 * What Garmin knows about the owner beyond the activities: a day-by-day
 * record of the body (resting heart rate, HRV, sleep, stress, Body Battery,
 * respiration, SpO2, intensity minutes, VO2max, weight), the heart-rate
 * zones and Fitness Age, and per activity what only its detail and its
 * file say (recovery heart rate, RPE, decoupling).
 *
 * Every reader here is pure: Garmin's answer in, Varg's shape and the
 * problems out. garmin.ts fetches; form.ts turns the record into metrics.
 * Each field Garmin may leave out or send as null ("no data").
 *
 * Spec: https://developer.garmin.com/gc-developer-program/personal/swagger-docs/
 */
// Spec: FRM-1, FRM-2
import { z } from "zod";
import { parseAs } from "./schema";

const n = z.number().optional();

/** One local calendar day. Every measurement is optional: a day off the wrist has none. */
export const GarminDaySchema = z.strictObject({
  date: z.string(),
  restingHr: n,
  minHr: n,
  maxHr: n,
  /** HRV, overnight average, ms. */
  hrv: n,
  hrvWeekly: n,
  hrv5MinHigh: n,
  /** Garmin's balanced band for this owner, ms. */
  hrvBalancedLow: n,
  hrvBalancedHigh: n,
  hrvStatus: z.string().optional(),
  sleepSeconds: n,
  sleepScore: n,
  deepSeconds: n,
  lightSeconds: n,
  remSeconds: n,
  awakeSeconds: n,
  sleepHr: n,
  sleepRespiration: n,
  sleepStress: n,
  /** Garmin's sleep need for the night, minutes. */
  sleepNeedMinutes: n,
  stressAvg: n,
  stressMax: n,
  bodyBatteryHigh: n,
  bodyBatteryLow: n,
  bodyBatteryCharged: n,
  bodyBatteryDrained: n,
  respiration: n,
  spo2: n,
  moderateMinutes: n,
  vigorousMinutes: n,
  steps: n,
  activeKcal: n,
  vo2max: n,
  vo2maxCycling: n,
  /** kg */
  weight: n,
  bodyFat: n,
  muscleMass: n,
});
export type GarminDay = z.infer<typeof GarminDaySchema>;
export type DayPatch = Partial<Omit<GarminDay, "date">> & { date: string };

/** Garmin's heart-rate zones for one sport ("DEFAULT", "RUNNING", "CYCLING"). */
export const GarminZonesSchema = z.strictObject({
  sport: z.string(),
  method: z.string().optional(),
  floors: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()]),
  max: z.number(),
  restingHr: n,
  ltHr: n,
});
export type GarminZones = z.infer<typeof GarminZonesSchema>;

export const FitnessAgeSchema = z.strictObject({
  age: n,
  fitnessAge: z.number(),
  achievable: n,
  previous: n,
  /** Each component's value and target ("rhr": 55 → 50…). */
  components: z.array(z.strictObject({ name: z.string(), value: n, target: n, potentialAge: n })),
});
export type FitnessAge = z.infer<typeof FitnessAgeSchema>;

/** What `streamMetrics` (fit.ts) measured in the activity's file. */
export const StreamMetricsSchema = z.strictObject({
  output: z.enum(["power", "speed"]),
  seconds: z.number(),
  first: z.strictObject({ out: z.number(), hr: z.number() }),
  second: z.strictObject({ out: z.number(), hr: z.number() }),
  hr: z.number(),
  ef: z.number(),
  decoupling: z.number(),
  vi: n,
});

/** What an activity's detail and file add to its summary. */
export const GarminDetailSchema = z.strictObject({
  id: z.int(),
  /** ISO, when it was read (or last failed). */
  at: z.string(),
  /** Recovery heart rate, as the watch measured it after the activity. */
  recoveryHr: n,
  minHr: n,
  ltHr: n,
  /** The FTP in force when it was ridden: FTP over time. */
  ftp: n,
  /** The RPE and feel the owner gave on the watch. */
  rpe: n,
  feel: n,
  /** Garmin's potential stamina at the end, %. */
  endStamina: n,
  stream: StreamMetricsSchema.optional(),
  /** Set when the detail or the file could not be read: shown in red, tried again a day later. */
  problem: z.string().optional(),
});
export type GarminDetail = z.infer<typeof GarminDetailSchema>;

const num = z.number().nullish();
const str = z.string().nullish();
const has = (v: number | null | undefined): number | undefined => (v === null ? undefined : v);
const hasS = (v: string | null | undefined): string | undefined => (v === null || v === "" ? undefined : v);

export interface Read<T> { values: T[]; problems: string[] }

function readEach<S extends z.ZodType, T>(rows: unknown[], schema: S, what: string, map: (r: z.infer<S>) => T | undefined): Read<T> {
  const values: T[] = [];
  const problems: string[] = [];
  for (const r of rows) {
    const p = parseAs(schema, r, what);
    if (!p.ok) { problems.push(p.problems.slice(0, 2).join("; ")); continue; }
    const v = map(p.value);
    if (v !== undefined) values.push(v);
  }
  return { values, problems };
}

/* ------------------------------ Daily summaries ---------------------------- */

const RawDailyV2 = z.object({
  calendarDate: str,
  heartRate: z.object({ restingValue: num, minValue: num, maxValue: num }).nullish(),
  stress: z.object({ avgLevel: num, maxLevel: num }).nullish(),
  bodyBattery: z.object({ minValue: num, maxValue: num, chargedValue: num, drainedValue: num }).nullish(),
  respiration: z.object({ avgValue: num }).nullish(),
  pulseOx: z.object({ avgValue: num }).nullish(),
  intensityMinutes: z.object({ moderate: num, vigorous: num }).nullish(),
  movement: z.object({ steps: z.object({ value: num }).nullish() }).nullish(),
  calories: z.object({ burnedActive: num }).nullish(),
});
export const RawDailiesV2 = z.object({ data: z.array(z.unknown()).nullish() });

/** `/usersummary-service/v2/dailysummaries`: one entry per day. Garmin's -1 and negatives are "no data". */
export function readDailies(raw: z.infer<typeof RawDailiesV2> | undefined): Read<DayPatch> {
  const pos = (v: number | null | undefined) => { const x = has(v); return x !== undefined && x >= 0 ? x : undefined; };
  return readEach(raw?.data ?? [], RawDailyV2, "daily summary", (d) => {
    const date = hasS(d.calendarDate);
    if (date === undefined) return undefined;
    return {
      date,
      ...({
        restingHr: pos(d.heartRate?.restingValue),
        minHr: pos(d.heartRate?.minValue),
        maxHr: pos(d.heartRate?.maxValue),
        stressAvg: pos(d.stress?.avgLevel),
        stressMax: pos(d.stress?.maxLevel),
        bodyBatteryHigh: pos(d.bodyBattery?.maxValue),
        bodyBatteryLow: pos(d.bodyBattery?.minValue),
        bodyBatteryCharged: pos(d.bodyBattery?.chargedValue),
        bodyBatteryDrained: pos(d.bodyBattery?.drainedValue),
        respiration: pos(d.respiration?.avgValue),
        spo2: pos(d.pulseOx?.avgValue),
        moderateMinutes: pos(d.intensityMinutes?.moderate),
        vigorousMinutes: pos(d.intensityMinutes?.vigorous),
        steps: pos(d.movement?.steps?.value),
        activeKcal: pos(d.calories?.burnedActive),
      }),
    };
  });
}

/* ----------------------------------- HRV ----------------------------------- */

const RawHrvSummary = z.object({
  calendarDate: str,
  weeklyAvg: num,
  lastNightAvg: num,
  lastNight5MinHigh: num,
  status: str,
  baseline: z.object({ balancedLow: num, balancedUpper: num }).nullish(),
});
export const RawHrvRange = z.object({ hrvSummaries: z.array(z.unknown()).nullish() });

/** `/hrv-service/hrv/daily/{from}/{to}`. */
export function readHrvRange(raw: z.infer<typeof RawHrvRange> | undefined): Read<DayPatch> {
  return readEach(raw?.hrvSummaries ?? [], RawHrvSummary, "HRV", (h) => {
    const date = hasS(h.calendarDate);
    if (date === undefined) return undefined;
    return {
      date,
      ...({
        hrv: has(h.lastNightAvg),
        hrvWeekly: has(h.weeklyAvg),
        hrv5MinHigh: has(h.lastNight5MinHigh),
        hrvStatus: hasS(h.status),
        hrvBalancedLow: has(h.baseline?.balancedLow),
        hrvBalancedHigh: has(h.baseline?.balancedUpper),
      }),
    };
  });
}

/* ---------------------------------- Sleep ---------------------------------- */

const RawSleep = z.object({
  calendarDate: str,
  sleepTimeSeconds: num,
  deepSleepSeconds: num,
  lightSleepSeconds: num,
  remSleepSeconds: num,
  awakeSleepSeconds: num,
  avgHeartRate: num,
  averageRespirationValue: num,
  avgSleepStress: num,
  sleepScores: z.object({ overall: z.object({ value: num }).nullish() }).nullish(),
  sleepNeed: z.object({ actual: num }).nullish(),
});

/** `/sleep-service/sleep/dailySleepSummariesByDate`: one per night, dated by the morning. */
export function readSleeps(raw: unknown[] | undefined): Read<DayPatch> {
  return readEach(raw ?? [], RawSleep, "sleep", (s) => {
    const date = hasS(s.calendarDate);
    const seconds = has(s.sleepTimeSeconds);
    if (date === undefined || seconds === undefined || seconds <= 0) return undefined;
    return {
      date,
      ...({
        sleepSeconds: seconds,
        sleepScore: has(s.sleepScores?.overall?.value),
        deepSeconds: has(s.deepSleepSeconds),
        lightSeconds: has(s.lightSleepSeconds),
        remSeconds: has(s.remSleepSeconds),
        awakeSeconds: has(s.awakeSleepSeconds),
        sleepHr: has(s.avgHeartRate),
        sleepRespiration: has(s.averageRespirationValue),
        sleepStress: has(s.avgSleepStress),
        sleepNeedMinutes: has(s.sleepNeed?.actual),
      }),
    };
  });
}

/* --------------------------------- VO2max ---------------------------------- */

const RawVo2 = z.object({ calendarDate: str, vo2MaxPreciseValue: num, vo2MaxValue: num }).nullish();
const RawMaxMet = z.object({ generic: RawVo2, cycling: RawVo2 });

/** `/metrics-service/metrics/maxmet/daily/{start}/{end}`: running (generic) and cycling VO2max. */
export function readVo2(raw: unknown[] | undefined): Read<DayPatch> {
  const out: DayPatch[] = [];
  const read = readEach(raw ?? [], RawMaxMet, "VO2max", (m) => {
    const v = (x: z.infer<typeof RawVo2>) => has(x?.vo2MaxPreciseValue) ?? has(x?.vo2MaxValue);
    const g = v(m.generic), c = v(m.cycling);
    const gDate = hasS(m.generic?.calendarDate), cDate = hasS(m.cycling?.calendarDate);
    if (g !== undefined && gDate !== undefined) out.push({ date: gDate, vo2max: g });
    if (c !== undefined && cDate !== undefined) out.push({ date: cDate, vo2maxCycling: c });
    return undefined;
  });
  return { values: out, problems: read.problems };
}

/* --------------------------------- Weight ---------------------------------- */

const RawWeight = z.object({ calendarDate: str, weight: num, bodyFat: num, muscleMass: num });
const RawWeightDay = z.object({ summaryDate: str, latestWeight: RawWeight.nullish() });
export const RawWeightRange = z.object({ dailyWeightSummaries: z.array(z.unknown()).nullish() });

/**
 * Garmin documents kilograms; older answers carried grams. A body weight
 * over 1000 is grams, so it is divided, never shown as a 111 000 kg owner.
 */
export const kg = (v: number | undefined): number | undefined => (v === undefined ? undefined : v > 1000 ? v / 1000 : v);

/** `/weight-service/weight/range/{start}/{end}`: the day's latest weighing. */
export function readWeights(raw: z.infer<typeof RawWeightRange> | undefined): Read<DayPatch> {
  return readEach(raw?.dailyWeightSummaries ?? [], RawWeightDay, "weight", (d) => {
    const date = hasS(d.summaryDate) ?? hasS(d.latestWeight?.calendarDate);
    const w = kg(has(d.latestWeight?.weight));
    if (date === undefined || w === undefined) return undefined;
    return { date, weight: Math.round(w * 10) / 10, ...({ bodyFat: has(d.latestWeight?.bodyFat), muscleMass: kg(has(d.latestWeight?.muscleMass)) }) };
  });
}

/* ---------------------------------- Zones ---------------------------------- */

const RawZones = z.object({
  sport: str,
  trainingMethod: str,
  zone1Floor: num, zone2Floor: num, zone3Floor: num, zone4Floor: num, zone5Floor: num,
  maxHeartRateUsed: num,
  restingHeartRateUsed: num,
  lactateThresholdHeartRateUsed: num,
});

/** `/biometric-service/heartRateZones/v2`: one entry per sport. */
export function readZones(raw: unknown[] | undefined): Read<GarminZones> {
  return readEach(raw ?? [], RawZones, "heart-rate zones", (z) => {
    const f = [z.zone1Floor, z.zone2Floor, z.zone3Floor, z.zone4Floor, z.zone5Floor].map(has);
    const max = has(z.maxHeartRateUsed);
    const [a, b, c, d, e] = f;
    if (a === undefined || b === undefined || c === undefined || d === undefined || e === undefined || max === undefined) return undefined;
    return {
      sport: hasS(z.sport) ?? "DEFAULT",
      floors: [a, b, c, d, e],
      max,
      ...({ method: hasS(z.trainingMethod), restingHr: has(z.restingHeartRateUsed), ltHr: has(z.lactateThresholdHeartRateUsed) }),
    };
  });
}

/** The zones Varg follows: the default set, else the first. */
export function defaultZones(zones: readonly GarminZones[]): GarminZones | undefined {
  return zones.find((z) => z.sport === "DEFAULT") ?? zones[0];
}

/* ------------------------------- Fitness Age ------------------------------- */

const RawFitnessAge = z.object({
  chronologicalAge: num,
  fitnessAge: num,
  achievableFitnessAge: num,
  previousFitnessAge: num,
  components: z.record(z.string(), z.object({ value: num, targetValue: num, potentialAge: num }).nullish()).nullish(),
});

/** `/fitnessage-service/fitnessage/v2/{date}`: the latest, with what would improve it. */
export function readFitnessAge(raw: unknown[] | undefined): { value: FitnessAge | undefined; problems: string[] } {
  const read = readEach(raw ?? [], RawFitnessAge, "Fitness Age", (f): FitnessAge | undefined => {
    const fitnessAge = has(f.fitnessAge);
    if (fitnessAge === undefined) return undefined;
    return {
      fitnessAge: Math.round(fitnessAge * 10) / 10,
      ...({ age: has(f.chronologicalAge), achievable: has(f.achievableFitnessAge), previous: has(f.previousFitnessAge) }),
      components: Object.entries(f.components ?? {}).flatMap(([name, c]) =>
        c ? [{ name, ...({ value: has(c.value), target: has(c.targetValue), potentialAge: has(c.potentialAge) }) }] : []),
    };
  });
  return { value: read.values[0], problems: read.problems };
}

/* ------------------------------ Activity detail ---------------------------- */

export const RawActivityDetail = z.object({
  summaryDTO: z.object({
    recoveryHeartRate: num,
    minHR: num,
    lactateThresholdHeartRate: num,
    directWorkoutRpe: num,
    directWorkoutFeel: num,
    endPotentialStamina: num,
    functionalThresholdPower: num,
  }).nullish(),
});

/**
 * `/activity-service/activity/{id}`. Garmin stores the watch's RPE ×10
 * (1-10 as 10-100) and feel as 0-100; both are given back on Garmin's own
 * scales here, RPE 1-10, feel 0 (very weak) to 100 (very strong).
 */
export function readDetail(raw: z.infer<typeof RawActivityDetail> | undefined): Omit<GarminDetail, "id" | "at"> {
  const s = raw?.summaryDTO;
  const rpe = has(s?.directWorkoutRpe);
  return ({
    recoveryHr: has(s?.recoveryHeartRate),
    minHr: has(s?.minHR),
    ltHr: has(s?.lactateThresholdHeartRate),
    rpe: rpe === undefined ? undefined : rpe > 10 ? rpe / 10 : rpe,
    feel: has(s?.directWorkoutFeel),
    endStamina: has(s?.endPotentialStamina),
    ftp: has(s?.functionalThresholdPower),
  });
}

/* ---------------------------------- Merge ---------------------------------- */

/**
 * The record with the patches laid over it, oldest day first. A later
 * answer for a day replaces what it measures and keeps the rest: last
 * night's sleep score lands on a day whose resting heart rate came earlier.
 */
const PatchSchema = GarminDaySchema.partial().extend({ date: z.string() });

/** The patch without its empty fields: a reader's "no data" never erases a value. */
function present(p: DayPatch): DayPatch {
  const kept = parseAs(PatchSchema, Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)), "day");
  return kept.ok ? kept.value : { date: p.date };
}

export function mergeDays(days: readonly GarminDay[], patches: readonly DayPatch[]): GarminDay[] {
  const byDate = new Map(days.map((d) => [d.date, d]));
  for (const p of patches) byDate.set(p.date, { ...byDate.get(p.date), ...present(p) });
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** `[from, to]` cut into spans of at most `days` days, oldest first. */
export function spans(from: string, to: string, days: number, addDays: (d: string, n: number) => string): [string, string][] {
  const out: [string, string][] = [];
  let a = from;
  while (a <= to) {
    const b = addDays(a, days - 1);
    out.push([a, b < to ? b : to]);
    a = addDays(a, days);
  }
  return out;
}

/** A failed reading is tried again once it is a day old. */
export function isDetailStale(d: GarminDetail, now: number): boolean {
  // Refused for Garmin's rate limit (before the request queue): never read, so due now.
  if (d.problem?.includes("HTTP 429") === true) return true;
  return d.problem !== undefined && now - new Date(d.at).getTime() > 864e5;
}
