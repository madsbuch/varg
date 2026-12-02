import { describe, expect, test } from "bun:test";
import {
  bestForTime,
  finishedTime,
  recordedForTimeSession,
  splitsFrom,
} from "../src/lib/fortime";
import type { ForTimeConfig } from "../src/lib/fortime";
import { recomputePRs } from "../src/lib/prs";
import { seedExercises } from "../src/lib/seed";
import { firstPrograms } from "../src/db/first-programs";
import { must } from "./must";
import { forTimeOf, schemeOf } from "../src/lib/plan";

const exercises = seedExercises();
const murph = must(firstPrograms().find((t) => t.id === "tpl-murph"));
const stages = must(forTimeOf(murph)).stages;
const byId = new Map(exercises.map((e) => [e.id, e]));
const config: ForTimeConfig = {
  title: murph.name,
  templateId: murph.id,
  stages,
  exercises: stages.map((s) => must(byId.get(s.exerciseId))),
};
const start = "2026-11-07T08:00:00.000Z";
// Cumulative clock readings at each Done: 8:00, 20:00, 32:00, 42:00, 50:00.
const marks = [480, 1200, 1920, 2520, 3000];

describe("for-time recording", () => {
  test("splits are the gaps between Done taps", () => {
    expect(splitsFrom(marks)).toEqual([480, 720, 720, 600, 480]);
    expect(splitsFrom([])).toEqual([]);
  });

  test("a finished run logs one unchecked set per stage, grouped by exercise", () => {
    const s = recordedForTimeSession(config, marks, start);
    expect(s.templateId).toBe("tpl-murph");
    expect(s.date).toBe(start);
    // Run appears twice in Murph: one entry, two sets, in stage order.
    const run = must(s.entries.find((e) => e.exerciseId === must(stages[0]).exerciseId));
    expect(run.sets.map((x) => [x.meters, x.seconds])).toEqual([[1600, 480], [1600, 480]]);
    const pull = must(s.entries.find((e) => e.exerciseId === must(stages[1]).exerciseId));
    expect(pull.sets.map((x) => [x.reps, x.seconds])).toEqual([[100, 720]]);
    expect(s.entries.flatMap((e) => e.sets).every((x) => !x.done)).toBe(true);
    expect(s.note).toContain("50:00");
  });

  test("Murph's 100 pull-ups are never filed as a 100-rep max", () => {
    const s = recordedForTimeSession(config, marks, start);
    expect(recomputePRs([s], exercises, [])).toEqual([]);
  });

  test("finished time and best time come from completed runs only", () => {
    const fast = recordedForTimeSession(config, marks.map((m) => m - 60), "2026-11-01T08:00:00.000Z");
    const slow = recordedForTimeSession(config, marks, start);
    const partial = recordedForTimeSession(config, [100, 200], "2026-11-02T08:00:00.000Z", 250);
    expect(finishedTime(slow, stages.length)).toBe(3000);
    expect(finishedTime(fast, stages.length)).toBe(2940);
    expect(finishedTime(partial, stages.length)).toBeUndefined();
    expect(partial.note).toContain("stopped early");
    expect(bestForTime([slow, fast, partial], murph.id, stages.length)).toBe(2940);
    // "Previous best" leaves out the run just logged.
    expect(bestForTime([slow, fast], murph.id, stages.length, fast.date)).toBe(3000);
    expect(bestForTime([partial], murph.id, stages.length)).toBeUndefined();
  });

  test("an old Murph logged by hand is not read as a for-time result", () => {
    const manual = recordedForTimeSession(config, marks, start);
    manual.note = schemeOf(murph.plan); // what the set-logger path writes
    expect(finishedTime(manual, stages.length)).toBeUndefined();
  });

  test("GPS-measured distance replaces the prescribed one, only where GPS ran", () => {
    const s = recordedForTimeSession(config, marks, start, undefined, { 0: 1623.4 });
    const run = must(s.entries.find((e) => e.exerciseId === must(stages[0]).exerciseId));
    expect(run.sets.map((x) => x.meters)).toEqual([1623, 1600]);
    expect(s.note).toContain("GPS 1.62 km");
    expect(recomputePRs([s], exercises, [])).toEqual([]);
  });
});

describe("a session keeps its program as run", () => {
  const withProgram: ForTimeConfig = { ...config, program: murph };

  test("the program as started is stored on the session, verbatim", () => {
    const s = recordedForTimeSession(withProgram, marks, start);
    expect(s.program).toEqual(murph);
  });

  test("a time set on a program since changed is not the one to beat", () => {
    const run = must(murph.plan.kind === "forTime" ? murph.plan : undefined);
    const halved = { ...run, stages: run.stages.map((st) => (st.reps !== undefined ? { ...st, reps: st.reps / 2 } : st)) };
    const before = { ...recordedForTimeSession(withProgram, marks.map((m) => m / 2), "2026-10-01T08:00:00.000Z"), program: { ...murph, plan: halved } };
    const same = recordedForTimeSession(withProgram, marks, "2026-10-08T08:00:00.000Z");
    const untracked = { ...recordedForTimeSession(config, marks.map((m) => m + 60), "2026-09-01T08:00:00.000Z") };
    // Without the plan: every run counts, as before sessions kept their program.
    expect(bestForTime([before, same], murph.id, stages.length)).toBe(1500);
    // With it: the halved Murph is another workout; an old session that kept nothing still counts.
    expect(bestForTime([before, same], murph.id, stages.length, undefined, murph.plan)).toBe(3000);
    expect(bestForTime([before, untracked], murph.id, stages.length, undefined, murph.plan)).toBe(3060);
  });
});
