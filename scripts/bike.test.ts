import { describe, expect, test } from "bun:test";
import { parseIndoorBikeData, parsePowerMeasurement, RideMeter } from "../src/lib/bike";
import type { BikePacket } from "../src/lib/bike";
import { bestRide, FREE_RIDE, musicPlan, recordedRide, RideRun, rideLeft, rideLine, rideSchedule, targetWatts, zoneOf } from "../src/lib/ride";
import type { RideConfig } from "../src/lib/ride";
import { firstPrograms } from "../src/db/first-programs";
import { songFor } from "../src/components/adaptive-track";
import { setLoadedPrograms } from "../src/lib/programs";
import { allVoiceLines } from "../src/lib/voice-clips";
import { must } from "./must";
import type { RideSegment } from "../src/types";
import { rideOf } from "../src/lib/plan";

// The voice lines are derived from the programs on the phone: these tests use the first ones.
setLoadedPrograms(firstPrograms().map((template) => ({ id: template.id, template, savedAt: "t" })));

// FTMS Indoor Bike Data: flags 0x0144 (speed present since bit 0 is clear,
// cadence, power, energy), 26.00 km/h, 90 rpm, 250 W, 123 kcal total.
const FTMS = "4401280ab400fa007b00ffffff";

describe("bike packet parsing", () => {
  test("FTMS indoor bike data: cadence, power and the bike's kcal total", () => {
    expect(parseIndoorBikeData(FTMS)).toEqual({ cadence: 90, power: 250, totalKcal: 123 });
  });

  test("FTMS without speed (More Data set) and without energy", () => {
    // flags 0x0045: more data, cadence, power — 80 rpm, 1000 W.
    expect(parseIndoorBikeData("4500a000e803")).toEqual({ cadence: 80, power: 1000 });
  });

  test("Cycling Power: power and crank revolutions", () => {
    expect(parsePowerMeasurement("2000c8000a000004")).toEqual({ power: 200, crankRevs: 10, crankTime: 1024 });
  });

  test("Cycling Power cadence comes from crank revolutions over event time", () => {
    const m = new RideMeter();
    m.add({ c: "2a63", hex: "2000c8000a000004", t: 0 });
    m.add({ c: "2a63", hex: "2000c8000b000008", t: 1000 }); // +1 rev in 1 s
    expect(m.cadence).toBeCloseTo(60, 5);
    // 16-bit wrap of both counters still reads 90 rpm: 1.5 revs/s.
    const w = new RideMeter();
    w.add({ c: "2a63", hex: "2000c800ffff00fc", t: 0 }); // revs 65535, time 64512
    w.add({ c: "2a63", hex: "2000c80002000004", t: 2000 } satisfies BikePacket); // revs 2, time 1024
    // 3 revs in (1024 + 1024)/1024 = 2 s → 90 rpm.
    expect(w.cadence).toBeCloseTo(90, 5);
  });

  test("kcal: the bike's own total when it reports one, counted from the start", () => {
    const m = new RideMeter();
    m.add({ c: "2ad2", hex: FTMS, t: 0 });
    m.add({ c: "2ad2", hex: "4401280ab400fa008e00ffffff", t: 1000 }); // 142 kcal
    expect(m.kcal).toBe(19);
  });

  test("kcal: integrated from power at 1 kcal per kJ when the bike has no total", () => {
    const m = new RideMeter();
    for (let s = 0; s <= 100; s++) m.add({ c: "2a63", hex: "2000c8000a000004".replace("c800", "f401"), t: s * 1000 }); // 500 W
    expect(m.kj).toBeCloseTo(50, 5); // 500 W × 100 s
    expect(m.kcal).toBeCloseTo(50, 5);
    expect(m.avgPower).toBeCloseTo(500, 5);
  });

  test("a dropout never counts as minutes of riding", () => {
    const m = new RideMeter();
    m.add({ c: "2a63", hex: "2000f4010a000004", t: 0 });
    m.add({ c: "2a63", hex: "2000f4010a000004", t: 600_000 }); // 10 min gap
    expect(m.kj).toBeCloseTo(2.5, 5); // capped at 5 s × 500 W
  });
});

describe("rides", () => {
  test("zones and targets follow the FTP", () => {
    expect(zoneOf(180, 283)).toEqual({ zone: 2, name: "Endurance" });
    expect(zoneOf(300, 283)).toEqual({ zone: 5, name: "VO2 max" });
    expect(targetWatts({ label: "Zone 2", ftp: [56, 75], seconds: 60 }, 283)).toEqual([160, 210]);
    expect(targetWatts({ label: "Zone 2", ftp: [56, 75], seconds: 60 }, 300)).toEqual([170, 225]);
  });

  const meter = (power: number, kcal: number, kj: number, lastAt: number) => ({ power, kcal, kj, lastAt });

  test("timed segments end on time, kcal segments on kcal", () => {
    const run = new RideRun([
      { label: "Warm-up", ftp: [50, 65], seconds: 60 },
      { label: "All out", ftp: [95, 120], kcal: 20 },
      { label: "Easy", ftp: [40, 55], seconds: 30 },
    ], 283);
    expect(run.tick(59, meter(160, 5, 9, 59_000), true, 59_000)).toBe(0);
    expect(run.tick(61, meter(160, 6, 10, 61_000), true, 61_000)).toBe(1);
    expect(must(run.results[0]).seconds).toBe(60); // ended on its time, not at the tick
    expect(run.segment?.label).toBe("All out");
    expect(run.tick(100, meter(300, 25, 22, 100_000), true, 100_000)).toBe(0); // 19 kcal in
    expect(run.tick(101, meter(300, 26.5, 23, 101_000), true, 101_000)).toBe(1);
    expect(must(run.results[1]).kcal).toBeCloseTo(20.5, 5);
    run.tick(140, meter(150, 30, 30, 140_000), true, 140_000);
    expect(run.done).toBe(true);
  });

  test("on-target time only counts while the bike is live and in range", () => {
    const run = new RideRun([{ label: "Zone 2", ftp: [56, 75], seconds: 100 }], 283);
    run.tick(0, meter(0, 0, 0, 0), true, 0);
    run.tick(50, meter(180, 0, 0, 50_000), true, 50_000); // in 160–210
    run.tick(75, meter(250, 0, 0, 75_000), true, 75_000); // above
    run.tick(100, meter(180, 0, 0, 100_000), true, 100_000);
    expect(must(run.results[0]).inTarget).toBeCloseTo(75 / 100, 5);
  });

  test("a race logs its total time, and the best one comes back", () => {
    const cfg: RideConfig = { title: "First to 200 kcal", templateId: "tpl-ride-200-kcal", segments: [{ label: "All out", ftp: [95, 120], kcal: 200 }], race: true, withBike: true, withHr: false };
    const a = recordedRide(cfg, [{ seconds: 700, kcal: 200, avgPower: 290, inTarget: 0.8 }], "2026-11-08T08:00:00.000Z", "ex-spin-bike", 283, true);
    const b = recordedRide(cfg, [{ seconds: 650, kcal: 200, avgPower: 310, inTarget: 0.6 }], "2026-11-09T08:00:00.000Z", "ex-spin-bike", 283, true);
    expect(a.note).toContain("200 kcal");
    expect(a.note).toContain("avg 290 W");
    expect(bestRide([a, b], cfg.templateId, 1)).toBe(650);
    expect(bestRide([a, b], cfg.templateId, 1, b.date)).toBe(700);
  });

  test("Next skips a block; a ride with skips logs but is never a best time", () => {
    const segs: RideConfig["segments"] = [
      { label: "Warm-up", ftp: [50, 65], seconds: 480 },
      { label: "All out", ftp: [95, 120], kcal: 20 },
    ];
    const run = new RideRun(segs, 283);
    run.tick(0, meter(0, 0, 0, 0), true, 0);
    run.skip(0.4, meter(0, 0, 0, 400)); // skipped straight away: not ridden
    expect(run.segment?.label).toBe("All out");
    expect(run.results[0]).toMatchObject({ skipped: true });
    run.tick(60, meter(300, 21, 18, 60_000), true, 60_000);
    expect(run.done).toBe(true);
    expect(must(run.results[1]).seconds).toBeCloseTo(59.6, 5); // timed from the skip
    const cfg: RideConfig = { title: "Rung", templateId: "tpl-x", segments: segs, race: true, withBike: true, withHr: false };
    const s = recordedRide(cfg, run.results, "2026-11-10T08:00:00.000Z", "ex-spin-bike", 283, true, run.restarts);
    expect(s.note).toStartWith("Ride · completed");
    expect(s.note).toContain("1 block skipped");
    expect(must(s.entries[0]).sets).toHaveLength(1); // the 0.4 s warm-up logs no set
    expect(bestRide([s], cfg.templateId, 1)).toBeUndefined();
    expect(bestRide([s], cfg.templateId, 2)).toBeUndefined();
  });

  test("Back restarts the block, or returns to the previous one just after a change", () => {
    const run = new RideRun([
      { label: "A", ftp: [50, 65], seconds: 60 },
      { label: "B", ftp: [56, 75], seconds: 60 },
    ], 283);
    run.tick(61, meter(150, 5, 9, 61_000), true, 61_000);
    expect(run.segment?.label).toBe("B");
    run.back(62, meter(150, 5, 9, 62_000)); // 2 s into B: back to A
    expect(run.segment?.label).toBe("A");
    expect(run.results).toHaveLength(0);
    run.back(80, meter(150, 6, 10, 80_000)); // 18 s into A: restart A
    expect(run.segment?.label).toBe("A");
    expect(run.segmentStart).toBe(80);
    expect(run.restarts).toBe(2);
    run.tick(140, meter(150, 9, 15, 140_000), true, 140_000);
    expect(must(run.results[0]).seconds).toBe(60);
  });

  test("time left counts the rest of the ride; kcal blocks stay kcal", () => {
    const segs: RideConfig["segments"] = [
      { label: "Warm-up", ftp: [50, 65], seconds: 480 },
      { label: "Rung", ftp: [95, 110], kcal: 50 },
      { label: "Easy", ftp: [40, 55], seconds: 120 },
    ];
    expect(rideLeft(segs, 0, 0, 0)).toEqual({ seconds: 600, kcal: 50 });
    expect(rideLeft(segs, 0, 80, 3)).toEqual({ seconds: 520, kcal: 50 });
    expect(rideLeft(segs, 1, 30, 20)).toEqual({ seconds: 120, kcal: 30 });
    expect(rideLeft(segs, 3, 0, 0)).toEqual({ seconds: 0, kcal: 0 });
  });

  test("a free ride never ends by itself and logs time, kcal and watts", () => {
    const run = new RideRun([FREE_RIDE], 283);
    run.tick(3600, meter(200, 600, 720, 3_600_000), true, 3_600_000);
    expect(run.done).toBe(false);
    run.complete(3600, meter(200, 600, 720, 3_600_000));
    const cfg: RideConfig = { title: "Free ride", templateId: "tpl-ride-free", segments: [FREE_RIDE], race: false, withBike: true, withHr: false, free: true };
    const s = recordedRide(cfg, run.results, "2026-11-10T08:00:00.000Z", "ex-spin-bike", 283, false);
    expect(s.note).toBe("Free ride · 1:00:00 · 600 kcal · avg 200 W");
    expect(rideSchedule([FREE_RIDE], 0, 0, false).cues).toEqual([]);
  });

  test("every ride segment's spoken line is generated in the workout voice", () => {
    const lines = new Set(allVoiceLines().map((l) => `${l.role}|${l.text}`));
    for (const t of firstPrograms()) {
      rideOf(t)?.segments.forEach((s, i) => { expect(lines.has(`workout|${rideLine(s, i === 0)}`)).toBe(true); });
    }
    expect(rideLine({ label: "Zone 2", ftp: [56, 75], seconds: 2400 }, true)).toBe("First: Zone 2, 40 minutes");
    expect(rideLine({ label: "All out", ftp: [95, 120], kcal: 200 }, false)).toBe("Next: All out, 200 kilocalories");
  });

  test("the background schedule: block ends, the next block named just before 3-2-1, beeps", () => {
    const segs: RideSegment[] = [
      { label: "Warm-up", ftp: [50, 65], seconds: 600 },
      { label: "Sweet spot", ftp: [88, 94], seconds: 600 },
      { label: "Rung", ftp: [95, 110], kcal: 50 },
      { label: "Easy", ftp: [45, 55], seconds: 180 },
    ];
    const s = rideSchedule(segs, 0, 1_000_000, false, () => 2); // every line 2 s long
    expect(s.segments).toEqual([
      { label: "Warm-up", endAt: 1_600_000 },
      { label: "Sweet spot", endAt: 2_200_000 },
      { label: "Rung", endAt: 0 }, // kcal: unknowable ahead, the schedule stops
    ]);
    // 2 s of voice ending half a second before the 3-2-1: it starts 5.5 s out.
    expect(s.cues).toEqual([
      { at: 1_594_500, text: "Next: Sweet spot, 10 minutes" },
      { at: 1_597_000, beep: "tick" },
      { at: 1_598_000, beep: "tick" },
      { at: 1_599_000, beep: "tick" },
      { at: 1_600_000, beep: "work" },
      { at: 2_194_500, text: "Next: Rung, 50 kilocalories" },
      { at: 2_197_000, beep: "tick" },
      { at: 2_198_000, beep: "tick" },
      { at: 2_199_000, beep: "tick" },
      { at: 2_200_000, beep: "work" },
    ]);
    // The last block counts down into the finish; paused schedules nothing.
    expect(rideSchedule(segs.slice(3), 0, 0, false).cues).toEqual([
      { at: 177_000, beep: "tick" },
      { at: 178_000, beep: "tick" },
      { at: 179_000, beep: "tick" },
      { at: 180_000, beep: "finish" },
    ]);
    expect(rideSchedule(segs, 0, 0, true)).toEqual({ paused: true, segments: [], cues: [] });
  });

  test("replaying a long background stretch packet by packet ends blocks on time", () => {
    const run = new RideRun([
      { label: "Warm-up", ftp: [50, 65], seconds: 300 },
      { label: "Zone 2", ftp: [56, 75], seconds: 600 },
    ], 283);
    const m = new RideMeter();
    // 15 minutes of 180 W at 1 Hz, all drained at once on return.
    for (let s = 0; s <= 900; s++) {
      m.add({ c: "2a63", hex: "2000b4000a000004", t: s * 1000 });
      run.tick(s, m, true, s * 1000);
    }
    expect(run.done).toBe(true);
    expect(run.results.map((r) => r.seconds)).toEqual([300, 600]);
    expect(must(run.results[1]).avgPower).toBeCloseTo(180, 0);
    expect(must(run.results[1]).inTarget).toBeCloseTo(1, 2); // 180 W is inside 160–210
  });
});


describe("adaptive music plan", () => {
  const adaptive = firstPrograms().find((t) => t.id === "tpl-ride-sit-stand-accelerate");
  const segs = (adaptive && rideOf(adaptive)?.segments) ?? [];

  test("books every stretch ahead, numbered per intensity for the rotation", () => {
    const plan = musicPlan(segs, 0, 1_000_000, 0, false);
    expect(plan.blocks[0]).toEqual({ level: 1, n: 0, at: 1_000_000, until: 1_020_000 });
    expect(plan.blocks[1]).toEqual({ level: 2, n: 0, at: 1_020_000, until: 1_040_000 });
    expect(plan.blocks[2]).toEqual({ level: 3, n: 0, at: 1_040_000, until: 1_060_000 });
    // Round two: each intensity's second song.
    expect(plan.blocks[3]).toEqual({ level: 1, n: 1, at: 1_060_000, until: 1_080_000 });
    // 30 round blocks and the cool-down, which follows Accelerate (level 1).
    expect(plan.blocks).toHaveLength(31);
    expect(plan.blocks.at(-1)).toEqual({ level: 1, n: 10, at: 1_600_000, until: 1_900_000 });
  });

  test("from mid-ride: the current block first, at its own start", () => {
    const idx = segs.findIndex((s) => s.label === "Accelerate");
    const plan = musicPlan(segs, idx, 5_000, 40, false);
    expect(plan.blocks[0]).toEqual({ level: 3, n: 0, at: 45_000, until: 65_000 });
    expect(plan.origin).toBe(5_000);
  });

  test("consecutive blocks at one intensity are one song", () => {
    const plan = musicPlan(
      [
        { label: "A", ftp: [50, 60], seconds: 20, intensity: 1 },
        { label: "B", ftp: [50, 60], seconds: 30, intensity: 1 },
        { label: "C", ftp: [90, 100], seconds: 20, intensity: 3 },
      ],
      1, 0, 20, false,
    );
    // In B, the stretch began with A at 0.
    expect(plan.blocks).toEqual([
      { level: 1, n: 0, at: 0, until: 50_000 },
      { level: 3, n: 0, at: 50_000, until: 70_000 },
    ]);
  });

  test("a ride without intensities has no music plan", () => {
    const found = firstPrograms().find((t) => t.id === "tpl-ride-tabata");
    const tabata = (found && rideOf(found)?.segments) ?? [];
    expect(musicPlan(tabata, 0, 0, 0, false).blocks).toEqual([]);
  });

  test("stops at a kcal block, whose end is unknowable", () => {
    const plan = musicPlan(
      [
        { label: "A", ftp: [50, 60], seconds: 20, intensity: 1 },
        { label: "B", ftp: [90, 100], kcal: 20, intensity: 3 },
        { label: "C", ftp: [50, 60], seconds: 20, intensity: 1 },
      ],
      0, 0, 0, false,
    );
    expect(plan.blocks).toEqual([
      { level: 1, n: 0, at: 0, until: 20_000 },
      { level: 3, n: 0, at: 20_000, until: null },
    ]);
  });
});

describe("song rotation", () => {
  const mix = { 1: ["a", "b", "c"], 2: ["m"], 3: ["x", "y"] } as const;
  const m = { 1: [...mix[1]], 2: [...mix[2]], 3: [...mix[3]] };
  const block = (level: 1 | 2 | 3, n: number) => ({ level, n, at: 0, until: null });
  test("the n-th stretch at an intensity plays its n-th song, offset by the ride's seed", () => {
    expect([0, 1, 2, 3].map((n) => songFor(m, block(1, n), 0, () => true))).toEqual(["a", "b", "c", "a"]);
    expect([0, 1, 2].map((n) => songFor(m, block(1, n), 1, () => true))).toEqual(["b", "c", "a"]);
    expect([0, 1, 2].map((n) => songFor(m, block(3, n), 0, () => true))).toEqual(["x", "y", "x"]);
  });
  test("a song not ready yet: the next ready one at that intensity", () => {
    expect(songFor(m, block(1, 0), 0, (id) => id !== "a")).toBe("b");
    expect(songFor(m, block(2, 0), 0, () => false)).toBeUndefined();
  });
});
