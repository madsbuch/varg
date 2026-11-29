import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { must } from "./must";
import { bucket, liftSeries, mondayOf, progressTable, seriesOf, summarize, type ProgressInput } from "../src/lib/progress";
import { dayOf } from "../src/lib/calendar";
import type { GarminActivity } from "../src/lib/garmin";
import type { Exercise, Session } from "../src/types";

const ex = (id: string, name: string, metric: Exercise["metric"]): Exercise =>
  ({ id, name, category: "strength", metric, muscles: [], builtIn: false });

function session(id: string, day: string, entries: Session["entries"], extra: Partial<Session> = {}): Session {
  return { id, name: id, date: `${day}T17:00:00`, finishedAt: `${day}T17:45:00`, entries, ...extra };
}
const set = (weight: number | undefined, reps: number, done = true) => ({ id: `${weight}-${reps}-${done}`, weight, reps, done });

function input(over: Partial<ProgressInput> = {}): ProgressInput {
  return { days: [], activities: [], details: [], sessions: [], exercises: [], matched: new Map(), dayOf, ...over };
}

describe("series", () => {
  test("daily metrics come from the day record, skipping days without them", () => {
    const i = input({ days: [{ date: "2026-01-01", restingHr: 56 }, { date: "2026-01-02" }, { date: "2026-01-03", restingHr: 54, sleepSeconds: 27000 }] });
    expect(seriesOf("restingHr", i)).toEqual([["2026-01-01", 56], ["2026-01-03", 54]]);
    expect(seriesOf("sleepHours", i)).toEqual([["2026-01-03", 7.5]]);
  });

  test("weekly load fills the empty weeks between with 0", () => {
    const at = (d: string, load: number, id: number): GarminActivity => ({ id, name: "x", type: "running", start: Date.parse(`${d}T10:00:00`), seconds: 1800, load });
    const s = seriesOf("load", input({ activities: [at("2026-01-05", 100, 1), at("2026-01-07", 50, 2), at("2026-01-21", 80, 3)] }));
    expect(s).toEqual([["2026-01-05", 150], ["2026-01-12", 0], ["2026-01-19", 80]]);
  });

  test("hours count the watch, and a Varg session only when the watch did not record it", () => {
    const watch: GarminActivity = { id: 1, name: "ride", type: "indoor_cycling", start: Date.parse("2026-01-05T17:00:00"), seconds: 3600 };
    const both = session("a", "2026-01-05", []);
    const vargOnly = session("b", "2026-01-06", []);
    const s = seriesOf("hours", input({ activities: [watch], sessions: [both, vargOnly], matched: new Map([["a", watch]]) }));
    expect(s).toEqual([["2026-01-05", 1.75]]);
  });

  test("ride efficiency only from steady rides; decoupling from steady rides and runs", () => {
    const a = (id: number, type: string): GarminActivity => ({ id, name: "x", type, start: Date.parse(`2026-01-0${id}T10:00:00`), seconds: 3000 });
    const st = (output: "power" | "speed", ef: number, vi?: number) => ({
      output, seconds: 2400, first: { out: 1, hr: 1 }, second: { out: 1, hr: 1 }, hr: 1, ef, decoupling: ef * 2, ...(vi !== undefined ? { vi } : {}),
    });
    const i = input({
      activities: [a(1, "indoor_cycling"), a(2, "indoor_cycling"), a(3, "running")],
      details: [{ id: 1, at: "", stream: st("power", 1.3, 1.02) }, { id: 2, at: "", stream: st("power", 1.1, 1.3) }, { id: 3, at: "", stream: st("speed", 1.0) }],
    });
    expect(seriesOf("rideEf", i)).toEqual([["2026-01-01", 1.3]]);
    expect(seriesOf("runEf", i)).toEqual([["2026-01-03", 1.0]]);
    expect(seriesOf("decoupling", i)).toEqual([["2026-01-01", 2.6], ["2026-01-03", 2.0]]);
  });

  test("FTP over time from each ride's detail", () => {
    const ride: GarminActivity = { id: 1, name: "r", type: "cycling", start: Date.parse("2026-02-01T10:00:00"), seconds: 3600 };
    expect(seriesOf("ftp", input({ activities: [ride], details: [{ id: 1, at: "", ftp: 283 }] }))).toEqual([["2026-02-01", 283]]);
  });
});

describe("lifts", () => {
  test("the best done set per session as an Epley estimate; sets over 12 reps estimate nothing", () => {
    const bench = ex("bench", "Bench Press", "weight_reps");
    const s = [
      session("1", "2026-01-05", [{ id: "e", exerciseId: "bench", sets: [set(100, 5), set(110, 3, false), set(60, 20)] }]),
      session("2", "2026-02-05", [{ id: "e", exerciseId: "bench", sets: [set(105, 5)] }]),
    ];
    const [l] = liftSeries({ sessions: s, exercises: [bench], dayOf });
    expect(l?.kind).toBe("e1rm");
    expect(l?.points).toEqual([["2026-01-05", 116.7], ["2026-02-05", 122.5]]);
  });

  test("bodyweight lifts track the most reps in a set", () => {
    const pull = ex("pull", "Pull-up", "reps");
    const [l] = liftSeries({ sessions: [session("1", "2026-01-05", [{ id: "e", exerciseId: "pull", sets: [set(undefined, 8), set(undefined, 10)] }])], exercises: [pull], dayOf });
    expect(l).toMatchObject({ kind: "reps", points: [["2026-01-05", 10]] });
  });
});

describe("aggregation", () => {
  test("weeks start on Monday", () => {
    expect(mondayOf("2026-11-29")).toBe("2026-11-23"); // a Sunday
    expect(mondayOf("2026-11-30")).toBe("2026-11-30");
  });

  test("bucket by month: mean, sum or best", () => {
    const p: [string, number][] = [["2026-01-02", 2], ["2026-01-20", 4], ["2026-02-01", 9]];
    expect(bucket(p, "month")).toEqual([["2026-01-01", 3], ["2026-02-01", 9]]);
    expect(bucket(p, "month", "sum")).toEqual([["2026-01-01", 6], ["2026-02-01", 9]]);
    expect(bucket(p, "month", "max")).toEqual([["2026-01-01", 4], ["2026-02-01", 9]]);
  });

  test("the change compares the last quarter's mean with the first's", () => {
    const s = summarize([["a", 60], ["b", 58], ["c", 56], ["d", 54]]);
    expect(s.change).toBe(-6);
    expect(s).toMatchObject({ min: 54, max: 60, last: ["d", 54] });
  });
});

describe("progressTable", () => {
  test("months back from today, each metric by its own rule, with sessions and lifts", () => {
    const bench = ex("bench", "Bench Press", "weight_reps");
    const t = progressTable(input({
      days: [
        { date: "2025-06-10", restingHr: 60 },
        { date: "2026-10-03", restingHr: 57, vo2max: 45 },
        { date: "2026-10-20", restingHr: 55, vo2max: 46 },
        { date: "2026-11-02", restingHr: 54 },
      ],
      sessions: [session("1", "2026-11-05", [{ id: "e", exerciseId: "bench", sets: [set(100, 1)] }])],
      exercises: [bench],
    }), 2, "2026-11-29");
    expect(t.since).toBe("2025-06-10");
    expect(t.months).toEqual([
      { month: "2026-10", sessions: 0, restingHr: 56, vo2max: 46 },
      { month: "2026-11", sessions: 1, restingHr: 54, hours: 0.8 },
    ]);
    expect(t.lifts).toEqual([{ exercise: "Bench Press", kind: "e1rm", unit: "kg", months: { "2026-11": 100 } }]);
  });
});

describe("the spec's values", () => {
  test("the day record goes back at most form.history-years", async () => {
    const { MAX_HISTORY_YEARS } = await import("../src/lib/garmin");
    const spec = z.object({ values: z.array(z.object({ id: z.string(), value: z.number() })) }).parse(await Bun.file(".spec/form.json").json());
    expect(MAX_HISTORY_YEARS).toBe(must(spec.values.find((v) => v.id === "form.history-years")).value);
  });
});
