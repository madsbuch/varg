import { describe, expect, test } from "bun:test";
import { decodeFit, fitFromDownload, metricsFromDownload, streamMetrics, type FitRecord } from "../src/lib/fit";
import {
  kg, mergeDays, readDailies, readDetail, readFitnessAge, readHrvRange, readSleeps, readVo2, readWeights, readZones, spans, type GarminDay,
} from "../src/lib/garmin-days";
import { formOf, RHR_FLAG_BPM, type FormInput } from "../src/lib/form";
import { detailsDue, readActivity, wantsStream, type GarminActivity } from "../src/lib/garmin";
import { withRecovery } from "../src/lib/hr";
import { addDays, dayOf } from "../src/lib/calendar";
import type { AppData, Session } from "../src/types";
import { must } from "./must";
import { freshData } from "../src/lib/store";

/* ------------------------------ A FIT writer ------------------------------ */

const FIT_EPOCH = 631065600;

/** A minimal FIT file: one record definition, then one record per sample. */
function fitFile(samples: FitRecord[], opts: { compressed?: boolean } = {}): Uint8Array {
  const body: number[] = [];
  const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
  const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  // Definition, local 0: record (20) with timestamp, heart_rate, power, enhanced_speed.
  body.push(0x40, 0, 0, ...u16(20), 4, 253, 4, 0x86, 3, 1, 0x02, 7, 2, 0x84, 73, 4, 0x86);
  // Definition, local 1: the same without the timestamp (for compressed headers).
  body.push(0x41, 0, 0, ...u16(20), 3, 3, 1, 0x02, 7, 2, 0x84, 73, 4, 0x86);
  samples.forEach((s, k) => {
    const ts = s.t - FIT_EPOCH;
    const fields = [s.hr ?? 0xff, ...u16(s.power ?? 0xffff), ...u32(s.speed === undefined ? 0xffffffff : Math.round(s.speed * 1000))];
    if (opts.compressed && k > 0) body.push(0x80 | (1 << 5) | (ts & 0x1f), ...fields);
    else body.push(0x00, ...u32(ts), ...fields);
  });
  const header = [14, 0x20, ...u16(2132), ...u32(body.length), 0x2e, 0x46, 0x49, 0x54, 0, 0];
  return new Uint8Array([...header, ...body, 0, 0]);
}

/** A ZIP holding `name` stored or deflated, the way Garmin's download is. */
async function zip(name: string, data: Uint8Array, deflate: boolean): Promise<Uint8Array> {
  let body = data;
  if (deflate) {
    const s = new Blob([new Uint8Array(data)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    body = new Uint8Array(await new Response(s).arrayBuffer());
  }
  const n = new TextEncoder().encode(name);
  const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
  const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  const method = deflate ? 8 : 0;
  const local = [...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(method), 0, 0, 0, 0, ...u32(0), ...u32(body.length), ...u32(data.length), ...u16(n.length), ...u16(0), ...n];
  const cdOffset = local.length + body.length;
  const central = [...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(method), 0, 0, 0, 0, ...u32(0), ...u32(body.length), ...u32(data.length),
    ...u16(n.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...n];
  const end = [...u32(0x06054b50), 0, 0, 0, 0, ...u16(1), ...u16(1), ...u32(central.length), ...u32(cdOffset), ...u16(0)];
  return new Uint8Array([...local, ...body, ...central, ...end]);
}

/** A steady ride: `minutes` of `watts`, heart rate drifting by `drift` bpm from start to end. */
function ride(minutes: number, watts: number, hr: number, drift: number, t0 = 1_780_000_000): FitRecord[] {
  return Array.from({ length: minutes * 60 }, (_, i) => ({ t: t0 + i, hr: Math.round(hr + (drift * i) / (minutes * 60)), power: watts }));
}

describe("FIT", () => {
  test("decodes records, with heart rate, power and speed", () => {
    const recs = decodeFit(fitFile([{ t: 1_780_000_000, hr: 120, power: 150, speed: 8.25 }, { t: 1_780_000_001, hr: 121 }]));
    expect(recs).toEqual([{ t: 1_780_000_000, hr: 120, power: 150, speed: 8.25 }, { t: 1_780_000_001, hr: 121 }]);
  });

  test("compressed timestamps count on from the last full one, across the 32 s wrap", () => {
    const t0 = FIT_EPOCH + 30; // low five bits 30: the next two wrap
    const recs = decodeFit(fitFile([{ t: t0, hr: 100 }, { t: t0 + 1, hr: 101 }, { t: t0 + 2, hr: 102 }, { t: t0 + 3, hr: 103 }], { compressed: true }));
    expect(recs.map((r) => r.t)).toEqual([t0, t0 + 1, t0 + 2, t0 + 3]);
  });

  test("refuses what is not FIT, and says where a file is cut", () => {
    expect(() => decodeFit(new Uint8Array(20))).toThrow("not a FIT file");
    const f = fitFile(ride(1, 200, 130, 0));
    expect(() => decodeFit(f.subarray(0, 60).slice())).toThrow();
  });

  test("reads the FIT inside Garmin's ZIP, stored or deflated", async () => {
    const fit = fitFile(ride(1, 200, 130, 0));
    expect(await fitFromDownload(await zip("123_ACTIVITY.fit", fit, false))).toEqual(fit);
    expect(await fitFromDownload(await zip("123_ACTIVITY.fit", fit, true))).toEqual(fit);
    expect(await fitFromDownload(fit)).toEqual(fit);
  });
});

describe("streamMetrics", () => {
  test("a steady ride with no drift is coupled; EF is W per beat", () => {
    const m = must(streamMetrics(ride(40, 200, 130, 0)));
    expect(m.output).toBe("power");
    expect(m.decoupling).toBe(0);
    expect(m.ef).toBeCloseTo(200 / 130, 2);
    expect(m.vi).toBe(1);
    expect(m.seconds).toBe(40 * 60 - 300);
  });

  test("heart rate drifting up at the same power is decoupling", () => {
    const m = must(streamMetrics(ride(60, 180, 125, 14)));
    expect(m.decoupling).toBeGreaterThan(4);
    expect(m.second.hr).toBeGreaterThan(m.first.hr);
  });

  test("too short to judge, or without heart rate, says nothing", () => {
    expect(streamMetrics(ride(20, 200, 130, 0))).toBeUndefined();
    expect(streamMetrics(ride(40, 200, 130, 0).map(({ t }) => ({ t, power: 200 })))).toBeUndefined();
  });

  test("a run without power is measured in metres per minute per beat", () => {
    const run = Array.from({ length: 1800 }, (_, i) => ({ t: 1_780_000_000 + i, hr: 150, speed: 3 }));
    const m = must(streamMetrics(run));
    expect(m.output).toBe("speed");
    expect(m.ef).toBeCloseTo(180 / 150, 2);
    expect(m.vi).toBeUndefined();
  });

  test("a pause is not held as minutes at the last reading", () => {
    const a = ride(20, 200, 130, 0);
    const b = ride(20, 200, 130, 0, 1_780_000_000 + 20 * 60 + 600);
    // The last reading holds 10 s (smart recording's gaps), then the pause is skipped.
    expect(must(streamMetrics([...a, ...b])).seconds).toBe(40 * 60 - 300 + 10);
  });

  test("download to metrics, end to end", async () => {
    const m = await metricsFromDownload(await zip("1_ACTIVITY.fit", fitFile(ride(30, 210, 135, 0)), true));
    expect(m?.ef).toBeCloseTo(210 / 135, 2);
  });
});

/* -------------------------------- Readers --------------------------------- */

describe("Garmin day readers", () => {
  test("daily summaries: Garmin's negatives are no data", () => {
    const r = readDailies({ data: [{ calendarDate: "2026-11-29", heartRate: { restingValue: 55, minValue: 48 }, stress: { avgLevel: -1, maxLevel: 80 }, intensityMinutes: { moderate: 20, vigorous: 10 } }] });
    expect(r.problems).toEqual([]);
    expect(r.values[0]?.restingHr).toBe(55);
    expect(r.values[0]?.stressAvg).toBeUndefined();
    expect(r.values[0]?.vigorousMinutes).toBe(10);
  });

  test("HRV range carries the balanced band", () => {
    const r = readHrvRange({ hrvSummaries: [{ calendarDate: "2026-11-29", lastNightAvg: 60, weeklyAvg: 55, status: "BALANCED", baseline: { balancedLow: 49, balancedUpper: 63 } }] });
    expect(r.values[0]).toMatchObject({ hrv: 60, hrvWeekly: 55, hrvBalancedLow: 49, hrvBalancedHigh: 63, hrvStatus: "BALANCED" });
  });

  test("sleep: stages, score, need; a night without sleep is skipped", () => {
    const r = readSleeps([
      { calendarDate: "2026-11-29", sleepTimeSeconds: 33000, deepSleepSeconds: 5400, sleepScores: { overall: { value: 82 } }, sleepNeed: { actual: 480 }, avgHeartRate: 52 },
      { calendarDate: "2026-11-28", sleepTimeSeconds: 0 },
    ]);
    expect(r.values).toHaveLength(1);
    expect(r.values[0]).toMatchObject({ sleepSeconds: 33000, sleepScore: 82, sleepNeedMinutes: 480, sleepHr: 52 });
  });

  test("VO2max: running and cycling, each on its own date", () => {
    const r = readVo2([{ generic: { calendarDate: "2026-11-20", vo2MaxPreciseValue: 47.3 }, cycling: { calendarDate: "2026-11-21", vo2MaxValue: 44 } }]);
    expect(r.values).toEqual([{ date: "2026-11-20", vo2max: 47.3 }, { date: "2026-11-21", vo2maxCycling: 44 }]);
  });

  test("weight in grams is read as kilograms", () => {
    expect(kg(111000)).toBe(111);
    expect(kg(111.2)).toBe(111.2);
    const r = readWeights({ dailyWeightSummaries: [{ summaryDate: "2026-11-29", latestWeight: { weight: 111400, bodyFat: 24.5 } }] });
    expect(r.values[0]).toMatchObject({ date: "2026-11-29", weight: 111.4, bodyFat: 24.5 });
  });

  test("zones need all five floors and a maximum", () => {
    const r = readZones([
      { sport: "DEFAULT", zone1Floor: 97, zone2Floor: 116, zone3Floor: 136, zone4Floor: 155, zone5Floor: 175, maxHeartRateUsed: 194, lactateThresholdHeartRateUsed: 168 },
      { sport: "RUNNING", zone1Floor: 97 },
    ]);
    expect(r.values).toEqual([{ sport: "DEFAULT", floors: [97, 116, 136, 155, 175], max: 194, method: undefined, restingHr: undefined, ltHr: 168 }]);
  });

  test("Fitness Age and its components", () => {
    const r = readFitnessAge([{ chronologicalAge: 38, fitnessAge: 33.46, achievableFitnessAge: 31, components: { rhr: { value: 55, targetValue: 50 } } }]);
    expect(r.value?.fitnessAge).toBe(33.5);
    expect(r.value?.components[0]).toMatchObject({ name: "rhr", value: 55, target: 50 });
  });

  test("activity detail: recovery heart rate, and RPE on its 1-10 scale", () => {
    expect(readDetail({ summaryDTO: { recoveryHeartRate: 118, directWorkoutRpe: 70, directWorkoutFeel: 50 } })).toMatchObject({ recoveryHr: 118, rpe: 7, feel: 50 });
  });

  test("a type Garmin got wrong is a problem with its path, not a crash", () => {
    const r = readDailies({ data: [{ calendarDate: "2026-11-29", heartRate: { restingValue: "55" } }] });
    expect(r.values).toEqual([]);
    expect(r.problems[0]).toContain("restingValue");
  });

  test("merging keeps what a later answer does not measure", () => {
    const days = mergeDays([{ date: "2026-11-29", restingHr: 55 }], [{ date: "2026-11-29", sleepScore: 82, restingHr: undefined }, { date: "2026-11-28", hrv: 58 }]);
    expect(days).toEqual([{ date: "2026-11-28", hrv: 58 }, { date: "2026-11-29", restingHr: 55, sleepScore: 82 }]);
  });

  test("a year is fetched a month at a time", () => {
    const s = spans("2026-01-01", "2026-03-01", 28, addDays);
    expect(s[0]).toEqual(["2026-01-01", "2026-01-28"]);
    expect(s[s.length - 1]?.[1]).toBe("2026-03-01");
    expect(s).toHaveLength(3);
  });
});

describe("activity rows", () => {
  test("the list row's training effect, load and power curve", () => {
    const a = readActivity({
      activityId: 9, beginTimestamp: 1_780_000_000_000, duration: 2700, averageHR: 128, avgPower: 160,
      aerobicTrainingEffect: 2.8, trainingEffectLabel: "AEROBIC_BASE", activityTrainingLoad: 64.2, maxAvgPower_1200: 171, maxAvgPower_5: 410,
      summarizedExerciseSets: [{ category: "PUSH_UP", reps: 40, sets: 3, maxWeight: null }],
    }).activity;
    expect(a?.load).toBe(64.2);
    expect(a?.bestPower).toEqual([[5, 410], [1200, 171]]);
    expect(a?.exerciseSets?.[0]).toMatchObject({ category: "PUSH_UP", reps: 40 });
  });

  test("only long efforts with heart rate and an output have their file read", () => {
    const base: GarminActivity = { id: 1, name: "Ride", type: "indoor_cycling", start: 0, seconds: 2700, avgHr: 130, avgPower: 160 };
    expect(wantsStream(base)).toBe(true);
    expect(wantsStream({ ...base, seconds: 1200 })).toBe(false);
    expect(wantsStream({ ...base, avgPower: undefined })).toBe(false);
    expect(wantsStream({ ...base, avgHr: undefined })).toBe(false);
  });

  test("details: newest first, not yet read, and failures again after a day", () => {
    const now = Date.parse("2026-11-29T12:00:00Z");
    const act = (id: number, daysAgo: number): GarminActivity => ({ id, name: `a${id}`, type: "running", start: now - daysAgo * 864e5, seconds: 1800 });
    const due = detailsDue(
      [act(1, 1), act(2, 2), act(3, 3), act(4, 200)],
      [
        { id: 2, at: new Date(now - 3600e3).toISOString() },
        { id: 3, at: new Date(now - 2 * 864e5).toISOString(), problem: "HTTP 500" },
      ],
      now,
    );
    // Every activity is read in the end, the oldest too (FRM-8).
    expect(due.map((a) => a.id)).toEqual([1, 3, 4]);
  });
});

/* ---------------------------------- Form ---------------------------------- */

const TODAY = "2026-11-29";
function input(over: Partial<FormInput> = {}): FormInput {
  return { today: TODAY, days: [], activities: [], details: [], sessions: [], addDays, dayOf, ...over };
}
function daysOf(n: number, pick: (k: number) => Partial<GarminDay>): GarminDay[] {
  return Array.from({ length: n }, (_, k) => ({ date: addDays(TODAY, k - n + 1), ...pick(k) }));
}

describe("formOf", () => {
  test("resting HR against the owner's own 28-day median, flagged when well over", () => {
    const days = daysOf(30, (k) => ({ restingHr: k === 29 ? 55 + RHR_FLAG_BPM + 1 : 55 }));
    const f = formOf(input({ days }));
    expect(f.readiness.restingHr).toMatchObject({ now: 61, baseline: 55, delta: 6 });
    expect(f.readiness.flags).toContain("RHR +6");
  });

  test("no baseline from too few days, and no flag from it", () => {
    const f = formOf(input({ days: daysOf(4, (k) => ({ restingHr: 50 + k * 5 })) }));
    expect(f.readiness.restingHr.baseline).toBeUndefined();
    expect(f.readiness.flags).toEqual([]);
  });

  test("HRV under Garmin's balanced band is a flag", () => {
    const f = formOf(input({ days: daysOf(10, (k) => ({ hrv: k === 9 ? 44 : 56, hrvBalancedLow: 49, hrvBalancedHigh: 63 })) }));
    expect(f.readiness.flags).toContain("HRV 44 < 49");
  });

  test("load: acute week against the 28-day weekly average", () => {
    const day = (n: number) => Date.parse(`${addDays(TODAY, -n)}T10:00:00`);
    const acts: GarminActivity[] = [
      ...[0, 1, 2, 3].map((n): GarminActivity => ({ id: n, name: "x", type: "running", start: day(n), seconds: 1800, load: 100 })),
      ...[10, 17, 24].map((n): GarminActivity => ({ id: n, name: "x", type: "running", start: day(n), seconds: 1800, load: 50 })),
    ];
    const f = formOf(input({ activities: acts }));
    expect(f.load.acute).toBe(400);
    expect(f.load.chronic).toBe(Math.round(550 / 4));
    expect(f.load.ratio).toBeCloseTo(400 / 138, 1);
    expect(f.readiness.flags.some((x) => x.startsWith("Load"))).toBe(true);
  });

  test("efficiency: recent steady rides against the eight weeks before", () => {
    const day = (n: number) => Date.parse(`${addDays(TODAY, -n)}T10:00:00`);
    const stream = (ef: number, vi: number) => ({ output: "power" as const, seconds: 2400, first: { out: 160, hr: 125 }, second: { out: 160, hr: 127 }, hr: 126, ef, decoupling: 1.6, vi });
    const acts: GarminActivity[] = [3, 10, 40, 50].map((n) => ({ id: n, name: `r${n}`, type: "indoor_cycling", start: day(n), seconds: 2700 }));
    const details = [
      { id: 3, at: "", stream: stream(1.32, 1.02) },
      { id: 10, at: "", stream: stream(1.3, 1.03) },
      { id: 40, at: "", stream: stream(1.2, 1.02) },
      { id: 50, at: "", stream: stream(1.0, 1.4) }, // intervals: not steady, not counted
    ];
    const f = formOf(input({ activities: acts, details }));
    expect(f.engine.rides).toHaveLength(4);
    expect(f.engine.rideEf).toEqual({ recent: 1.31, before: 1.2, change: 9.2 });
  });

  test("power curve and FTP estimate leave running power out", () => {
    const day = Date.parse(`${addDays(TODAY, -5)}T10:00:00`);
    const f = formOf(input({
      activities: [
        { id: 1, name: "ride", type: "indoor_cycling", start: day, seconds: 3600, bestPower: [[1200, 240], [300, 280]] },
        { id: 2, name: "run", type: "treadmill_running", start: day, seconds: 3600, bestPower: [[1200, 320]] },
      ],
      days: [{ date: TODAY, weight: 111 }],
      ftp: { watts: 283, activityId: 1, activityName: "ride", rideStart: day },
    }));
    expect(f.engine.ftpEstimate).toBe(228);
    expect(f.engine.curve.find((c) => c.seconds === 1200)?.recent).toBe(240);
    expect(f.engine.wPerKg).toBe(2.55);
  });

  test("the strap's recovery per session, and its recent average", () => {
    const s = (id: string, daysAgo: number, start: number, after60: number): Session => ({
      id, name: "Varg 24", date: `${addDays(TODAY, -daysAgo)}T17:00:00.000Z`, finishedAt: `${addDays(TODAY, -daysAgo)}T17:30:00.000Z`, entries: [],
      heartRate: { avg: 140, max: 170, every: 5, trace: [], recovery: { start, after60 } },
    });
    const f = formOf(input({ sessions: [s("a", 1, 160, 128), s("b", 3, 158, 130)] }));
    expect(f.recovery.strap.map((r) => r.drop)).toEqual([32, 28]);
    expect(f.recovery.avgDrop).toBe(30);
  });
});

describe("withRecovery", () => {
  const data = (sessions: Session[]): AppData => ({ ...freshData(null), sessions });
  test("lands on the session's heart rate, and only there", () => {
    const hr = { avg: 140, max: 170, every: 5, trace: [] };
    const d = withRecovery(data([{ id: "a", name: "a", date: "x", entries: [], heartRate: hr }, { id: "b", name: "b", date: "x", entries: [] }]), "a", { start: 160, after60: 128 });
    expect(d.sessions[0]?.heartRate?.recovery).toEqual({ start: 160, after60: 128 });
    expect(withRecovery(d, "b", { start: 1, after60: 0 })).toBe(d);
    expect(withRecovery(d, "gone", { start: 1, after60: 0 })).toBe(d);
  });
});
